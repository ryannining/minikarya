package main

// aibridge.go — AI bridge (parity with server/ai-bridge.js and the working
// Go bridge in the KaryaCNC repo: /mnt/smbshare/wails/karyacnc/ai_bridge.go).
//
// Pure streaming proxy between the MiniSketch AI chat tab and an
// OpenAI-compatible LLM provider (or Google Gemini). Owns no policy: system
// prompt, tools and skills live on the frontend (ai/prompt.js etc.).
//
// Endpoints:
//   GET  /health
//   POST /api/chat   -> SSE stream of {delta:{thinking|content}} then one
//                       {done, reply, thinking, tool_calls[, usage]}
//   POST /api/models  -> provider model list / connection test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

func logf(format string, args ...interface{}) {
	log.Printf("[ai] "+format, args...)
}

// aiHTTPClient without total timeout: reasoning models can answer for minutes.
var aiHTTPClient = &http.Client{
	Transport: &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 15 * time.Second}).DialContext,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 600 * time.Second,
		DisableKeepAlives:     true,
		MaxIdleConns:          1,
		IdleConnTimeout:       1 * time.Second,
	},
}

type aiBridgeRequest struct {
	Messages []json.RawMessage `json:"messages"`
	Tools    []json.RawMessage `json:"tools"`
	Settings struct {
		BaseURL string `json:"baseUrl"`
		APIKey  string `json:"apiKey"`
		Model   string `json:"model"`
		Thinking string `json:"thinking"`
	} `json:"settings"`
}

func isGeminiBase(base string) bool {
	return strings.Contains(base, "generativelanguage.googleapis.com") ||
		strings.Contains(base, "generativelanguage.google.com")
}

func isLocalHost(base string) bool {
	u, err := url.Parse(base)
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	if h == "localhost" || h == "127.0.0.1" || h == "::1" {
		return true
	}
	if strings.HasPrefix(h, "10.") || strings.HasPrefix(h, "192.168.") {
		return true
	}
	for i := 16; i <= 31; i++ {
		if strings.HasPrefix(h, fmt.Sprintf("172.%d.", i)) {
			return true
		}
	}
	return false
}

func isGlmHost(base string) bool {
	u, err := url.Parse(base)
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return strings.Contains(h, "bigmodel.cn") || h == "z.ai" || strings.HasSuffix(h, ".z.ai")
}

type aiToolCall struct {
	Name      string                 `json:"name"`
	Arguments map[string]interface{} `json:"arguments"`
}

type aiUsage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	TotalTokens      int `json:"total_tokens"`
}

type aiUpstreamResult struct {
	Content   string
	Reasoning string
	ToolCalls []aiToolCall
	Usage     *aiUsage
}

func normalizeAIBase(base string) string {
	b := strings.TrimSpace(base)
	b = strings.TrimRight(b, "/")
	if strings.HasSuffix(strings.ToLower(b), "/chat/completions") {
		b = b[:len(b)-len("/chat/completions")]
		b = strings.TrimRight(b, "/")
	}
	return b
}

func clampAINum(n, limit float64) float64 {
	if n < -limit {
		return -limit
	}
	if n > limit {
		return limit
	}
	return n
}

func sanitizeAIArgs(args map[string]interface{}) map[string]interface{} {
	if args == nil {
		return map[string]interface{}{}
	}
	for k, v := range args {
		switch val := v.(type) {
		case float64:
			limit := 10000.0
			if k == "value" {
				limit = 100000.0
			}
			args[k] = clampAINum(val, limit)
		case map[string]interface{}:
			args[k] = sanitizeAIArgs(val)
		case []interface{}:
			for i, item := range val {
				if m, ok := item.(map[string]interface{}); ok {
					val[i] = sanitizeAIArgs(m)
				} else if f, ok := item.(float64); ok {
					val[i] = clampAINum(f, 10000.0)
				}
			}
		}
	}
	return args
}

// ---- Gemini adapter ----

type geminiInline struct {
	MimeType string `json:"mimeType"`
	Data     string `json:"data"`
}

type geminiFunctionCall struct {
	Name string                 `json:"name"`
	Args map[string]interface{} `json:"args"`
}

type geminiPart struct {
	Text         string              `json:"text,omitempty"`
	InlineData   *geminiInline       `json:"inlineData,omitempty"`
	Thought      bool                `json:"thought,omitempty"`
	FunctionCall *geminiFunctionCall `json:"functionCall,omitempty"`
}

func aiGeminiParts(content json.RawMessage) []geminiPart {
	var s string
	if json.Unmarshal(content, &s) == nil {
		if s == "" {
			return nil
		}
		return []geminiPart{{Text: s}}
	}
	var arr []json.RawMessage
	if json.Unmarshal(content, &arr) != nil {
		return nil
	}
	var out []geminiPart
	for _, raw := range arr {
		var p struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			ImageURL struct {
				URL string `json:"url"`
			} `json:"image_url"`
		}
		if json.Unmarshal(raw, &p) != nil {
			continue
		}
		switch p.Type {
		case "text":
			if p.Text != "" {
				out = append(out, geminiPart{Text: p.Text})
			}
		case "image_url":
			if i := strings.Index(p.ImageURL.URL, ";base64,"); i >= 0 && strings.HasPrefix(p.ImageURL.URL, "data:image/") {
				mime := strings.TrimPrefix(p.ImageURL.URL[:i], "data:")
				out = append(out, geminiPart{InlineData: &geminiInline{MimeType: mime, Data: p.ImageURL.URL[i+len(";base64,"):]}})
			}
		}
	}
	return out
}

func aiGeminiRequest(req aiBridgeRequest, model, level string) (map[string]interface{}, error) {
	var contents []map[string]interface{}
	var sysText strings.Builder
	push := func(role string, parts []geminiPart) {
		if len(parts) == 0 {
			return
		}
		if n := len(contents); n > 0 && contents[n-1]["role"] == role {
			existing := contents[n-1]["parts"].([]geminiPart)
			contents[n-1]["parts"] = append(existing, parts...)
		} else {
			contents = append(contents, map[string]interface{}{"role": role, "parts": parts})
		}
	}
	for _, rawM := range req.Messages {
		var m struct {
			Role    string          `json:"role"`
			Content json.RawMessage `json:"content"`
		}
		if json.Unmarshal(rawM, &m) != nil {
			continue
		}
		switch m.Role {
		case "system":
			var s string
			if json.Unmarshal(m.Content, &s) == nil && s != "" {
				if sysText.Len() > 0 {
					sysText.WriteString("\n\n")
				}
				sysText.WriteString(s)
			}
		case "assistant", "model":
			push("model", aiGeminiParts(m.Content))
		default:
			push("user", aiGeminiParts(m.Content))
		}
	}
	body := map[string]interface{}{"contents": contents}
	if sysText.Len() > 0 {
		body["systemInstruction"] = map[string]interface{}{
			"parts": []map[string]string{{"text": sysText.String()}},
		}
	}
	if len(req.Tools) > 0 {
		var decls []map[string]interface{}
		for _, rawT := range req.Tools {
			var t struct {
				Function struct {
					Name        string          `json:"name"`
					Description string          `json:"description"`
					Parameters  json.RawMessage `json:"parameters"`
				} `json:"function"`
				Name string `json:"name"`
			}
			if json.Unmarshal(rawT, &t) != nil {
				continue
			}
			name := t.Function.Name
			if name == "" {
				name = t.Name
			}
			if name == "" {
				continue
			}
			d := map[string]interface{}{"name": name, "description": t.Function.Description}
			if len(t.Function.Parameters) > 0 {
				var params interface{}
				if json.Unmarshal(t.Function.Parameters, &params) == nil {
					d["parameters"] = params
				}
			}
			decls = append(decls, d)
		}
		if len(decls) > 0 {
			body["tools"] = []map[string]interface{}{{"functionDeclarations": decls}}
		}
	}
	if level != "" {
		if tc := geminiThinkingConfig(model, level); tc != nil {
			body["generationConfig"] = map[string]interface{}{"thinkingConfig": tc}
		}
	}
	return body, nil
}

func geminiThinkingConfig(model, level string) map[string]interface{} {
	off := level == "off"
	low := level == "low"
	m := strings.ToLower(model)
	isGen34 := strings.HasPrefix(m, "gemini-3") || strings.HasPrefix(m, "gemini-4")
	isGen25 := strings.HasPrefix(m, "gemini-2.5")
	if off {
		if isGen25 {
			if strings.Contains(m, "pro") {
				return map[string]interface{}{"includeThoughts": false, "thinkingBudget": 128}
			}
			return map[string]interface{}{"includeThoughts": false, "thinkingBudget": 0}
		}
		if isGen34 {
			if strings.Contains(m, "flash-lite") {
				return map[string]interface{}{"includeThoughts": false, "thinkingLevel": "MINIMAL"}
			}
			return map[string]interface{}{"includeThoughts": false, "thinkingLevel": "LOW"}
		}
		return nil
	}
	if low {
		if isGen34 {
			return map[string]interface{}{"includeThoughts": true, "thinkingLevel": "LOW"}
		}
		if isGen25 {
			return map[string]interface{}{"includeThoughts": true, "thinkingBudget": 1024}
		}
		return map[string]interface{}{"includeThoughts": true}
	}
	return map[string]interface{}{"includeThoughts": true}
}

func aiCallGeminiUpstream(ctx context.Context, base, key, model string, req aiBridgeRequest, level string, onDelta aiDeltaFn) (aiUpstreamResult, error) {
	var out aiUpstreamResult

	payload, err := aiGeminiRequest(req, model, level)
	if err != nil {
		return out, fmt.Errorf("gemini request: %w", err)
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return out, fmt.Errorf("encode payload: %w", err)
	}

	root := strings.TrimRight(base, "/")
	root = strings.TrimSuffix(root, "/v1beta")
	endpoint := root + "/v1beta/models/" + url.PathEscape(model) + ":streamGenerateContent?alt=sse"
	httpReq, err := http.NewRequestWithContext(ctx, "POST", endpoint, bytes.NewReader(body))
	if err != nil {
		return out, fmt.Errorf("buat request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	httpReq.Header.Set("x-goog-api-key", key)
	httpReq.Header.Set("Connection", "close")

	resp, err := aiHTTPClient.Do(httpReq)
	if err != nil {
		return out, fmt.Errorf("upstream unreachable: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return out, fmt.Errorf("upstream %d: %s", resp.StatusCode, readAISnippet(resp.Body, 600))
	}

	content := &strings.Builder{}
	reasoning := &strings.Builder{}
	var streamErr error
	err = sseLines(resp.Body, 120*time.Second, func(data string) {
		var ev struct {
			Candidates []struct {
				Content struct {
					Parts []geminiPart `json:"parts"`
				} `json:"content"`
			} `json:"candidates"`
			UsageMetadata *struct {
				PromptTokenCount     int `json:"promptTokenCount"`
				CandidatesTokenCount int `json:"candidatesTokenCount"`
				ThoughtsTokenCount   int `json:"thoughtsTokenCount"`
				TotalTokenCount      int `json:"totalTokenCount"`
			} `json:"usageMetadata"`
			Error *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal([]byte(data), &ev) != nil {
			return
		}
		if ev.Error != nil {
			streamErr = fmt.Errorf("gemini stream: %s", ev.Error.Message)
			return
		}
		if len(ev.Candidates) == 0 {
			return
		}
		for _, part := range ev.Candidates[0].Content.Parts {
			switch {
			case part.Thought:
				reasoning.WriteString(part.Text)
				if onDelta != nil && part.Text != "" {
					onDelta(map[string]interface{}{"delta": map[string]string{"thinking": part.Text}})
				}
			case part.Text != "":
				content.WriteString(part.Text)
				if onDelta != nil {
					onDelta(map[string]interface{}{"delta": map[string]string{"content": part.Text}})
				}
			case part.FunctionCall != nil && part.FunctionCall.Name != "":
				args := part.FunctionCall.Args
				if args == nil {
					args = map[string]interface{}{}
				}
				out.ToolCalls = append(out.ToolCalls, aiToolCall{Name: part.FunctionCall.Name, Arguments: sanitizeAIArgs(args)})
			}
		}
		if um := ev.UsageMetadata; um != nil {
			pt := um.PromptTokenCount
			ct := um.CandidatesTokenCount + um.ThoughtsTokenCount
			total := um.TotalTokenCount
			if total == 0 {
				total = pt + ct
			}
			out.Usage = &aiUsage{PromptTokens: pt, CompletionTokens: ct, TotalTokens: total}
		}
	})
	if err != nil {
		return out, err
	}
	if streamErr != nil {
		return out, streamErr
	}
	out.Content = content.String()
	out.Reasoning = reasoning.String()
	return out, nil
}

// ---- CORS for the AI endpoints (parity with Node originAllowed) ----

func originAllowed(origin string, r *http.Request) bool {
	if origin == "" || origin == "null" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	if h == "localhost" || h == "127.0.0.1" || h == "::1" {
		return true
	}
	if strings.HasPrefix(h, "10.") || strings.HasPrefix(h, "192.168.") {
		return true
	}
	for i := 16; i <= 31; i++ {
		if strings.HasPrefix(h, fmt.Sprintf("172.%d.", i)) {
			return true
		}
	}
	if reqHost := r.Header.Get("X-Forwarded-Host"); reqHost != "" {
		first := strings.ToLower(strings.TrimSpace(strings.Split(reqHost, ",")[0]))
		if first != "" && h == first {
			return true
		}
	}
	if host := r.Host; host != "" {
		if h == strings.ToLower(host) {
			return true
		}
	}
	return false
}

func handleAIChat(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if !originAllowed(origin, r) {
		writeJSONErr(w, http.StatusForbidden, "origin not allowed: "+origin)
		return
	}
	if origin != "" {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Vary", "Origin")
	}
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Publish-Key")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	defer r.Body.Close()
	var req aiBridgeRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 8<<20)).Decode(&req); err != nil {
		writeJSONErr(w, http.StatusBadRequest, "bad json body")
		return
	}

	base := normalizeAIBase(req.Settings.BaseURL)
	key := strings.TrimSpace(req.Settings.APIKey)
	model := strings.TrimSpace(req.Settings.Model)
	gemini := isGeminiBase(base)
	local := !gemini && isLocalHost(base)
	if base == "" || (key == "" && !local) {
		writeJSONErr(w, http.StatusBadRequest, "No API key or base URL. Isi \"AI API base URL\" dan \"AI API key\" di Settings › AI chat.")
		return
	}
	if len(req.Messages) == 0 {
		writeJSONErr(w, http.StatusBadRequest, "empty messages")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	flusher, _ := w.(http.Flusher)
	w.WriteHeader(http.StatusOK)
	if flusher != nil {
		flusher.Flush()
	}
	send := func(obj interface{}) {
		b, err := json.Marshal(obj)
		if err != nil {
			return
		}
		fmt.Fprintf(w, "data: %s\n\n", b)
		if flusher != nil {
			flusher.Flush()
		}
	}

	ctx := r.Context()
	thinkRaw := strings.ToLower(strings.TrimSpace(req.Settings.Thinking))
	wantThink := thinkRaw != "off"
	lowThink := thinkRaw == "low"

	call := func(withThinking, bare bool) (aiUpstreamResult, error) {
		if gemini {
			return aiCallGeminiUpstream(ctx, base, key, model, req, thinkRaw, send)
		}
		return aiCallUpstream(ctx, base, key, model, req, withThinking, lowThink && withThinking, bare, send)
	}

	upstream, err := call(wantThink, false)
	if err != nil && isAIStatus(err, 400) {
		upstream, err = call(false, true)
	}
	if err != nil && isAIStatus(err, 429) {
		time.Sleep(6 * time.Second)
		upstream, err = call(wantThink, false)
	}
	if err != nil {
		text := err.Error()
		if strings.Contains(text, "is not found") || strings.Contains(text, "not found for API version") {
			text = "Model tidak ditemukan di provider — periksa nama/versi model (klik tombol 🔄 di panel AI Chat untuk memuat daftar model). Pesan provider: " + text
		}
		send(map[string]interface{}{"error": text})
		return
	}

	thinking := upstream.Reasoning
	if len(thinking) > 8000 {
		thinking = thinking[:8000]
	}
	event := map[string]interface{}{
		"done":       true,
		"reply":      upstream.Content,
		"thinking":   thinking,
		"tool_calls": upstream.ToolCalls,
	}
	if upstream.Usage != nil {
		event["usage"] = upstream.Usage
	}
	send(event)
}

func handleAIModels(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if !originAllowed(origin, r) {
		writeJSONErr(w, http.StatusForbidden, "origin not allowed: "+origin)
		return
	}
	if origin != "" {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Vary", "Origin")
	}
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Publish-Key")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	defer r.Body.Close()
	var req struct {
		Settings struct {
			BaseURL string `json:"baseUrl"`
			APIKey  string `json:"apiKey"`
		} `json:"settings"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 256<<10)).Decode(&req); err != nil {
		writeJSONErr(w, http.StatusBadRequest, "bad json body")
		return
	}
	base := normalizeAIBase(req.Settings.BaseURL)
	key := strings.TrimSpace(req.Settings.APIKey)
	if base == "" {
		writeJSONErr(w, http.StatusBadRequest, "Base URL kosong — pilih provider atau isi AI API base URL.")
		return
	}
	if key == "" && !isLocalHost(base) {
		writeJSONErr(w, http.StatusBadRequest, "Isi dulu AI API key.")
		return
	}
	root := strings.TrimRight(base, "/")
	root = strings.TrimSuffix(root, "/v1beta")
	gemini := isGeminiBase(base)
	endpoint := root + "/models"
	if gemini {
		endpoint = root + "/v1beta/models"
	}
	httpReq, err := http.NewRequestWithContext(r.Context(), "GET", endpoint, nil)
	if err != nil {
		writeJSONErr(w, http.StatusInternalServerError, "buat request gagal")
		return
	}
	httpReq.Header.Set("Accept", "application/json")
	if gemini {
		httpReq.Header.Set("x-goog-api-key", key)
	} else {
		httpReq.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := aiHTTPClient.Do(httpReq)
	if err != nil {
		writeJSONErr(w, http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeJSONErr(w, http.StatusBadGateway, readAISnippet(resp.Body, 400))
		return
	}
	names := []string{}
	if gemini {
		var j struct {
			Models []struct {
				Name                      string   `json:"name"`
				SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
			} `json:"models"`
		}
		_ = json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&j)
		for _, m := range j.Models {
			ok := false
			for _, meth := range m.SupportedGenerationMethods {
				if meth == "generateContent" {
					ok = true
					break
				}
			}
			if ok {
				names = append(names, strings.TrimPrefix(m.Name, "models/"))
			}
		}
	} else {
		var j struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
			Models []struct {
				ID string `json:"id"`
			} `json:"models"`
		}
		_ = json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&j)
		for _, m := range j.Data {
			if m.ID != "" {
				names = append(names, m.ID)
			}
		}
		if len(names) == 0 {
			for _, m := range j.Models {
				if m.ID != "" {
					names = append(names, m.ID)
				}
			}
		}
	}
	sort.Strings(names)
	uniq := names[:0]
	var prev string
	for _, n := range names {
		if n != prev {
			uniq = append(uniq, n)
			prev = n
		}
	}
	if len(uniq) > 300 {
		uniq = uniq[:300]
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"models": uniq})
}

func handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	envKey := strings.TrimSpace(getenv("OPENAI_API_KEY", "")) != ""
	envBase := strings.TrimSpace(getenv("OPENAI_BASE_URL", "")) != ""
	envModel := strings.TrimSpace(getenv("OPENAI_MODEL", getenv("MODEL", "")))
	pubKey := strings.TrimSpace(getenv("MARKETPLACE_PUBLISH_KEY", "")) != ""
	body := map[string]interface{}{
		"ok":                 true,
		"proxy":              true,
		"build":              "go-v1",
		"hasEnvKey":          envKey,
		"hasEnvBase":         envBase,
		"requiresPublishKey": pubKey,
	}
	if envModel != "" {
		body["envModel"] = envModel
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(body)
}

func getenv(k, def string) string {
	if v := strings.TrimSpace(osGetenv(k)); v != "" {
		return v
	}
	return def
}

func isAIStatus(err error, code int) bool {
	return err != nil && strings.Contains(err.Error(), fmt.Sprintf("upstream %d", code))
}

type aiDeltaFn func(obj interface{})

func aiCallUpstream(ctx context.Context, base, key, model string, req aiBridgeRequest, withThinking, lowThink, bare bool, onDelta aiDeltaFn) (aiUpstreamResult, error) {
	var out aiUpstreamResult

	payload := map[string]interface{}{
		"model":    model,
		"messages": req.Messages,
		"stream":   true,
	}
	if len(req.Tools) > 0 {
		payload["tools"] = req.Tools
		payload["tool_choice"] = "auto"
	}
	if !bare {
		payload["stream_options"] = map[string]interface{}{"include_usage": true}
	}
	glm := isGlmHost(base)
	if glm {
		if withThinking {
			payload["thinking"] = map[string]string{"type": "enabled"}
		} else {
			payload["thinking"] = map[string]string{"type": "disabled"}
		}
	}
	if lowThink && withThinking {
		payload["reasoning_effort"] = "low"
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return out, fmt.Errorf("encode payload: %w", err)
	}

	httpReq, err := http.NewRequestWithContext(ctx, "POST", base+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return out, fmt.Errorf("buat request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	httpReq.Header.Set("Authorization", "Bearer "+key)
	httpReq.Header.Set("Connection", "close")

	resp, err := aiHTTPClient.Do(httpReq)
	if err != nil {
		return out, fmt.Errorf("upstream unreachable: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return out, fmt.Errorf("upstream %d: %s", resp.StatusCode, readAISnippet(resp.Body, 500))
	}

	content := &strings.Builder{}
	reasoning := &strings.Builder{}
	tcb := map[int]*aiTCSlot{}
	var usage *aiUsage

	forward := func(field, text string) {
		if onDelta != nil && text != "" {
			onDelta(map[string]interface{}{
				"delta": map[string]string{field: text},
			})
		}
	}

	err = sseLines(resp.Body, 60*time.Second, func(data string) {
		if data == "[DONE]" {
			return
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					Reasoning        string `json:"reasoning"`
					ToolCalls        []struct {
						Index    *int `json:"index"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
				TotalTokens      int `json:"total_tokens"`
			} `json:"usage"`
		}
		if json.Unmarshal([]byte(data), &chunk) != nil || len(chunk.Choices) == 0 {
			return
		}
		d := chunk.Choices[0].Delta
		if d.ReasoningContent != "" {
			reasoning.WriteString(d.ReasoningContent)
			forward("thinking", d.ReasoningContent)
		} else if d.Reasoning != "" {
			reasoning.WriteString(d.Reasoning)
			forward("thinking", d.Reasoning)
		}
		if d.Content != "" {
			content.WriteString(d.Content)
			forward("content", d.Content)
		}
		for _, tc := range d.ToolCalls {
			idx := 0
			if tc.Index != nil {
				idx = *tc.Index
			}
			slot := tcb[idx]
			if slot == nil {
				slot = &aiTCSlot{}
				tcb[idx] = slot
			}
			if tc.Function.Name != "" {
				slot.name += tc.Function.Name
			}
			if tc.Function.Arguments != "" {
				slot.args.WriteString(tc.Function.Arguments)
			}
		}
		if chunk.Usage != nil {
			u := chunk.Usage
			if u.TotalTokens == 0 {
				u.TotalTokens = u.PromptTokens + u.CompletionTokens
			}
			usage = &aiUsage{PromptTokens: u.PromptTokens, CompletionTokens: u.CompletionTokens, TotalTokens: u.TotalTokens}
		}
	})
	if err != nil {
		return out, err
	}

	out.Content = content.String()
	out.Reasoning = reasoning.String()
	out.ToolCalls = assembleAIToolCalls(tcb)
	out.Usage = usage
	return out, nil
}

func readAISnippet(r io.Reader, max int) string {
	buf := make([]byte, max)
	n, _ := io.ReadFull(r, buf)
	if n < 0 {
		n = 0
	}
	return strings.TrimSpace(string(buf[:n]))
}

type aiTCSlot struct {
	name string
	args strings.Builder
}

func assembleAIToolCalls(tcb map[int]*aiTCSlot) []aiToolCall {
	var out []aiToolCall
	seen := map[string]bool{}
	for i := 0; i < len(tcb); i++ {
		slot := tcb[i]
		if slot == nil || slot.name == "" {
			continue
		}
		args := map[string]interface{}{}
		if raw := strings.TrimSpace(slot.args.String()); raw != "" {
			if err := json.Unmarshal([]byte(raw), &args); err != nil {
				continue
			}
		}
		sanitized := sanitizeAIArgs(args)
		fp := slot.name + "|" + fmt.Sprint(sanitized)
		if seen[fp] {
			continue
		}
		seen[fp] = true
		out = append(out, aiToolCall{Name: slot.name, Arguments: sanitized})
	}
	if len(out) > 20 {
		out = out[:20]
	}
	return out
}

func sseLines(body io.Reader, idle time.Duration, onEvent func(string)) error {
	type result struct {
		data    string
		hasData bool
		err     error
	}
	lines := make(chan result, 64)

	go func() {
		defer close(lines)
		reader := bufio.NewReaderSize(body, 32*1024)
		for {
			line, err := reader.ReadString('\n')
			if line != "" {
				t := strings.TrimSpace(line)
				if strings.HasPrefix(t, "data:") {
					payload := strings.TrimSpace(strings.TrimPrefix(t, "data:"))
					lines <- result{data: payload, hasData: true}
				}
			}
			if err != nil {
				lines <- result{err: err}
				return
			}
		}
	}()

	timer := time.NewTimer(idle)
	defer timer.Stop()
	for {
		select {
		case res, ok := <-lines:
			if !ok {
				return nil
			}
			if res.err != nil {
				return nil
			}
			if res.hasData {
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(idle)
				onEvent(res.data)
			}
		case <-timer.C:
			return fmt.Errorf("upstream idle >%s — connection closed", idle)
		}
	}
}

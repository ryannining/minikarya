package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// karyacnc.go — KaryaCNC LAN proxy (parity with server/serve.js):
//   GET  /api/karyacnc/health
//   POST /api/karyacnc/upload?ip=...&filename=...   (raw body OR JSON {ip,filename,dataBase64})
//   GET  /api/karyacnc/startjob?ip=...&jobname=...
// Target is strictly validated to private LAN / mDNS before forwarding.

var koryaCORS = map[string]string{
	"Access-Control-Allow-Origin":           "*",
	"Access-Control-Allow-Methods":           "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers":           "Content-Type, Authorization",
	"Access-Control-Allow-Private-Network":   "true",
}

func setCORS(w http.ResponseWriter) {
	for k, v := range koryaCORS {
		w.Header().Set(k, v)
	}
}

var (
	privateIPv4Re = regexp.MustCompile(`^(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3})$`)
	mdnsRe       = regexp.MustCompile(`(?i)^[a-z0-9-]+\.local$`)
)

// parseKaryaMachineTarget returns host+port or ok=false.
func parseKaryaMachineTarget(raw string) (host string, port int, ok bool) {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "http://")
	s = strings.TrimPrefix(s, "https://")
	if i := strings.IndexByte(s, '/'); i >= 0 {
		s = s[:i]
	}
	host = s
	port = 80
	if i := strings.LastIndexByte(s, ':'); i >= 0 {
		p, err := strconv.Atoi(s[i+1:])
		if err != nil || p < 1 || p > 65535 {
			return "", 0, false
		}
		port = p
		host = s[:i]
	}
	if host == "localhost" || mdnsRe.MatchString(host) {
		return host, port, true
	}
	if !privateIPv4Re.MatchString(host) {
		return "", 0, false
	}
	// octet sanity
	for _, part := range strings.Split(host, ".") {
		n, err := strconv.Atoi(part)
		if err != nil || n > 255 {
			return "", 0, false
		}
	}
	return host, port, true
}

func sanitizeKaryaFilename(raw string) string {
	clean := regexp.MustCompile(`[^a-zA-Z0-9._-]`).ReplaceAllString(raw, "_")
	if clean == "" {
		return "minisketch_job.gcode"
	}
	return clean
}

func sendJSON(w http.ResponseWriter, status int, obj interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(obj)
}

func writeJSONErr(w http.ResponseWriter, status int, msg string) {
	sendJSON(w, status, map[string]interface{}{"error": msg})
}

func handleKaryaHealth(w http.ResponseWriter, r *http.Request) {
	setCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet {
		writeJSONErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	sendJSON(w, 200, map[string]interface{}{
		"ok":      true,
		"service": "karyacnc-proxy",
		"lanIps": lanIPv4List(),
	})
}

func handleKaryaUpload(w http.ResponseWriter, r *http.Request) {
	setCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		writeJSONErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}

	parsed, _ := url.Parse(r.URL.String())
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	isJSON := strings.Contains(ct, "application/json")

	body, err := io.ReadAll(io.LimitReader(r.Body, 32<<20+1))
	if err != nil {
		writeJSONErr(w, 400, "read body failed")
		return
	}
	if len(body) > 32<<20 {
		writeJSONErr(w, 413, "Payload too large (max 32 MB)")
		return
	}

	var rawIP, rawFilename string
	var fileBuf []byte
	if isJSON {
		var payload struct {
			IP         string `json:"ip"`
			Filename   string `json:"filename"`
			DataBase64 string `json:"dataBase64"`
		}
		if json.Unmarshal(body, &payload) != nil {
			writeJSONErr(w, 400, "Invalid JSON body")
			return
		}
		rawIP = payload.IP
		rawFilename = payload.Filename
		fileBuf, err = base64Decode(payload.DataBase64)
		if err != nil {
			writeJSONErr(w, 400, "Invalid base64 payload")
			return
		}
	} else {
		if parsed != nil {
			rawIP = parsed.Query().Get("ip")
			rawFilename = parsed.Query().Get("filename")
		}
		fileBuf = body
	}

	host, port, ok := parseKaryaMachineTarget(rawIP)
	if !ok {
		writeJSONErr(w, 400, "Invalid or non-LAN machine IP (use 192.168.x.x, 10.x.x.x, 172.16-31.x.x, or *.local)")
		return
	}
	filename := sanitizeKaryaFilename(rawFilename)
	if len(fileBuf) == 0 {
		writeJSONErr(w, 400, "Empty GX / G-code payload")
		return
	}

	boundary := fmt.Sprintf("----KaryaCNCBoundary%x", time.Now().UnixNano())
	var buf bytes.Buffer
	fmt.Fprintf(&buf, "--%s\r\n", boundary)
	fmt.Fprintf(&buf, "Content-Disposition: form-data; name=\"file1\"; filename=\"%s\"\r\n", filename)
	buf.WriteString("Content-Type: application/octet-stream\r\n\r\n")
	buf.Write(fileBuf)
	fmt.Fprintf(&buf, "\r\n--%s--\r\n", boundary)

	upURL := fmt.Sprintf("http://%s:%d/upload", host, port)
	upReq, err := http.NewRequest(http.MethodPost, upURL, bytes.NewReader(buf.Bytes()))
	if err != nil {
		writeJSONErr(w, 502, "Cannot reach "+host+":"+strconv.Itoa(port)+" — "+err.Error())
		return
	}
	upReq.Header.Set("Content-Type", "multipart/form-data; boundary="+boundary)
	upReq.Header.Set("Content-Length", strconv.Itoa(buf.Len()))
	upReq.Header.Set("Connection", "close")

	client := &http.Client{Timeout: 60 * time.Second}
	upRes, err := client.Do(upReq)
	if err != nil {
		writeJSONErr(w, 502, "Cannot reach "+host+":"+strconv.Itoa(port)+" — "+err.Error())
		return
	}
	defer upRes.Body.Close()
	respBytes, _ := io.ReadAll(io.LimitReader(upRes.Body, 400))
	text := strings.TrimSpace(string(respBytes))
	if upRes.StatusCode >= 200 && upRes.StatusCode < 400 {
		sendJSON(w, 200, map[string]interface{}{
			"ok":     true,
			"status": upRes.StatusCode,
			"bytes":  len(fileBuf),
			"filename": filename,
			"response": text,
		})
		return
	}
	writeJSONErr(w, 502, "Machine HTTP "+strconv.Itoa(upRes.StatusCode)+(func() string { if text != "" { return ": " + text }; return "" })())
}

func handleKaryaStartJob(w http.ResponseWriter, r *http.Request) {
	setCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet {
		writeJSONErr(w, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	parsed, err := url.Parse(r.URL.String())
	if err != nil {
		writeJSONErr(w, 400, "Bad URL")
		return
	}
	q := parsed.Query()
	host, port, ok := parseKaryaMachineTarget(q.Get("ip"))
	if !ok {
		writeJSONErr(w, 400, "Invalid or non-LAN machine IP")
		return
	}
	jobname := regexp.MustCompile(`[^\w./-]`).ReplaceAllString(q.Get("jobname"), "")
	if jobname == "" {
		writeJSONErr(w, 400, "Missing jobname")
		return
	}

	startURL := fmt.Sprintf("http://%s:%d/startjob?jobname=%s", host, port, url.QueryEscape(jobname))
	req, err := http.NewRequest(http.MethodGet, startURL, nil)
	if err != nil {
		writeJSONErr(w, 502, "Cannot reach "+host+":"+strconv.Itoa(port)+" — "+err.Error())
		return
	}
	req.Header.Set("Connection", "close")
	client := &http.Client{Timeout: 10 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		writeJSONErr(w, 502, "Cannot reach "+host+":"+strconv.Itoa(port)+" — "+err.Error())
		return
	}
	defer res.Body.Close()
	respBytes, _ := io.ReadAll(io.LimitReader(res.Body, 400))
	text := strings.TrimSpace(string(respBytes))
	if res.StatusCode >= 200 && res.StatusCode < 400 {
		sendJSON(w, 200, map[string]interface{}{
			"ok":     true,
			"status": res.StatusCode,
			"response": text,
		})
		return
	}
	writeJSONErr(w, 502, "Machine HTTP "+strconv.Itoa(res.StatusCode)+(func() string { if text != "" { return ": " + text }; return "" })())
}

func base64Decode(s string) ([]byte, error) {
	raw := strings.TrimSpace(s)
	if raw == "" {
		return []byte{}, nil
	}
	return base64.StdEncoding.DecodeString(raw)
}

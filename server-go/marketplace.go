package main

// marketplace.go — Extension Marketplace API (parity with the Node bridge and
// the KaryaCNC Go marketplace.go). Storage is the repo's marketplace/ folder
// (writeable on a self-hosted machine; on Vercel-style read-only FS the
// publish/delete would fail — same limitation as the Node server).
//
// Endpoints:
//   GET    /api/marketplace/catalog
//   POST   /api/marketplace/publish
//   GET    /api/marketplace/extensions/{id}.js
//   DELETE /api/marketplace/extensions/{id}

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var (
	marketplaceIDRe       = regexp.MustCompile(`^[a-z][a-z0-9-]{1,39}$`)
	marketplaceRegRe      = regexp.MustCompile(`(?i)(?:MiniSketchTools|NS)\s*\.\s*register\s*\(`)
	marketplaceMSKToolsRe = regexp.MustCompile(`\bMiniSketchTools\b`)
	marketplaceDotRegRe   = regexp.MustCompile(`\.register\s*\(`)
	marketplaceIDCodeRe   = regexp.MustCompile(`(?i)['"]?\bid['"]?\s*:\s*(['"])([a-z0-9-]+)`)
	marketplaceSvgRe      = regexp.MustCompile(`(?i)<svg\b[^>]*>[\s\S]*?</svg>`)
	marketplaceDangerRe   = regexp.MustCompile(`(?i)<\s*(script|foreignObject|iframe|object|embed|style)\b|on[a-z]+\s*=|javascript:`)
)

const (
	marketplaceMinCode    = 40
	marketplaceMaxCode    = 200 * 1024
	marketplaceMaxPayload = 512 * 1024
)

func marketplaceRoot() string {
	if d := strings.TrimSpace(osGetenv("MARKETPLACE_DIR", "")); d != "" {
		return d
	}
	return filepath.Join(repoRoot(), "marketplace")
}

func marketplacePaths() (extDir, catalogFile string) {
	dir := marketplaceRoot()
	return filepath.Join(dir, "extensions"), filepath.Join(dir, "catalog.json")
}

func readMarketplaceCatalog() map[string]interface{} {
	_, catalogFile := marketplacePaths()
	if raw, err := os.ReadFile(catalogFile); err == nil {
		var parsed map[string]interface{}
		if json.Unmarshal(raw, &parsed) == nil {
			if _, ok := parsed["extensions"]; ok {
				return parsed
			}
		}
	}
	return map[string]interface{}{
		"marketplaceVersion": 1,
		"name":               "MiniSketch Extension Marketplace",
		"updatedAt":          time.Now().UTC().Format(time.RFC3339),
		"extensions":         []interface{}{},
	}
}

func writeFileAtomic(target string, content []byte) error {
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	tmp := target + ".tmp-" + fmt.Sprint(os.Getpid()) + "-" + fmt.Sprint(time.Now().UnixNano())
	if err := os.WriteFile(tmp, content, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

func publishKeyValid(supplied string) bool {
	expected := strings.TrimSpace(osGetenv("MARKETPLACE_PUBLISH_KEY", ""))
	if expected == "" {
		return true
	}
	return strings.TrimSpace(supplied) == expected
}

func sanitizeIcon(raw string) string {
	icon := strings.TrimSpace(raw)
	if icon == "" || !marketplaceSvgRe.MatchString(icon) || marketplaceDangerRe.MatchString(icon) {
		return ""
	}
	if len(icon) > 2048 {
		icon = icon[:2048]
	}
	return icon
}

func validateExtensionPayload(meta map[string]interface{}, code string) (map[string]interface{}, string) {
	id := strings.ToLower(strings.TrimSpace(fmt.Sprint(meta["id"])))
	if !marketplaceIDRe.MatchString(id) {
		return nil, "Extension ID must be 2-40 lowercase letters, digits, or hyphens (starting with a letter)."
	}
	name := strings.TrimSpace(fmt.Sprint(meta["name"]))
	if name == "" {
		return nil, "Extension name is required."
	}
	if len(name) > 80 {
		name = name[:80]
	}
	version := strings.TrimSpace(fmt.Sprint(meta["version"]))
	if version == "" {
		version = "1.0.0"
	}
	if len(version) > 32 {
		version = version[:32]
	}
	author := strings.TrimSpace(fmt.Sprint(meta["author"]))
	if author == "" {
		author = "Community"
	}
	if len(author) > 60 {
		author = author[:60]
	}
	category := strings.TrimSpace(fmt.Sprint(meta["category"]))
	if category == "" {
		category = "CNC Utility"
	}
	if len(category) > 40 {
		category = category[:40]
	}
	description := strings.TrimSpace(fmt.Sprint(meta["description"]))
	if len(description) > 240 {
		description = description[:240]
	}
	if n := len(code); n < marketplaceMinCode || n > marketplaceMaxCode {
		return nil, "Extension code must be between 40 bytes and 200 KB."
	}
	hasReg := marketplaceRegRe.MatchString(code) ||
		(marketplaceMSKToolsRe.MatchString(code) && marketplaceDotRegRe.MatchString(code))
	if !hasReg {
		return nil, "Extension must call MiniSketchTools.register({...})."
	}
	registeredID := ""
	if m := marketplaceIDCodeRe.FindStringSubmatch(code); m != nil {
		registeredID = strings.ToLower(m[2])
	}
	if registeredID == "" || registeredID != id {
		return nil, "Code register({ id }) must match Extension ID \"" + id + "\"."
	}
	entry := map[string]interface{}{
		"id":            id,
		"name":          name,
		"version":       version,
		"author":        author,
		"category":      category,
		"description":   description,
		"scriptUrl":     "extensions/" + id + ".js",
		"minAppVersion": "1.0.0",
		"updatedAt":     time.Now().UTC().Format(time.RFC3339),
	}
	if icon := sanitizeIcon(fmt.Sprint(meta["icon"])); icon != "" {
		entry["icon"] = icon
	}
	return entry, ""
}

func handleMarketplaceAPI(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == "/api/marketplace/catalog":
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		cat := readMarketplaceCatalog()
		resp := map[string]interface{}{"ok": true}
		for k, v := range cat {
			resp[k] = v
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(resp)

	case r.URL.Path == "/api/marketplace/publish":
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		marketplacePublish(w, r)

	case strings.HasPrefix(r.URL.Path, "/api/marketplace/extensions/"):
		id := strings.TrimPrefix(r.URL.Path, "/api/marketplace/extensions/")
		id = strings.TrimSuffix(id, ".js")
		switch r.Method {
		case http.MethodGet:
			marketplaceExtensionGet(w, r, id)
		case http.MethodDelete:
			marketplaceExtensionDelete(w, r, id)
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}

	default:
		http.NotFound(w, r)
	}
}

func marketplacePublish(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, marketplaceMaxPayload+1))
	if err != nil {
		writeJSONErr(w, 400, "Invalid JSON body.")
		return
	}
	if len(raw) > marketplaceMaxPayload {
		writeJSONErr(w, 413, "Payload too large (max 512 KB).")
		return
	}
	var input struct {
		Meta      map[string]interface{} `json:"meta"`
		Code      string                 `json:"code"`
		Overwrite bool                   `json:"overwrite"`
	}
	if json.Unmarshal(raw, &input) != nil {
		writeJSONErr(w, 400, "Invalid JSON body.")
		return
	}
	meta := input.Meta
	if meta == nil {
		meta = map[string]interface{}{}
	}
	if !publishKeyValid(r.Header.Get("X-Publish-Key")) {
		writeJSONErr(w, 401, "Invalid or missing Publish Key.")
		return
	}
	entry, verr := validateExtensionPayload(meta, input.Code)
	if verr != "" {
		writeJSONErr(w, 400, verr)
		return
	}
	extDir, catalogFile := marketplacePaths()
	id := entry["id"].(string)
	target := filepath.Join(extDir, id+".js")
	if _, statErr := os.Stat(target); statErr == nil && !input.Overwrite {
		writeJSONErr(w, 409, "Extension \""+id+"\" already exists in Marketplace (enable overwrite to update).")
		return
	}
	if werr := writeFileAtomic(target, []byte(input.Code)); werr != nil {
		writeJSONErr(w, 500, werr.Error())
		return
	}
	cat := readMarketplaceCatalog()
	exts, _ := cat["extensions"].([]interface{})
	if exts == nil {
		exts = []interface{}{}
	}
	found := -1
	for i, e := range exts {
		if em, ok := e.(map[string]interface{}); ok && em["id"] == id {
			found = i
			break
		}
	}
	if found >= 0 {
		exts[found] = entry
	} else {
		exts = append(exts, entry)
	}
	cat["extensions"] = exts
	cat["updatedAt"] = time.Now().UTC().Format(time.RFC3339)
	catJSON, _ := json.MarshalIndent(cat, "", "  ")
	catJSON = append(catJSON, '\n')
	if werr := writeFileAtomic(catalogFile, catJSON); werr != nil {
		writeJSONErr(w, 500, werr.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"ok":        true,
		"scriptUrl": entry["scriptUrl"],
		"entry":     entry,
		"catalog":   cat,
	})
}

func marketplaceExtensionGet(w http.ResponseWriter, r *http.Request, id string) {
	if !marketplaceIDRe.MatchString(id) {
		writeJSONErr(w, 400, "Invalid extension ID.")
		return
	}
	extDir, _ := marketplacePaths()
	rel := id + ".js"
	if data, err := os.ReadFile(filepath.Join(extDir, rel)); err == nil {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(data)
		return
	}
	writeJSONErr(w, 404, "Extension script not found.")
}

func marketplaceExtensionDelete(w http.ResponseWriter, r *http.Request, id string) {
	if !publishKeyValid(r.Header.Get("X-Publish-Key")) {
		writeJSONErr(w, 401, "Invalid or missing Publish Key.")
		return
	}
	if !marketplaceIDRe.MatchString(id) {
		writeJSONErr(w, 400, "Invalid extension ID.")
		return
	}
	extDir, catalogFile := marketplacePaths()
	_ = os.Remove(filepath.Join(extDir, id+".js"))
	cat := readMarketplaceCatalog()
	exts, _ := cat["extensions"].([]interface{})
	out := exts[:0]
	for _, e := range exts {
		if em, ok := e.(map[string]interface{}); ok && em["id"] == id {
			continue
		}
		out = append(out, e)
	}
	cat["extensions"] = out
	cat["updatedAt"] = time.Now().UTC().Format(time.RFC3339)
	catJSON, _ := json.MarshalIndent(cat, "", "  ")
	catJSON = append(catJSON, '\n')
	_ = writeFileAtomic(catalogFile, catJSON)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"ok": true, "id": id, "catalog": cat})
}

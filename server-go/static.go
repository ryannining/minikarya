package main

import (
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

var mimeTypes = map[string]string{
	".html":       "text/html; charset=utf-8",
	".js":         "text/javascript; charset=utf-8",
	".css":        "text/css; charset=utf-8",
	".json":       "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json; charset=utf-8",
	".svg":        "image/svg+xml",
	".png":        "image/png",
	".jpg":        "image/jpeg",
	".jpeg":       "image/jpeg",
	".gif":        "image/gif",
	".webp":       "image/webp",
	".ico":        "image/x-icon",
	".woff":       "font/woff",
	".woff2":      "font/woff2",
	".ttf":        "font/ttf",
	".otf":        "font/otf",
	".txt":        "text/plain; charset=utf-8",
	".md":         "text/plain; charset=utf-8",
	".wasm":       "application/wasm",
}

var compressibleExts = map[string]bool{
	".html": true, ".js": true, ".css": true, ".json": true,
	".svg": true, ".txt": true, ".md": true,
}

// repoRoot returns the repo root (the folder containing index.html). Robust to
// any cwd / binary location:
//  1. env MINISKETCH_ROOT (if set)
//  2. cwd contains index.html        (launcher runs from repo root)
//  3. parent of cwd contains index.html (run from inside server-go/)
//  4. relative to the executable        (server-go/bin/.. or server-go/..)
func repoRoot() string {
	if d := strings.TrimSpace(osGetenv("MINISKETCH_ROOT", "")); d != "" {
		if abs, err := filepath.Abs(d); err == nil {
			if _, err := os.Stat(filepath.Join(abs, "index.html")); err == nil {
				return abs
			}
		}
	}
	hasIndex := func(dir string) bool {
		_, err := os.Stat(filepath.Join(dir, "index.html"))
		return err == nil
	}
	if wd, err := os.Getwd(); err == nil {
		if hasIndex(wd) {
			return wd
		}
		if parent := filepath.Dir(wd); hasIndex(parent) {
			return parent
		}
	}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		for _, cand := range []string{
			filepath.Join(exeDir, "..", ".."),
			filepath.Join(exeDir, ".."),
		} {
			if hasIndex(cand) {
				return cand
			}
		}
	}
	if wd, err := os.Getwd(); err == nil {
		return wd
	}
	return "."
}

var forbiddenPrefixes = []string{
	"/server/", "/.git/", "/node_modules/", "/dist/",
}

func isForbidden(rel string) bool {
	if rel == "/server/.env" || rel == "/.env" || strings.HasPrefix(rel, "/.env.") ||
		rel == "/.git" || rel == "/dist" {
		return true
	}
	for _, p := range forbiddenPrefixes {
		if strings.HasPrefix(rel, p) {
			return true
		}
	}
	return false
}

func etagOf(stat os.FileInfo) string {
	h := sha256.New()
	fmt.Fprintf(h, "%d:%d", stat.Size(), stat.ModTime().UnixNano())
	return `"` + hex.EncodeToString(h.Sum(nil)) + `"`
}

func handleStatic(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Path
	if rel == "" || rel == "/" {
		rel = "/index.html"
	}
	p, err := urlPathUnescape(rel)
	if err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	if strings.HasSuffix(p, "/") {
		p += "index.html"
	}
	if isForbidden(p) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}

	root := repoRoot()
	clean := path.Clean(p)
	if strings.HasPrefix(clean, "/") {
		clean = strings.TrimPrefix(clean, "/")
	}
	full := filepath.Join(root, filepath.FromSlash(clean))
	if !strings.HasPrefix(full, root+string(os.PathSeparator)) && full != root {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}

	file := full
	if r.URL.Query().Get("raw") != "1" {
		distFile := filepath.Join(root, "dist", filepath.FromSlash(clean))
		if fi, err := os.Stat(distFile); err == nil && fi.Mode().IsRegular() {
			file = distFile
		}
	}

	stat, err := os.Stat(file)
	if err != nil || !stat.Mode().IsRegular() {
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "not found: "+p, http.StatusNotFound)
		return
	}

	ext := strings.ToLower(filepath.Ext(file))
	ct := mimeTypes[ext]
	if ct == "" {
		ct = "application/octet-stream"
	}

	etag := etagOf(stat)
	cacheCtrl := "no-cache"
	if p == "/sw.js" {
		cacheCtrl = "no-cache, no-store, must-revalidate"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", cacheCtrl)
	w.Header().Set("ETag", etag)
	if strings.HasPrefix(p, "/marketplace/") {
		w.Header().Set("Access-Control-Allow-Origin", "*")
	}
	if p == "/sw.js" {
		w.Header().Set("Service-Worker-Allowed", "/")
	}
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if compressibleExts[ext] && stat.Size() >= 512 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Vary", "Accept-Encoding")
		w.Header().Set("Content-Length", "")
		gz := gzip.NewWriter(w)
		defer gz.Close()
		f, err := os.Open(file)
		if err != nil {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		defer f.Close()
		if _, err := io.Copy(gz, f); err != nil {
			return
		}
		return
	}

	f, err := os.Open(file)
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Length", fmt.Sprint(stat.Size()))
	io.Copy(w, f)
}

func urlPathUnescape(s string) (string, error) {
	out := s
	i := strings.IndexByte(s, '%')
	if i >= 0 {
		decoded, err := urlPathUnescapeOnce(s)
		if err != nil {
			return "", err
		}
		out = decoded
	}
	return out, nil
}

func urlPathUnescapeOnce(s string) (string, error) {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '%' && i+2 < len(s) {
			hi := unhex(s[i+1])
			lo := unhex(s[i+2])
			if hi >= 0 && lo >= 0 {
				b.WriteByte(byte(hi<<4 | lo))
				i += 2
				continue
			}
			return "", fmt.Errorf("bad escape")
		}
		b.WriteByte(c)
	}
	return b.String(), nil
}

func unhex(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	}
	return -1
}

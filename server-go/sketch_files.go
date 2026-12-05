package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type sketchNode struct {
	Name     string       `json:"name"`
	Path     string       `json:"path"`
	Type     string       `json:"type"`
	Size     int64        `json:"size,omitempty"`
	Mtime    int64        `json:"mtime,omitempty"`
	Checksum string       `json:"checksum,omitempty"`
	Children []sketchNode `json:"children,omitempty"`
}

func sketchRootDir() string {
	return filepath.Join(repoRoot(), "sketch")
}

func resolveSketchPath(root, relPath string) (string, string, bool) {
	clean := strings.TrimLeft(strings.ReplaceAll(relPath, "\\", "/"), "/")
	if clean == "" || strings.ContainsRune(clean, 0) {
		return "", "", false
	}
	resolved := filepath.Clean(filepath.Join(root, filepath.FromSlash(clean)))
	rootClean := filepath.Clean(root)
	if resolved != rootClean && !strings.HasPrefix(resolved, rootClean+string(filepath.Separator)) {
		return "", "", false
	}
	rel, err := filepath.Rel(rootClean, resolved)
	if err != nil {
		return "", "", false
	}
	return resolved, filepath.ToSlash(rel), true
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func maybeGunzip(b []byte) ([]byte, error) {
	if len(b) >= 2 && b[0] == 0x1f && b[1] == 0x8b {
		gr, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			return nil, err
		}
		defer gr.Close()
		return io.ReadAll(gr)
	}
	return b, nil
}

func gzipBytes(b []byte) ([]byte, error) {
	var out bytes.Buffer
	gw := gzip.NewWriter(&out)
	if _, err := gw.Write(b); err != nil {
		return nil, err
	}
	if err := gw.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func isSketchFileName(name string) bool {
	low := strings.ToLower(name)
	return strings.HasSuffix(low, ".sketch") || strings.HasSuffix(low, ".json")
}

func buildSketchTree(dir, relBase string) []sketchNode {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []sketchNode{}
	}
	var dirs []sketchNode
	var files []sketchNode
	for _, ent := range entries {
		name := ent.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		full := filepath.Join(dir, name)
		rel := name
		if relBase != "" {
			rel = relBase + "/" + name
		}
		if ent.IsDir() {
			dirs = append(dirs, sketchNode{
				Name:     name,
				Path:     rel,
				Type:     "dir",
				Children: buildSketchTree(full, rel),
			})
		} else if ent.Type().IsRegular() && isSketchFileName(name) {
			buf, err := os.ReadFile(full)
			if err != nil {
				continue
			}
			info, err := ent.Info()
			var sz, mt int64
			if err == nil {
				sz = info.Size()
				mt = info.ModTime().UnixMilli()
			}
			files = append(files, sketchNode{
				Name:     name,
				Path:     rel,
				Type:     "file",
				Size:     sz,
				Mtime:    mt,
				Checksum: sha256Hex(buf),
			})
		}
	}
	sort.Slice(dirs, func(i, j int) bool {
		return strings.ToLower(dirs[i].Name) < strings.ToLower(dirs[j].Name)
	})
	sort.Slice(files, func(i, j int) bool {
		return strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name)
	})
	out := make([]sketchNode, 0, len(dirs)+len(files))
	out = append(out, dirs...)
	out = append(out, files...)
	return out
}

func writeJSONStatus(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func handleSketchFiles(w http.ResponseWriter, r *http.Request) {
	root := sketchRootDir()
	if err := os.MkdirAll(root, 0o755); err != nil {
		writeJSONStatus(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Cannot create sketch directory"})
		return
	}

	switch r.URL.Path {
	case "/api/sketch-files":
		if r.Method != http.MethodGet {
			writeJSONStatus(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
			return
		}
		writeJSONStatus(w, http.StatusOK, map[string]any{
			"ok":   true,
			"tree": buildSketchTree(root, ""),
		})

	case "/api/sketch-files/read":
		if r.Method != http.MethodGet {
			writeJSONStatus(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
			return
		}
		resolved, rel, ok := resolveSketchPath(root, r.URL.Query().Get("path"))
		if !ok {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid path"})
			return
		}
		buf, err := os.ReadFile(resolved)
		if err != nil {
			writeJSONStatus(w, http.StatusNotFound, map[string]any{"ok": false, "error": "File not found"})
			return
		}
		plain, err := maybeGunzip(buf)
		if err != nil {
			writeJSONStatus(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to decompress file"})
			return
		}
		writeJSONStatus(w, http.StatusOK, map[string]any{
			"ok":       true,
			"path":     rel,
			"content":  string(plain),
			"checksum": sha256Hex(buf),
		})

	case "/api/sketch-files/save":
		if r.Method != http.MethodPost {
			writeJSONStatus(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
			return
		}
		bodyBytes, err := io.ReadAll(io.LimitReader(r.Body, 24*1024*1024))
		if err != nil {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Failed to read body"})
			return
		}
		var req struct {
			Path             string  `json:"path"`
			Content          *string `json:"content"`
			ExpectedChecksum string  `json:"expectedChecksum"`
			Force            bool    `json:"force"`
		}
		if err := json.Unmarshal(bodyBytes, &req); err != nil {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid JSON"})
			return
		}
		resolved, rel, ok := resolveSketchPath(root, req.Path)
		if !ok || !isSketchFileName(rel) {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid file path"})
			return
		}
		if req.Content == nil {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Missing content"})
			return
		}
		if !req.Force && req.ExpectedChecksum != "" {
			if curBuf, err := os.ReadFile(resolved); err == nil {
				curSum := sha256Hex(curBuf)
				if curSum != req.ExpectedChecksum {
					writeJSONStatus(w, http.StatusConflict, map[string]any{
						"ok":              false,
						"conflict":        true,
						"currentChecksum": curSum,
						"error":           "File has been modified on the server",
					})
					return
				}
			}
		}
		if err := os.MkdirAll(filepath.Dir(resolved), 0o755); err != nil {
			writeJSONStatus(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to create folder"})
			return
		}
		outBuf, err := gzipBytes([]byte(*req.Content))
		if err != nil {
			writeJSONStatus(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to compress file"})
			return
		}
		if err := os.WriteFile(resolved, outBuf, 0o644); err != nil {
			writeJSONStatus(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save file"})
			return
		}
		writeJSONStatus(w, http.StatusOK, map[string]any{
			"ok":       true,
			"path":     rel,
			"checksum": sha256Hex(outBuf),
		})

	case "/api/sketch-files/mkdir":
		if r.Method != http.MethodPost {
			writeJSONStatus(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
			return
		}
		bodyBytes, err := io.ReadAll(io.LimitReader(r.Body, 64*1024))
		if err != nil {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Failed to read body"})
			return
		}
		var req struct {
			Path string `json:"path"`
		}
		if err := json.Unmarshal(bodyBytes, &req); err != nil {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid JSON"})
			return
		}
		resolved, rel, ok := resolveSketchPath(root, req.Path)
		if !ok {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid folder path"})
			return
		}
		if err := os.MkdirAll(resolved, 0o755); err != nil {
			writeJSONStatus(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to create folder"})
			return
		}
		writeJSONStatus(w, http.StatusOK, map[string]any{"ok": true, "path": rel})

	default:
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Not found"})
	}
}

package main

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
)

// osGetenv reads an env var; optional default when unset/empty.
func osGetenv(k string, def ...string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	if len(def) > 0 {
		return def[0]
	}
	return ""
}

// writeJSON writes a JSON response (used by extension_disk endpoints and friends).
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

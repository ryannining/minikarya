// MiniKarya Go server — standalone replacement for `node server/serve.js`.
//
//   go build -o minikarya-go main.go static.go karyacnc.go aibridge.go marketplace.go
//   ./minikarya-go [port]          (default 8090, binds 0.0.0.0 = LAN)
//
// Serves the repository root (repo is one dir above this package), prefers the
// dist/ mirror like the Node server, adds the PWA headers, and exposes the
// KaryaCNC LAN proxy + the AI bridge + the marketplace/saved-extension API.
//
// Stdlib only — no external modules, no `go get`, single static binary.
package main

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
)

func main() {
	port := "8090"
	if len(os.Args) > 1 && os.Args[1] != "" {
		port = os.Args[1]
	}
	addr := "0.0.0.0:" + port

	mux := http.NewServeMux()
	// API first (mirror of serve.js dispatch order).
	mux.HandleFunc("/api/karyacnc/upload", handleKaryaUpload)
	mux.HandleFunc("/api/karyacnc/startjob", handleKaryaStartJob)
	mux.HandleFunc("/api/karyacnc/health", handleKaryaHealth)
	mux.HandleFunc("/health", handleHealth)
	mux.HandleFunc("/api/chat", handleAIChat)
	mux.HandleFunc("/api/models", handleAIModels)
	mux.HandleFunc("/api/marketplace/catalog", handleMarketplaceAPI)
	mux.HandleFunc("/api/marketplace/publish", handleMarketplaceAPI)
	mux.HandleFunc("/api/marketplace/extensions/", handleMarketplaceAPI)
	mux.HandleFunc("/api/extensions/save", handleExtensionSaveDisk)
	mux.HandleFunc("/api/extensions/saved", handleExtensionSavedDisk)
	mux.HandleFunc("/api/sketch-files", handleSketchFiles)
	mux.HandleFunc("/api/sketch-files/", handleSketchFiles)
	mux.HandleFunc("/", handleStatic)

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Port "+port+" sudah dipakai — kemungkinan server lama masih jalan.")
		fmt.Fprintln(os.Stderr, "  ss -ltnp | grep "+port+"   # lihat PID pemegang port")
		fmt.Fprintln(os.Stderr, "  kill <PID>")
		os.Exit(1)
	}

	svr := &http.Server{Handler: mux}
	fmt.Printf("minikarya-go server (statis + AI bridge + KaryaCNC proxy) on:\n")
	fmt.Printf("  http://localhost:%s/\n", port)
	for _, ip := range lanIPv4List() {
		fmt.Printf("  http://%s:%s/\n", ip, port)
	}
	fmt.Printf("  AI bridge: endpoint /api/chat di port yang sama — \"AI bridge URL\" di Settings boleh kosong\n")
	fmt.Printf("  KaryaCNC proxy: POST /api/karyacnc/upload & GET /api/karyacnc/startjob\n")
	if err := svr.Serve(ln); err != nil {
		fmt.Fprintln(os.Stderr, "server error:", err)
		os.Exit(1)
	}
}

func lanIPv4List() []string {
	var out []string
	ifaces, err := net.Interfaces()
	if err != nil {
		return out
	}
	for _, iface := range ifaces {
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() {
				continue
			}
			if v4 := ip.To4(); v4 != nil {
				out = append(out, v4.String())
			}
		}
	}
	return out
}

// jsonEscape writes a JSON string-safe value (used for error messages).
func jsonEscape(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	s = strings.ReplaceAll(s, "\n", `\n`)
	return s
}

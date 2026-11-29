#!/usr/bin/env bash
# MiniSketch + KaryaCNC CAM — Go server launcher (macOS).
# Reads the same variables as start-go-linux.sh; opens http://localhost:PORT.
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-8090}"
BIN="server-go/bin/minisketch-go"
if [ ! -x "$BIN" ] && [ -x "server-go/minisketch-go" ]; then
  BIN="server-go/minisketch-go"
fi

if [ ! -x "$BIN" ]; then
  if command -v go >/dev/null 2>&1 || [ -n "${GOROOT:-}" ]; then
    echo "[info] Binary Go tidak ada — membangun dulu..."
    GO_BIN="${GO:-go}"
    if ! command -v "$GO_BIN" >/dev/null 2>&1 && [ -n "${GOROOT:-}" ]; then
      GO_BIN="$GOROOT/bin/go"
    fi
    ( cd server-go && CGO_ENABLED=0 "$GO_BIN" build -ldflags="-s -w" -o bin/minisketch-go . )
  else
    echo ""
    echo "[ERROR] Binary Go tidak ditemukan: $BIN"
    echo "        Bangun manual: cd server-go && ./build.sh"
    echo "        (atau pasang Go: https://go.dev/dl/)"
    exit 1
  fi
fi

if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:${PORT}/api/karyacnc/health"; then
  echo "Server Go sudah berjalan di http://localhost:${PORT}/"
  open "http://localhost:${PORT}/" >/dev/null 2>&1 || true
  exit 0
fi

echo "============================================================"
echo " MiniSketch + KaryaCNC CAM — Go server"
echo "============================================================"
(sleep 1 && open "http://localhost:${PORT}/" >/dev/null 2>&1) &

echo "Menjalankan server di http://localhost:${PORT}/ ..."
echo "Tekan Ctrl+C untuk menghentikan server."
echo ""
exec "$BIN" "$PORT"

#!/usr/bin/env bash
# MiniSketch + KaryaCNC CAM — Go server launcher (Linux / macOS).
# Uses the prebuilt static binary; builds it on first run if Go exists.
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

open_browser() {
  local url="$1"
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 || true
  elif command -v gio >/dev/null 2>&1; then
    gio open "$url" >/dev/null 2>&1 || true
  elif [ "$(uname)" = "Darwin" ]; then
    open "$url" >/dev/null 2>&1 || true
  fi
}

if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:${PORT}/api/karyacnc/health"; then
  echo "Server Go sudah berjalan di http://localhost:${PORT}/"
  open_browser "http://localhost:${PORT}/"
  exit 0
fi

echo "============================================================"
echo " MiniSketch + KaryaCNC CAM — Go server"
echo "============================================================"
if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || [ "$(uname)" = "Darwin" ]; then
  (sleep 1 && open_browser "http://localhost:${PORT}/") &
fi

echo "Menjalankan server di http://localhost:${PORT}/ ..."
echo "Tekan Ctrl+C untuk menghentikan server."
echo ""
exec "$BIN" "$PORT"

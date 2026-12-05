#!/usr/bin/env bash
# MiniKarya + KaryaCNC CAM — Go server launcher (Linux / macOS).
# Uses the prebuilt static binary; builds it on first run if Go exists.
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-8090}"
BIN="server-go/bin/minikarya-go"
GO_SRC="server-go/main.go"

# Prefer the freshly built binary; fall back to a prebuilt one only if we cannot build.
if [ ! -x "$BIN" ] && [ -x "server-go/minikarya-go" ]; then
  BIN="server-go/minikarya-go"
fi

# Resolve a usable Go toolchain (plain `go`, $GO, or $GOROOT/bin/go).
resolve_go() {
  if command -v "${GO:-go}" >/dev/null 2>&1; then
    echo "${GO:-go}"
  elif [ -n "${GOROOT:-}" ] && [ -x "${GOROOT}/bin/go" ]; then
    echo "${GOROOT}/bin/go"
  else
    echo ""
  fi
}

# Rebuild when the binary is missing OR any Go source is newer than it, so the
# server always matches the latest API in server/serve.js (e.g. /api/sketch-files).
needs_build() {
  [ -x "$BIN" ] || return 0
  [ -f "$GO_SRC" ] || return 0
  [ -n "$(find server-go -maxdepth 1 -name '*.go' -newer "$BIN" -print -quit 2>/dev/null)" ]
}

GO_BIN="$(resolve_go)"
if needs_build; then
  if [ -n "$GO_BIN" ]; then
    echo "[info] Membangun binary Go (source lebih baru dari binary)..."
    mkdir -p server-go/bin
    if ( cd server-go && CGO_ENABLED=0 "$GO_BIN" build -ldflags="-s -w" -o bin/minikarya-go . ); then
      BIN="server-go/bin/minikarya-go"
    else
      echo "[warn] Build gagal — memakai binary yang sudah ada (bisa jadi lawas)."
    fi
  elif [ ! -x "$BIN" ]; then
    echo ""
    echo "[ERROR] Binary Go tidak ditemukan: $BIN"
    echo "        Bangun manual: cd server-go && ./build.sh"
    echo "        (atau pasang Go: https://go.dev/dl/)"
    exit 1
  else
    echo "[warn] Ada perubahan source Go tapi Go tidak terpasang — memakai binary lama."
    echo "        Pasang Go agar server selalu sinkron dengan API terbaru."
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
echo " MiniKarya + KaryaCNC CAM — Go server"
echo "============================================================"
if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || [ "$(uname)" = "Darwin" ]; then
  (sleep 1 && open_browser "http://localhost:${PORT}/") &
fi

echo "Menjalankan server di http://localhost:${PORT}/ ..."
echo "Tekan Ctrl+C untuk menghentikan server."
echo ""
exec "$BIN" "$PORT"

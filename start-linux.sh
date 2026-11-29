#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
PORT="${PORT:-8090}"

export PATH="/usr/local/bin:$HOME/.local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

echo "============================================================"
echo " MiniSketch + KaryaCNC CAM - Linux Local Server Launcher"
echo "============================================================"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "[ERROR] Node.js tidak ditemukan."
  echo "Pasang Node.js v18+ melalui package manager distro Anda atau https://nodejs.org/"
  exit 1
fi

NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo ""
  echo "[ERROR] Node.js v$NODE_MAJOR terlalu lama. Diperlukan Node.js v18+."
  exit 1
fi

open_browser() {
  local url="$1"
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 || true
  elif command -v gio >/dev/null 2>&1; then
    gio open "$url" >/dev/null 2>&1 || true
  fi
}

if node -e "const http=require('http');const r=http.get('http://127.0.0.1:${PORT}/api/karyacnc/health',res=>process.exit(res.statusCode===200?0:1));r.on('error',()=>process.exit(1));r.setTimeout(600,()=>{r.destroy();process.exit(1);});" >/dev/null 2>&1; then
  echo "Server MiniSketch sudah berjalan di http://localhost:${PORT}/"
  open_browser "http://localhost:${PORT}/"
  exit 0
fi

if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
  (sleep 1 && open_browser "http://localhost:${PORT}/") &
fi

echo "Menjalankan server di http://localhost:${PORT}/ ..."
echo "Tekan Ctrl+C untuk menghentikan server."
echo ""
node server/serve.js "$PORT"

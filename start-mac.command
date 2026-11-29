#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
PORT="${PORT:-8090}"

# Finder .command launches with a minimal PATH; add common Homebrew / nvm / local Node paths
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

echo "============================================================"
echo " MiniSketch + KaryaCNC CAM - macOS Local Server Launcher"
echo "============================================================"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "[ERROR] Node.js tidak ditemukan."
  echo "Pasang Node.js v18+ via https://nodejs.org/ atau: brew install node"
  echo ""
  read -r -p "Tekan Enter untuk menutup..." _
  exit 1
fi

NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo ""
  echo "[ERROR] Node.js v$NODE_MAJOR terlalu lama. Diperlukan Node.js v18+."
  echo ""
  read -r -p "Tekan Enter untuk menutup..." _
  exit 1
fi

if node -e "const http=require('http');const r=http.get('http://127.0.0.1:${PORT}/api/karyacnc/health',res=>process.exit(res.statusCode===200?0:1));r.on('error',()=>process.exit(1));r.setTimeout(600,()=>{r.destroy();process.exit(1);});" >/dev/null 2>&1; then
  echo "Server MiniSketch sudah berjalan di http://localhost:${PORT}/"
  open "http://localhost:${PORT}/"
  exit 0
fi

(sleep 1 && open "http://localhost:${PORT}/" >/dev/null 2>&1) &
echo "Menjalankan server di http://localhost:${PORT}/ ..."
echo "Tekan Ctrl+C untuk menghentikan server."
echo ""
node server/serve.js "$PORT"

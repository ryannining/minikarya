#!/usr/bin/env bash
# package-release.sh — Buat paket distribusi MiniSketch (Go server + frontend
# runtime) siap kirim ke customer.
#
#   ./scripts/package-release.sh [linux|windows|both] [version]
#
# Hasil: release/minisketch-go-<version>-<os>-<arch>.zip
# Isi paket: binary Go + launcher + file frontend RUNTIME saja
# (TANPA .git, node_modules, server Node, testing/, tests/, docs dev, skrip
# build, contoh .sketch, dll).

set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"

PLAT="${1:-both}"
VERSION="${2:-$(git describe --tags 2>/dev/null || git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d)}"
VERSION="${VERSION//\//-}"

# ---------- frontend runtime: file & dir di root ----------
ROOT_FILES=(
  index.html styles.css loader.js ui-i18n.js core.js app.js help.js
  manifest.webmanifest icon.svg
  pwa-192x192.png pwa-512x512.png pwa-maskable-512x512.png
  apple-touch-icon.png favicon.ico
)
ROOT_DIRS=(app ai cloud docs extensions marketplace public tools ui)

# pruned from fonts: *.py (build/utility) + build.js (generator)
FONTS_KEEP="*.js *.json"
FONTS_DROP="build.js"

build_binary() {
  local os="$1"
  local bin="server-go/bin"
  local gobin="${GO:-go}"
  if ! command -v "$gobin" >/dev/null 2>&1 && [ -n "${GOROOT:-}" ]; then
    gobin="$GOROOT/bin/go"
  fi
  if [ "$os" = "windows" ]; then
    if [ ! -f "$bin/minisketch-go.exe" ]; then
      echo "[build] windows binary..."
      ( cd server-go && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 "$gobin" build -ldflags="-s -w" -o bin/minisketch-go.exe . )
    fi
  else
    if [ ! -x "$bin/minisketch-go" ]; then
      echo "[build] linux binary..."
      ( cd server-go && CGO_ENABLED=0 "$gobin" build -ldflags="-s -w" -o bin/minisketch-go . )
    fi
  fi
}

stage_assets() {
  local stage="$1"
  mkdir -p "$stage"
  for f in "${ROOT_FILES[@]}"; do
    [ -f "$f" ] && cp -a "$f" "$stage/"
  done
  for d in "${ROOT_DIRS[@]}"; do
    [ -d "$d" ] && cp -a "$d" "$stage/"
  done
  # fonts: buang build helper
  if [ -d "$stage/fonts" ]; then
    find "$stage/fonts" -maxdepth 1 -name '*.py' -delete
    rm -f "$stage/fonts/build.js"
  fi
  # marketplace/static CORS: tetap
  # README singkat utk customer
  cat > "$stage/README-CUSTOMER.txt" <<'EOF'
MiniSketch + KaryaCNC CAM — Go server
======================================

CARA MENJALANKAN
- Linux/macOS: buka terminal di folder ini, lalu:  ./start-linux.sh
- Windows: double-click  start-windows.bat
- Server jalan di  http://localhost:8090/   (browser terbuka otomatis)
- Untuk ganti port: PORT=8888 ./start-linux.sh

KONEKSI KE MESIN CNC
- Beri IP mesin di tab KaryaCNC CAM (mis. 192.168.1.50).
- PC dan mesin harus satu jaringan LAN.
- Upload memakai HTTP langsung / proxy server; jangan buka app lewat
  HTTPS dari internet kalau mau kirim job ke mesin LAN.

AI CHAT (opsional)
- Settings -> AI chat -> isi base URL + API key + model (BYOK).
EOF
}

launcher_linux() {
  local stage="$1" os="$2"
  cat > "$stage/start-linux.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8090}"
open_browser() {
  command -v xdg-open >/dev/null 2>&1 && xdg-open "$1" >/dev/null 2>&1 || true
  command -v gio >/dev/null 2>&1 && gio open "$1" >/dev/null 2>&1 || true
}
if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:${PORT}/api/karyacnc/health"; then
  echo "Server sudah berjalan di http://localhost:${PORT}/"
  open_browser "http://localhost:${PORT}/"
  exit 0
fi
( sleep 1 && open_browser "http://localhost:${PORT}/" ) &
echo "Menjalankan MiniSketch di http://localhost:${PORT}/ ..."
echo "Tekan Ctrl+C untuk berhenti."
exec ./minisketch-go "$PORT"
EOF
  chmod +x "$stage/start-linux.sh"
}

launcher_windows() {
  local stage="$1"
  cat > "$stage/start-windows.bat" <<'EOF'
@echo off
setlocal
cd /d "%~dp0"
if "%PORT%"=="" set "PORT=8090"
powershell -NoProfile -Command "try{$r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:%PORT%/api/karyacnc/health' -TimeoutSec 2;exit 0}catch{exit 1}"
if not errorlevel 1 (
  echo Server sudah berjalan di http://localhost:%PORT%/
  start "" "http://localhost:%PORT%/"
  exit /b 0
)
start "" /b cmd /c "timeout /t 1 /nobreak >nul & start "" "http://localhost:%PORT%/""
echo Menjalankan MiniSketch di http://localhost:%PORT%/ ...
echo Tekan Ctrl+C untuk berhenti.
minisketch-go.exe %PORT%
pause
EOF
}

mkdir -p release
rm -rf release/stage
mkdir -p release/stage

case "$PLAT" in
  linux|windows)
    PLAN="$PLAT"
    ;;
  both|"")
    PLAN="linux windows"
    ;;
  *)
    echo "platform tidak dikenal: $PLAT (linux|windows|both)"; exit 1;;
esac

for os in $PLAN; do
  echo "==> paket: $os"
  build_binary "$os"
  STAGE="release/stage/minisketch-go-$VERSION-$os"
  rm -rf "$STAGE"
  stage_assets "$STAGE"
  if [ "$os" = "windows" ]; then
    cp server-go/bin/minisketch-go.exe "$STAGE/"
    launcher_windows "$STAGE"
    OUT="release/minisketch-go-$VERSION-windows-x64.zip"
  else
    cp server-go/bin/minisketch-go "$STAGE/"
    launcher_linux "$STAGE" "$os"
    OUT="release/minisketch-go-$VERSION-linux-x64.zip"
  fi
  rm -f "$OUT"
  ( cd release/stage && zip -r -9 "../$(basename "$OUT")" "minisketch-go-$VERSION-$os" >/dev/null )
  echo "   -> $OUT ($(du -h "$OUT" | cut -f1))"
done

rm -rf release/stage
echo "Selesai. Paket di folder release/"

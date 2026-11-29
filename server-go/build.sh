#!/usr/bin/env bash
# Build the MiniSketch Go server for Linux (static) and Windows.
set -euo pipefail
cd "$(dirname "$0")"

GO_BIN="${GO:-go}"
if ! command -v "$GO_BIN" >/dev/null 2>&1 && [ -n "${GOROOT:-}" ]; then
  GO_BIN="$GOROOT/bin/go"
fi

mkdir -p bin

echo "==> Linux amd64 (static)"
CGO_ENABLED=0 "$GO_BIN" build -ldflags="-s -w" -o bin/minisketch-go .
echo "==> Windows amd64 (static)"
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 "$GO_BIN" build -ldflags="-s -w" -o bin/minisketch-go.exe .

ls -lh bin/

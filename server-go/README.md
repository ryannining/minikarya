# MiniSketch Go Server (`server-go/`)

Standalone replacement for `node server/serve.js` — **one static binary, zero
runtime dependencies, no `npm install`, no Node**. Stdlib-only.

| | |
|---|---|
| Build | `go build -ldflags="-s -w" -o minisketch-go .` |
| Run | `./minisketch-go [port]` (default 8090, binds 0.0.0.0 = LAN) |
| Static | `CGO_ENABLED=0 go build -ldflags="-s -w" -o minisketch-go .` |
| Windows | `CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -ldflags="-s -w" -o minisketch-go.exe .` |

## What it serves (parity with the Node server)

- **Static files** from the repo root (one dir above this package), preferring
  the `dist/` mirror when present; `?raw=1` forces source. Same forbidden list
  (`/server/`, `/.git/`, `/node_modules/`, `/dist/`, `.env`), mime map, ETag
  revalidation and gzip for compressible assets.
- **PWA headers**: `sw.js` gets `Service-Worker-Allowed: /` +
  `Cache-Control: no-store`; `manifest.webmanifest` served as
  `application/manifest+json`; `/marketplace/*` gets CORS `*`.
- **KaryaCNC LAN proxy** (same contract as Node):
  - `GET  /api/karyacnc/health`
  - `POST /api/karyacnc/upload?ip=...&filename=...` (raw body or JSON
    `{ip, filename, dataBase64}`), forwards to `http://<ip>/upload` as
    multipart `file1`, 32 MB cap, 60s timeout, LAN/mDNS target validation.
  - `GET  /api/karyacnc/startjob?ip=...&jobname=...`
- **AI bridge** (ported from the working Go bridge in the KaryaCNC repo):
  - `GET  /health`
  - `POST /api/chat` — SSE streaming proxy (OpenAI-compatible + Gemini
    adapter, tool-call assembly with clamped args, 429 retry-once, retry
    without thinking flags on 400).
  - `POST /api/models` — provider model list / connection test.
- **Marketplace + saved extensions**:
  - `GET /api/marketplace/catalog`, `POST /api/marketplace/publish`,
    `GET|DELETE /api/marketplace/extensions/{id}` (writes to the repo's
    `marketplace/` folder).
  - `POST /api/extensions/save`, `GET|DELETE /api/extensions/saved`
    (private-network only, writes to `extensions/saved/`).

## Notes / gaps vs the Node server

- Brotli is not implemented (gzip only) — results are byte-identical for the
  browser, just slightly larger on the wire for `.br`-only clients (none in
  practice).
- No `vendor/firebase/*` serving — cloud sync falls back to the Google CDN
  (same as when Node's `node_modules` is absent).
- `dist/` is **not** built by this server; run `npm run build` once (or copy a
  prebuilt `dist/`) if you want minified mirrors. Without `dist/` the source
  files are served directly, which is fine.
- No WebSocket bridge / no Wails — this is a pure HTTP server.

## Build script

`./build.sh` produces `bin/minisketch-go` (Linux, static) and
`bin/minisketch-go.exe` (Windows) using `go` from PATH or
`$GOROOT/bin/go`.

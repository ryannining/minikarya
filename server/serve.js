'use strict';
// MiniKarya combined server: static files + AI bridge on ONE port.
//
//   node server/serve.js [port]        (default 8090, binds 0.0.0.0 = LAN)
//
// Requests to /health and /api/* are delegated to the AI bridge
// (server/ai-bridge.js, the same handler the standalone bridge serves);
// everything else is the no-store static server from static-nocache.js,
// so an edit to app.js/styles.css shows up on the next pull-to-refresh.
//
// From another PC or phone: http://<ip-desktop-ini>:8090/
// In MiniKarya settings, AI bridge URL may stay EMPTY: the app then uses its
// own origin (http://<host>:8090). Fill it in only for a bridge elsewhere.

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { bridgeHandler } = require('./ai-bridge.js');

const PORT = +(process.argv[2] || process.env.PORT || 8090);
const ROOT = path.resolve(__dirname, '..');
const DIST_ROOT = path.join(ROOT, 'dist');
const SKETCH_ROOT = path.join(ROOT, 'sketch');
const ENV_RAW = process.env.MINIKARYA_RAW === '1';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm'
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt', '.md']);
const MIN_COMPRESS_BYTES = 512;

// Bounded in-memory cache for compressed responses so hot assets don't re-run Brotli/Gzip.
const MAX_CACHE_ENTRIES = 128;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const compressCache = new Map();
let compressCacheBytes = 0;

function cacheGet(key) {
  const val = compressCache.get(key);
  if (!val) return null;
  // Touch LRU order.
  compressCache.delete(key);
  compressCache.set(key, val);
  return val;
}

function cacheSet(key, buf) {
  if (!buf || buf.length > MAX_CACHE_BYTES / 2) return;
  const prev = compressCache.get(key);
  if (prev) {
    compressCacheBytes -= prev.length;
    compressCache.delete(key);
  }
  while (compressCache.size >= MAX_CACHE_ENTRIES || compressCacheBytes + buf.length > MAX_CACHE_BYTES) {
    const oldestKey = compressCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = compressCache.get(oldestKey);
    compressCache.delete(oldestKey);
    if (oldest) compressCacheBytes -= oldest.length;
  }
  compressCache.set(key, buf);
  compressCacheBytes += buf.length;
}

function pickEncoding(req, ext, size) {
  if (!COMPRESSIBLE_EXTS.has(ext) || size < MIN_COMPRESS_BYTES) return '';
  const ae = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (/\bbr\b/.test(ae)) return 'br';
  if (/\bgzip\b/.test(ae)) return 'gzip';
  return '';
}

function compressBuffer(buf, enc, cb) {
  if (enc === 'br') {
    zlib.brotliCompress(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
    }, cb);
    return;
  }
  if (enc === 'gzip') {
    zlib.gzip(buf, { level: 6 }, cb);
    return;
  }
  cb(null, buf);
}

function makeEtag(stat, enc) {
  const base = stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16);
  return 'W/"' + base + (enc ? '-' + enc : '') + '"';
}

function sendStaticBuffer(req, res, { cacheKey, buf, ext, etag, enc, extraHeaders }) {
  const headers = {
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'ETag': etag,
    ...(extraHeaders || {})
  };
  if (COMPRESSIBLE_EXTS.has(ext)) {
    headers['Vary'] = 'Accept-Encoding';
  }
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (!enc) {
    headers['Content-Length'] = buf.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : buf);
    return;
  }
  const cached = cacheKey ? cacheGet(cacheKey) : null;
  if (cached) {
    headers['Content-Encoding'] = enc;
    headers['Content-Length'] = cached.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : cached);
    return;
  }
  compressBuffer(buf, enc, (zerr, zbuf) => {
    if (zerr || !zbuf) {
      headers['Content-Length'] = buf.length;
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : buf);
      return;
    }
    if (cacheKey) cacheSet(cacheKey, zbuf);
    headers['Content-Encoding'] = enc;
    headers['Content-Length'] = zbuf.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : zbuf);
  });
}

// Strict LAN/local host validation so the KaryaCNC HTTP upload helper can
// never be abused as a general SSRF proxy against external or metadata IPs.
function parseKaryaMachineTarget(rawIp) {
  const s = String(rawIp || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const m = s.match(/^([a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/);
  if (!m) return null;
  const host = m[1];
  const port = m[2] ? parseInt(m[2], 10) : 80;
  if (!(port >= 1 && port <= 65535)) return null;
  const isPrivateIpv4 = (
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
  const isLocalMdns = /^[a-zA-Z0-9-]+\.local$/i.test(host) || host === 'localhost';
  if (!isPrivateIpv4 && !isLocalMdns) return null;
  if (isPrivateIpv4 && host.split('.').some(oct => parseInt(oct, 10) > 255)) return null;
  return { host, port };
}

const KARYA_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Private-Network': 'true'
};

function getLanIpv4List() {
  const nets = require('os').networkInterfaces();
  const addrs = [];
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family === 'IPv4' && !n.internal) addrs.push(n.address);
    }
  }
  return addrs;
}

function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders || {})
  });
  res.end(body);
}

function sanitizeKaryaFilename(raw) {
  const clean = String(raw || 'minikarya_job.gcode').replace(/[^a-zA-Z0-9._-]/g, '_');
  return clean || 'minikarya_job.gcode';
}

function handleKaryaCncProxy(req, res, pathname) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, KARYA_CORS_HEADERS);
    res.end();
    return;
  }

  if (pathname === '/api/karyacnc/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, service: 'karyacnc-proxy', port: PORT, lanIps: getLanIpv4List() }, KARYA_CORS_HEADERS);
    return;
  }

  if (pathname === '/api/karyacnc/upload' && req.method === 'POST') {
    let parsedUrl = null;
    try { parsedUrl = new URL(req.url, 'http://x'); } catch (e) { parsedUrl = null; }
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    const isJson = ct.includes('application/json');

    const chunks = [];
    let total = 0;
    let abortedTooLarge = false;
    const MAX_UPLOAD_BODY = 32 * 1024 * 1024;
    req.on('data', (c) => {
      if (abortedTooLarge) return;
      total += c.length;
      if (total > MAX_UPLOAD_BODY) {
        abortedTooLarge = true;
        sendJson(res, 413, { error: 'Payload too large (max 32 MB)' }, KARYA_CORS_HEADERS);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (abortedTooLarge) return;
      const rawBody = Buffer.concat(chunks);
      let rawIp = '';
      let rawFilename = '';
      let fileBuf = null;

      if (isJson) {
        let payload;
        try {
          payload = JSON.parse(rawBody.toString('utf8'));
        } catch (e) {
          sendJson(res, 400, { error: 'Invalid JSON body' }, KARYA_CORS_HEADERS);
          return;
        }
        rawIp = payload && payload.ip;
        rawFilename = payload && payload.filename;
        fileBuf = Buffer.from(String((payload && payload.dataBase64) || ''), 'base64');
      } else {
        rawIp = parsedUrl ? parsedUrl.searchParams.get('ip') : '';
        rawFilename = parsedUrl ? parsedUrl.searchParams.get('filename') : '';
        fileBuf = rawBody;
      }

      const target = parseKaryaMachineTarget(rawIp);
      if (!target) {
        sendJson(res, 400, { error: 'Invalid or non-LAN machine IP (use 192.168.x.x, 10.x.x.x, 172.16-31.x.x, or *.local)' }, KARYA_CORS_HEADERS);
        return;
      }
      const filename = sanitizeKaryaFilename(rawFilename);
      if (!fileBuf || !fileBuf.length) {
        sendJson(res, 400, { error: 'Empty GX / G-code payload' }, KARYA_CORS_HEADERS);
        return;
      }

      const boundary = '----KaryaCNCBoundary' + Date.now().toString(16);
      const head = Buffer.from(
        '--' + boundary + '\r\n' +
        'Content-Disposition: form-data; name="file1"; filename="' + filename + '"\r\n' +
        'Content-Type: application/octet-stream\r\n\r\n',
        'utf8'
      );
      const tail = Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8');
      const bodyBuf = Buffer.concat([head, fileBuf, tail]);

      let settled = false;
      const doneJson = (status, obj) => {
        if (settled) return;
        settled = true;
        sendJson(res, status, obj, KARYA_CORS_HEADERS);
      };

      const upReq = http.request({
        hostname: target.host,
        port: target.port,
        path: '/upload',
        method: 'POST',
        timeout: 60000,
        headers: {
          'Content-Type': 'multipart/form-data; boundary=' + boundary,
          'Content-Length': bodyBuf.length,
          'Connection': 'close'
        }
      }, (upRes) => {
        const respChunks = [];
        upRes.on('data', (d) => respChunks.push(d));
        upRes.on('end', () => {
          const text = Buffer.concat(respChunks).toString('utf8').slice(0, 400);
          // ESP8266WebServer /upload frequently returns 200 or 302/303 redirect on success.
          if (upRes.statusCode >= 200 && upRes.statusCode < 400) {
            doneJson(200, { ok: true, status: upRes.statusCode, bytes: fileBuf.length, filename, response: text });
          } else {
            doneJson(502, { error: 'Machine HTTP ' + upRes.statusCode + (text ? ': ' + text : '') });
          }
        });
      });
      upReq.on('timeout', () => {
        upReq.destroy(new Error('Connection timed out (60s)'));
      });
      upReq.on('error', (err) => {
        doneJson(502, { error: 'Cannot reach ' + target.host + ':' + target.port + ' — ' + err.message });
      });
      upReq.end(bodyBuf);
    });
    return;
  }

  if (pathname === '/api/karyacnc/startjob' && req.method === 'GET') {
    let parsed;
    try { parsed = new URL(req.url, 'http://x'); } catch (e) { sendJson(res, 400, { error: 'Bad URL' }, KARYA_CORS_HEADERS); return; }
    const target = parseKaryaMachineTarget(parsed.searchParams.get('ip'));
    if (!target) {
      sendJson(res, 400, { error: 'Invalid or non-LAN machine IP' }, KARYA_CORS_HEADERS);
      return;
    }
    const jobname = String(parsed.searchParams.get('jobname') || '').replace(/[^\w./-]/g, '');
    if (!jobname) {
      sendJson(res, 400, { error: 'Missing jobname' }, KARYA_CORS_HEADERS);
      return;
    }
    let settled = false;
    const doneJson = (status, obj) => {
      if (settled) return;
      settled = true;
      sendJson(res, status, obj, KARYA_CORS_HEADERS);
    };
    const getReq = http.request({
      hostname: target.host,
      port: target.port,
      path: '/startjob?jobname=' + encodeURIComponent(jobname),
      method: 'GET',
      timeout: 10000,
      headers: { 'Connection': 'close' }
    }, (getRes) => {
      const respChunks = [];
      getRes.on('data', (d) => respChunks.push(d));
      getRes.on('end', () => {
        const text = Buffer.concat(respChunks).toString('utf8').slice(0, 400);
        if (getRes.statusCode >= 200 && getRes.statusCode < 400) {
          doneJson(200, { ok: true, status: getRes.statusCode, response: text });
        } else {
          doneJson(502, { error: 'Machine HTTP ' + getRes.statusCode + (text ? ': ' + text : '') });
        }
      });
    });
    getReq.on('timeout', () => getReq.destroy(new Error('Connection timed out')));
    getReq.on('error', (err) => {
      doneJson(502, { error: 'Cannot reach ' + target.host + ':' + target.port + ' — ' + err.message });
    });
    getReq.end();
    return;
  }

  sendJson(res, 405, { error: 'Method not allowed' }, KARYA_CORS_HEADERS);
}

// ---- Server Sketch File Explorer API (/api/sketch-files/*) ----------------
function resolveSketchPath(relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('\0')) return null;
  const resolved = path.resolve(SKETCH_ROOT, clean);
  if (resolved !== SKETCH_ROOT && !resolved.startsWith(SKETCH_ROOT + path.sep)) return null;
  return { resolved, rel: path.relative(SKETCH_ROOT, resolved).replace(/\\/g, '/') };
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function maybeGunzip(buf) {
  if (buf && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return zlib.gunzipSync(buf);
  }
  return buf;
}

function readJsonBody(req, maxBytes = 24 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('Body too large'));
        try { req.destroy(); } catch (e) {}
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function buildSketchTree(dir, relBase) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return [];
  }
  const dirs = [];
  const files = [];
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    const rel = relBase ? relBase + '/' + ent.name : ent.name;
    if (ent.isDirectory()) {
      dirs.push({ name: ent.name, path: rel, type: 'dir', children: buildSketchTree(full, rel) });
    } else if (ent.isFile() && /\.(sketch|json)$/i.test(ent.name)) {
      try {
        const buf = fs.readFileSync(full);
        const st = fs.statSync(full);
        files.push({
          name: ent.name,
          path: rel,
          type: 'file',
          size: st.size,
          mtime: st.mtimeMs,
          checksum: sha256Hex(buf)
        });
      } catch (e) { /* skip unreadable */ }
    }
  }
  const cmp = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  dirs.sort(cmp);
  files.sort(cmp);
  return dirs.concat(files);
}

async function handleSketchFilesApi(req, res, pathname) {
  try {
    fs.mkdirSync(SKETCH_ROOT, { recursive: true });
  } catch (e) {
    sendJson(res, 500, { ok: false, error: 'Cannot create sketch directory' });
    return;
  }

  if (pathname === '/api/sketch-files' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, tree: buildSketchTree(SKETCH_ROOT, '') });
    return;
  }

  if (pathname === '/api/sketch-files/read' && req.method === 'GET') {
    const parsed = new URL(req.url, 'http://x');
    const info = resolveSketchPath(parsed.searchParams.get('path'));
    if (!info) {
      sendJson(res, 400, { ok: false, error: 'Invalid path' });
      return;
    }
    try {
      const rawBuf = fs.readFileSync(info.resolved);
      const plainBuf = maybeGunzip(rawBuf);
      sendJson(res, 200, {
        ok: true,
        path: info.rel,
        content: plainBuf.toString('utf8'),
        checksum: sha256Hex(rawBuf)
      });
    } catch (e) {
      sendJson(res, 404, { ok: false, error: 'File not found' });
    }
    return;
  }

  if (pathname === '/api/sketch-files/save' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const info = resolveSketchPath(body.path);
    if (!info || !/\.(sketch|json)$/i.test(info.rel)) {
      sendJson(res, 400, { ok: false, error: 'Invalid file path' });
      return;
    }
    if (typeof body.content !== 'string') {
      sendJson(res, 400, { ok: false, error: 'Missing content' });
      return;
    }
    if (!body.force && body.expectedChecksum && fs.existsSync(info.resolved)) {
      try {
        const curSum = sha256Hex(fs.readFileSync(info.resolved));
        if (curSum !== body.expectedChecksum) {
          sendJson(res, 409, {
            ok: false,
            conflict: true,
            currentChecksum: curSum,
            error: 'File has been modified on the server'
          });
          return;
        }
      } catch (e) { /* ignore */ }
    }
    try {
      fs.mkdirSync(path.dirname(info.resolved), { recursive: true });
      const buf = zlib.gzipSync(Buffer.from(body.content, 'utf8'), { level: 6 });
      fs.writeFileSync(info.resolved, buf);
      sendJson(res, 200, { ok: true, path: info.rel, checksum: sha256Hex(buf) });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'Failed to save file' });
    }
    return;
  }

  if (pathname === '/api/sketch-files/mkdir' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const info = resolveSketchPath(body.path);
    if (!info) {
      sendJson(res, 400, { ok: false, error: 'Invalid folder path' });
      return;
    }
    try {
      fs.mkdirSync(info.resolved, { recursive: true });
      sendJson(res, 200, { ok: true, path: info.rel });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'Failed to create folder' });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' });
}

// The whole request pipeline lives here so the local listener and the Vercel
// serverless wrapper (api/index.js) share exactly the same behaviour.
function handler(req, res) {
  // KaryaCNC LAN HTTP upload helper + AI bridge endpoints first
  const url = (req.url || '').split('?')[0];
  if (url === '/api/karyacnc/upload' || url === '/api/karyacnc/startjob' || url === '/api/karyacnc/health') {
    handleKaryaCncProxy(req, res, url);
    return;
  }
  if (url === '/api/sketch-files' || url.startsWith('/api/sketch-files/')) {
    handleSketchFilesApi(req, res, url);
    return;
  }
  if (url === '/health' || url.startsWith('/api/')) {
    bridgeHandler(req, res);
    return;
  }

  // ---- static with automatic dist/ mirror + Brotli/Gzip + ETag ------------
  let parsedUrl;
  let rel;
  try {
    parsedUrl = new URL(req.url, 'http://x');
    rel = decodeURIComponent(parsedUrl.pathname);
  } catch (err) {
    res.writeHead(400).end('bad request');
    return;
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const rawMode = ENV_RAW || parsedUrl.searchParams.get('raw') === '1';

  // Serve whitelisted modular Firebase browser SDK bundles from local
  // node_modules so Google Login & Firestore work without external CDNs while
  // keeping the rest of /node_modules/ inaccessible.
  const VENDOR_FIREBASE_FILES = new Set([
    'firebase-app.js',
    'firebase-auth.js',
    'firebase-firestore.js'
  ]);
  if (rel.startsWith('/vendor/firebase/')) {
    const fname = rel.slice('/vendor/firebase/'.length);
    if (!VENDOR_FIREBASE_FILES.has(fname)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    const fbFile = path.join(ROOT, 'node_modules', 'firebase', fname);
    fs.stat(fbFile, (stErr, stat) => {
      if (stErr || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('firebase sdk unavailable');
        return;
      }
      const enc = pickEncoding(req, '.js', stat.size);
      const etag = makeEtag(stat, enc);
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Vary': 'Accept-Encoding',
          'ETag': etag
        });
        res.end();
        return;
      }
      const cacheKey = fbFile + '|' + stat.mtimeMs + '|' + stat.size + '|' + enc;
      const cached = enc ? cacheGet(cacheKey) : null;
      if (cached) {
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Vary': 'Accept-Encoding',
          'ETag': etag,
          'Content-Encoding': enc,
          'Content-Length': cached.length
        });
        res.end(req.method === 'HEAD' ? undefined : cached);
        return;
      }
      fs.readFile(fbFile, 'utf8', (err, text) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('firebase sdk unavailable');
          return;
        }
        const patched = Buffer.from(
          text.replace(
            /from\s*["']https:\/\/www\.gstatic\.com\/firebasejs\/[^"']+\/firebase-app\.js["']/g,
            'from"./firebase-app.js"'
          ),
          'utf8'
        );
        sendStaticBuffer(req, res, { cacheKey, buf: patched, ext: '.js', etag, enc });
      });
    });
    return;
  }

  // Secrets and server code never leave the machine: the static side must
  // not serve the API key or the bridge source.
  if (rel === '/server/.env' || rel === '/.env' || rel.startsWith('/.env.') ||
      rel.startsWith('/server/') ||
      rel.startsWith('/.git/') || rel === '/.git' ||
      rel.startsWith('/node_modules/') ||
      rel.startsWith('/dist/') || rel === '/dist') {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('forbidden');
    return;
  }

  const normRel = path.posix.normalize(rel);
  const srcFile = path.resolve(ROOT, '.' + normRel);
  if (srcFile !== ROOT && !srcFile.startsWith(ROOT + path.sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  const extraHeaders = rel.startsWith('/marketplace/')
    ? { 'Access-Control-Allow-Origin': '*' }
    : (rel === '/sw.js'
      ? { 'Cache-Control': 'no-cache, no-store, must-revalidate', 'Service-Worker-Allowed': '/' }
      : null);

  function serveResolved(activeFile, activeStat) {
    const ext = path.extname(activeFile).toLowerCase();
    const enc = pickEncoding(req, ext, activeStat.size);
    const etag = makeEtag(activeStat, enc);
    const headers = {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'ETag': etag,
      ...(extraHeaders || {})
    };
    if (COMPRESSIBLE_EXTS.has(ext)) headers['Vary'] = 'Accept-Encoding';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const cacheKey = activeFile + '|' + activeStat.mtimeMs + '|' + activeStat.size + '|' + enc;
    if (enc) {
      const cached = cacheGet(cacheKey);
      if (cached) {
        headers['Content-Encoding'] = enc;
        headers['Content-Length'] = cached.length;
        res.writeHead(200, headers);
        res.end(req.method === 'HEAD' ? undefined : cached);
        return;
      }
    }
    fs.readFile(activeFile, (err, buf) => {
      if (err) {
        res.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store'
        }).end('not found: ' + rel);
        return;
      }
      sendStaticBuffer(req, res, { cacheKey, buf, ext, etag, enc, extraHeaders });
    });
  }

  fs.stat(srcFile, (srcErr, srcStat) => {
    if (srcErr || !srcStat.isFile()) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store'
      }).end('not found: ' + rel);
      return;
    }
    if (rawMode) {
      serveResolved(srcFile, srcStat);
      return;
    }
    const distFile = path.resolve(DIST_ROOT, '.' + normRel);
    if (!distFile.startsWith(DIST_ROOT + path.sep)) {
      serveResolved(srcFile, srcStat);
      return;
    }
    fs.stat(distFile, (distErr, distStat) => {
      if (!distErr && distStat.isFile() && distStat.mtimeMs >= srcStat.mtimeMs - 50) {
        serveResolved(distFile, distStat);
      } else {
        serveResolved(srcFile, srcStat);
      }
    });
  });
}

if (require.main === module) {
  const server = http.createServer(handler);
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error('');
      console.error('Port ' + PORT + ' sudah dipakai — kemungkinan server lama masih jalan.');
      console.error('  ss -ltnp | grep ' + PORT + '      # lihat PID pemegang port');
      console.error('  kill <PID>');
      process.exit(1);
    }
    throw err;
  });

  server.listen(PORT, '0.0.0.0', () => {
    const nets = require('os').networkInterfaces();
    const addrs = [];
    for (const name of Object.keys(nets)) {
      for (const n of nets[name] || []) {
        if (n.family === 'IPv4' && !n.internal) addrs.push(n.address);
      }
    }
    console.log('minikarya server (statis + AI bridge + KaryaCNC proxy) on:');
    console.log('  http://localhost:' + PORT + '/');
    for (const a of addrs) console.log('  http://' + a + ':' + PORT + '/');
    console.log('  AI bridge: endpoint /api/chat di port yang sama — "AI bridge URL" di Settings boleh kosong');
    console.log('  KaryaCNC proxy: POST /api/karyacnc/upload & GET /api/karyacnc/startjob');
  });
}

// Vercel (and any other serverless host) imports this handler instead of
// listening on a port; see api/index.js + vercel.json.
module.exports = { handler };

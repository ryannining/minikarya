'use strict';
// Build minified production mirrors into dist/ using esbuild (JS & CSS)
// and a conservative whitespace-preserving HTML minifier for index.html.
//
// Source files stay readable and directly runnable over file://.
// server/serve.js automatically serves fresh dist/ mirrors with Brotli/Gzip
// and ETag revalidation whenever dist/<file> is up-to-date.
//
// Note: help.js and docs/ are intentionally excluded per scope.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function listJsFiles(relDir) {
  const abs = path.join(ROOT, relDir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => path.posix.join(relDir, f));
}

function collectJsTargets() {
  const files = [
    'loader.js',
    'ui-i18n.js',
    'core.js',
    'app.js',
    'ui/modals.js',
    'fonts/fonts.js',
    'fonts/hershey.js',
    'fonts/hershey-data.js',
    'extensions/manager.js',
    'cloud/sync.js',
    ...listJsFiles('app'),
    ...listJsFiles('tools'),
    ...listJsFiles('ai')
  ];
  const seen = new Set();
  return files.filter((rel) => {
    if (seen.has(rel)) return false;
    seen.add(rel);
    return fs.existsSync(path.join(ROOT, rel));
  });
}

// Conservative HTML minifier: preserves <pre>, <textarea>, <script>, <style>
// verbatim and only collapses inter-tag newlines/indentation and HTML comments,
// never stripping intentional inline spaces between sibling text/inline tags.
function minifyHtml(src) {
  const preserved = [];
  const placeholder = (i) => `\x00MS_KEEP_${i}\x00`;

  let out = src.replace(/<(pre|textarea|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => {
    const idx = preserved.push(m) - 1;
    return placeholder(idx);
  });

  // Remove standard HTML comments (keep conditional comments if any).
  out = out.replace(/<!--(?!\[if)[\s\S]*?-->/g, '');

  // Collapse indentation/newlines directly between tags (keep same-line spaces).
  out = out.replace(/>\s*\r?\n[ \t]*</g, '><');
  // Collapse leading indentation at line starts.
  out = out.replace(/\r?\n[ \t]+/g, ' ');
  // Collapse runs of spaces/tabs outside preserved blocks.
  out = out.replace(/[ \t]{2,}/g, ' ');
  // Clean whitespace inside SVG tags aggressively (safe inside SVG geometry).
  out = out.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, (svg) =>
    svg.replace(/>\s+</g, '><').replace(/\s{2,}/g, ' ')
  );
  // Trim space right before closing '>' or '/>'.
  out = out.replace(/ +>/g, '>');
  out = out.trim();

  out = out.replace(/\x00MS_KEEP_(\d+)\x00/g, (_, idx) => preserved[Number(idx)]);
  return out + '\n';
}

function writeDist(rel, content) {
  const dst = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, content, 'utf8');
  return Buffer.byteLength(content, 'utf8');
}

function brotliSize(strOrBuf) {
  const buf = Buffer.isBuffer(strOrBuf) ? strOrBuf : Buffer.from(strOrBuf, 'utf8');
  return zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
  }).length;
}

function kb(bytes) {
  return (bytes / 1024).toFixed(1) + ' KB';
}

function main() {
  const t0 = Date.now();
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  const stats = new Map();

  // 1. index.html
  {
    const raw = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const min = minifyHtml(raw);
    const minBytes = writeDist('index.html', min);
    stats.set('index.html', {
      raw: Buffer.byteLength(raw, 'utf8'),
      min: minBytes,
      br: brotliSize(min)
    });
  }

  // 2. styles.css
  {
    const raw = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
    const res = esbuild.transformSync(raw, {
      loader: 'css',
      minify: true,
      target: ['chrome100', 'firefox100', 'safari15']
    });
    const minBytes = writeDist('styles.css', res.code);
    stats.set('styles.css', {
      raw: Buffer.byteLength(raw, 'utf8'),
      min: minBytes,
      br: brotliSize(res.code)
    });
  }

  // 3. All app JS targets (classic scripts — top-level globals stay intact)
  const jsFiles = collectJsTargets();
  for (const rel of jsFiles) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const res = esbuild.transformSync(raw, {
      loader: 'js',
      minify: true,
      target: 'es2020',
      charset: 'utf8',
      legalComments: 'none'
    });
    const minBytes = writeDist(rel, res.code);
    stats.set(rel, {
      raw: Buffer.byteLength(raw, 'utf8'),
      min: minBytes,
      br: brotliSize(res.code)
    });
  }

  // 4. PWA manifest, Service Worker (with build-stamped CACHE_VERSION), and icon assets
  const hashBuilder = crypto.createHash('sha1');
  for (const key of ['index.html', 'styles.css', 'app.js', 'app/karyacnc-cam.js', 'app/pwa-ui.js']) {
    const abs = path.join(DIST, key);
    if (fs.existsSync(abs)) hashBuilder.update(fs.readFileSync(abs));
  }
  const swStamp = 'minisketch-' + hashBuilder.digest('hex').slice(0, 10);
  if (fs.existsSync(path.join(ROOT, 'sw.js'))) {
    const swRaw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8')
      .replace(/const CACHE_VERSION = ['"][^'"]+['"];/, "const CACHE_VERSION = '" + swStamp + "';");
    const swRes = esbuild.transformSync(swRaw, {
      loader: 'js',
      minify: true,
      target: 'es2020',
      charset: 'utf8',
      legalComments: 'none'
    });
    const minBytes = writeDist('sw.js', swRes.code);
    stats.set('sw.js', {
      raw: Buffer.byteLength(swRaw, 'utf8'),
      min: minBytes,
      br: brotliSize(swRes.code)
    });
  }
  const staticPwaAssets = [
    'manifest.webmanifest',
    'icon.svg',
    'pwa-192x192.png',
    'pwa-512x512.png',
    'pwa-maskable-512x512.png',
    'apple-touch-icon.png',
    'favicon.ico'
  ];
  for (const rel of staticPwaAssets) {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(DIST, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  // Summary for critical initial boot assets
  const bootFiles = [
    'index.html',
    'styles.css',
    'loader.js',
    'fonts/fonts.js',
    'tools/registry.js',
    'ui-i18n.js',
    'core.js',
    'app.js'
  ];

  let bootRaw = 0, bootMin = 0, bootBr = 0;
  let totalRaw = 0, totalMin = 0, totalBr = 0;
  for (const s of stats.values()) {
    totalRaw += s.raw;
    totalMin += s.min;
    totalBr += s.br;
  }

  console.log('\nMiniSketch dist/ build complete in ' + (Date.now() - t0) + ' ms (' + stats.size + ' files)');
  console.log('Critical initial boot payload:');
  for (const rel of bootFiles) {
    const s = stats.get(rel);
    if (!s) continue;
    bootRaw += s.raw;
    bootMin += s.min;
    bootBr += s.br;
    const pct = ((1 - s.min / s.raw) * 100).toFixed(1);
    console.log(
      '  ' + rel.padEnd(20) +
      kb(s.raw).padStart(10) + ' -> ' +
      kb(s.min).padStart(9) + ' (-' + pct + '%) | br: ' +
      kb(s.br).padStart(8)
    );
  }
  console.log('  ' + '-'.repeat(66));
  console.log(
    '  ' + 'BOOT TOTAL'.padEnd(20) +
    kb(bootRaw).padStart(10) + ' -> ' +
    kb(bootMin).padStart(9) + ' (-' + ((1 - bootMin / bootRaw) * 100).toFixed(1) + '%) | br: ' +
    kb(bootBr).padStart(8)
  );
  console.log(
    '  ' + 'ALL DIST TOTAL'.padEnd(20) +
    kb(totalRaw).padStart(10) + ' -> ' +
    kb(totalMin).padStart(9) + ' (-' + ((1 - totalMin / totalRaw) * 100).toFixed(1) + '%) | br: ' +
    kb(totalBr).padStart(8)
  );
}

main();

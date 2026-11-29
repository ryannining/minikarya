'use strict';
// Cross-OS & PWA readiness verification probe for MiniSketch + KaryaCNC CAM.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execSync } = require('child_process');
const { Readable } = require('stream');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  PASS:', name);
  } catch (err) {
    failed++;
    console.error('  FAIL:', name, '->', err.message);
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  PASS:', name);
  } catch (err) {
    failed++;
    console.error('  FAIL:', name, '->', err.message);
  }
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(buf.subarray(0, 8).equals(sig), filePath + ' missing PNG signature');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

function invokeHandler(handler, method, url) {
  return new Promise((resolve) => {
    const req = new Readable({ read() {} });
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost:8090' };
    req.push(null);

    const chunks = [];
    let status = 200;
    let headers = {};
    const res = {
      writeHead(code, hdrs) {
        status = code;
        headers = Object.assign({}, headers, hdrs || {});
      },
      setHeader(k, v) { headers[k] = v; },
      end(body) {
        if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
        resolve({ status, headers, body: Buffer.concat(chunks) });
      }
    };
    handler(req, res);
  });
}

(async () => {
  console.log('=== Cross-OS & PWA Verification Probe ===');

  test('manifest.webmanifest satisfies W3C & PWA installability spec', () => {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
    assert.strictEqual(m.id, '/');
    assert.strictEqual(m.start_url, '/');
    assert.strictEqual(m.scope, '/');
    assert.strictEqual(m.display, 'standalone');
    assert.ok(m.name && m.name.length > 0);
    assert.ok(m.short_name && m.short_name.length <= 12, 'short_name must be <= 12 chars');
    assert.ok(/^#[0-9a-f]{6}$/i.test(m.theme_color));
    assert.ok(/^#[0-9a-f]{6}$/i.test(m.background_color));
    const any192 = m.icons.find(i => i.sizes === '192x192' && i.purpose === 'any' && i.type === 'image/png');
    const any512 = m.icons.find(i => i.sizes === '512x512' && i.purpose === 'any' && i.type === 'image/png');
    const mask512 = m.icons.find(i => i.sizes === '512x512' && i.purpose === 'maskable' && i.type === 'image/png');
    assert.ok(any192, 'missing 192x192 any PNG icon');
    assert.ok(any512, 'missing 512x512 any PNG icon');
    assert.ok(mask512, 'missing 512x512 maskable PNG icon');
    assert.ok(!m.icons.some(i => String(i.purpose).includes('any') && String(i.purpose).includes('maskable')), 'purpose any and maskable must be separate');
  });

  test('PNG icons exist with exact pixel dimensions and valid headers', () => {
    assert.deepStrictEqual(readPngDimensions(path.join(ROOT, 'pwa-192x192.png')), { width: 192, height: 192 });
    assert.deepStrictEqual(readPngDimensions(path.join(ROOT, 'pwa-512x512.png')), { width: 512, height: 512 });
    assert.deepStrictEqual(readPngDimensions(path.join(ROOT, 'pwa-maskable-512x512.png')), { width: 512, height: 512 });
    assert.deepStrictEqual(readPngDimensions(path.join(ROOT, 'apple-touch-icon.png')), { width: 180, height: 180 });
    assert.ok(fs.existsSync(path.join(ROOT, 'icon.svg')));
  });

  test('index.html declares PWA/iOS meta tags and in-app install + offline UI', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('viewport-fit=cover'));
    assert.ok(html.includes('rel="manifest" href="manifest.webmanifest"'));
    assert.ok(html.includes('rel="apple-touch-icon" href="apple-touch-icon.png"'));
    assert.ok(html.includes('name="apple-mobile-web-app-capable" content="yes"'));
    assert.ok(html.includes('name="theme-color"'));
    assert.ok(html.includes('id="btn-pwa-install"'));
    assert.ok(html.includes('id="offline-indicator"'));
    assert.ok(html.includes('src="app/pwa-ui.js"'));
  });

  test('sw.js precaches all loader.js lazy bundles and bypasses /api/*', () => {
    const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const win = {};
    new Function('window', fs.readFileSync(path.join(ROOT, 'loader.js'), 'utf8'))(win);
    const bundles = win.MiniSketchLoader.BUNDLES;
    for (const [bName, files] of Object.entries(bundles)) {
      for (const f of files) {
        assert.ok(swSrc.includes("'/" + f + "'"), 'sw.js missing bundle asset ' + f + ' (from ' + bName + ')');
      }
    }
    assert.ok(swSrc.includes("pathname.startsWith('/api/')"));
    assert.ok(swSrc.includes("pathname === '/health'"));
  });

  test('Cross-OS launchers exist, pass bash syntax check, and are executable', () => {
    const winBat = fs.readFileSync(path.join(ROOT, 'start-windows.bat'), 'utf8');
    assert.ok(winBat.includes('server/serve.js'));
    for (const sh of ['start-mac.command', 'start-linux.sh']) {
      const p = path.join(ROOT, sh);
      const st = fs.statSync(p);
      assert.ok((st.mode & 0o111) !== 0, sh + ' must be executable');
      execSync('bash -n ' + JSON.stringify(p));
    }
  });

  test('KaryaCNCLib preserves upload.proxyUrl for mobile/LAN proxy relay', () => {
    const lib = require(path.join(ROOT, 'tools/karyacnc-lib.js'));
    const norm = lib.normalizeParams({ upload: { machineIp: '192.168.1.50', proxyUrl: 'http://192.168.1.20:8090' } });
    assert.strictEqual(norm.upload.proxyUrl, 'http://192.168.1.20:8090');
    assert.strictEqual(norm.upload.machineIp, '192.168.1.50');
  });

  test('dist/ build mirrors PWA assets and stamps sw.js cache version', () => {
    const dist = path.join(ROOT, 'dist');
    for (const rel of ['manifest.webmanifest', 'sw.js', 'icon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png', 'apple-touch-icon.png', 'app/pwa-ui.js']) {
      assert.ok(fs.existsSync(path.join(dist, rel)), 'missing dist/' + rel);
    }
    const distSw = fs.readFileSync(path.join(dist, 'sw.js'), 'utf8');
    assert.ok(!distSw.includes('"minisketch-v1"') && !distSw.includes("'minisketch-v1'"), 'dist/sw.js should stamp a unique build hash');
  });

  const { handler } = require(path.join(ROOT, 'server/serve.js'));

  await testAsync('server/serve.js serves manifest, sw.js headers, PNG icons, and health CORS PNA', async () => {
    const mRes = await invokeHandler(handler, 'GET', '/manifest.webmanifest');
    assert.strictEqual(mRes.status, 200);
    assert.ok(String(mRes.headers['Content-Type']).includes('application/manifest+json'));

    const swRes = await invokeHandler(handler, 'GET', '/sw.js');
    assert.strictEqual(swRes.status, 200);
    assert.strictEqual(swRes.headers['Service-Worker-Allowed'], '/');
    assert.ok(String(swRes.headers['Cache-Control']).includes('no-store'));

    const pngRes = await invokeHandler(handler, 'GET', '/pwa-192x192.png');
    assert.strictEqual(pngRes.status, 200);
    assert.strictEqual(pngRes.headers['Content-Type'], 'image/png');

    const hRes = await invokeHandler(handler, 'GET', '/api/karyacnc/health');
    assert.strictEqual(hRes.status, 200);
    assert.strictEqual(hRes.headers['Access-Control-Allow-Private-Network'], 'true');
    const hj = JSON.parse(hRes.body.toString('utf8'));
    assert.strictEqual(hj.ok, true);
    assert.ok(Array.isArray(hj.lanIps));
  });

  console.log('\nTotal: ' + passed + ' passed, ' + failed + ' failed');
  if (failed > 0) process.exit(1);
})();

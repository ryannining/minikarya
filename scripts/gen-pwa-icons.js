'use strict';
// Zero-dependency PNG icon generator for MiniSketch PWA & iOS Safari compliance.
// Generates anti-aliased RGBA PNG icons:
//   - pwa-192x192.png (purpose: any)
//   - pwa-512x512.png (purpose: any)
//   - pwa-maskable-512x512.png (purpose: maskable, strict 14% safe-zone padding)
//   - apple-touch-icon.png (180x180 opaque PNG for iOS Safari)

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter None
    rgba.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / len2)) : 0;
  return Math.hypot(px - (x1 + vx * t), py - (y1 + vy * t));
}

function roundedRectSdf(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const sa = Math.max(0, Math.min(1, a));
  const da = buf[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 1e-6) return;
  buf[idx] = Math.round((r * sa + buf[idx] * da * (1 - sa)) / outA);
  buf[idx + 1] = Math.round((g * sa + buf[idx + 1] * da * (1 - sa)) / outA);
  buf[idx + 2] = Math.round((b * sa + buf[idx + 2] * da * (1 - sa)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function renderIcon(size, opts) {
  const maskable = !!(opts && opts.maskable);
  const opaque = !!(opts && opts.opaque);
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 512;
  const aa = 1.25 / scale;

  // For maskable, keep all logo artwork strictly inside central ~70% safe zone.
  const artScale = maskable ? 0.72 : 1.0;
  const mapCoord = (v) => (v - 256) * artScale + 256;

  const p0 = [mapCoord(132), mapCoord(368)];
  const p1 = [mapCoord(132), mapCoord(148)];
  const p2 = [mapCoord(256), mapCoord(266)];
  const p3 = [mapCoord(380), mapCoord(148)];
  const p4 = [mapCoord(380), mapCoord(368)];
  const segs = [
    [p0, p1],
    [p1, p2],
    [p2, p3],
    [p3, p4]
  ];
  const strokeHalf = 19 * artScale;
  const frameHalf = 192 * artScale;
  const frameRadius = 68 * artScale;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const sx = (x + 0.5) / scale;
      const sy = (y + 0.5) / scale;

      // Background rounded rect (or full-bleed square for maskable/iOS opaque)
      let bgCov = 1;
      if (!maskable && !opaque) {
        const bgDist = roundedRectSdf(sx, sy, 256, 256, 256, 256, 108);
        bgCov = 1 - smoothstep(-aa, aa, bgDist);
      }
      if (bgCov <= 0.002) continue;

      const gradT = (sx + sy) / 1024;
      let r = 19 - 8 * gradT;
      let g = 25 - 10 * gradT;
      let b = 34 - 14 * gradT;

      rgba[idx] = Math.round(r);
      rgba[idx + 1] = Math.round(g);
      rgba[idx + 2] = Math.round(b);
      rgba[idx + 3] = Math.round(bgCov * 255);

      // Subtle CAD blueprint grid inside icon
      const gStep = 128 * artScale;
      const gx = Math.abs(((sx - 256) % gStep + gStep * 1.5) % gStep - gStep * 0.5);
      const gy = Math.abs(((sy - 256) % gStep + gStep * 1.5) % gStep - gStep * 0.5);
      const gridDist = Math.min(gx, gy);
      if (gridDist < 1.5 && sx > 36 && sx < 476 && sy > 36 && sy < 476) {
        blendPixel(rgba, idx, 42, 62, 88, bgCov * 0.45 * (1 - smoothstep(0.3, 1.5, gridDist)));
      }

      // Dashed CAD frame
      const frameDist = Math.abs(roundedRectSdf(sx, sy, 256, 256, frameHalf, frameHalf, frameRadius));
      if (frameDist < 3.2) {
        const angle = Math.atan2(sy - 256, sx - 256);
        const dashOn = Math.sin(angle * 16) > -0.25;
        if (dashOn) {
          const fc = 1 - smoothstep(1.2, 3.2, frameDist);
          blendPixel(rgba, idx, 56, 84, 126, bgCov * 0.72 * fc);
        }
      }

      // Geometric 'M' toolpath stroke
      let minSeg = 1e9;
      for (let s = 0; s < segs.length; s++) {
        const d = distToSegment(sx, sy, segs[s][0][0], segs[s][0][1], segs[s][1][0], segs[s][1][1]);
        if (d < minSeg) minSeg = d;
      }
      if (minSeg < strokeHalf + aa) {
        const cov = 1 - smoothstep(strokeHalf - aa, strokeHalf + aa, minSeg);
        const aT = Math.max(0, Math.min(1, ((sx - 100) + (sy - 100)) / 560));
        const ar = 93 + (37 - 93) * aT;
        const ag = 162 + (99 - 162) * aT;
        const ab = 255 + (235 - 255) * aT;
        blendPixel(rgba, idx, ar, ag, ab, bgCov * cov);
      }

      // CAD Control Nodes on M vertices
      const nodes = [
        [p0[0], p0[1], 20 * artScale, false],
        [p1[0], p1[1], 20 * artScale, false],
        [p2[0], p2[1], 22 * artScale, true],
        [p3[0], p3[1], 20 * artScale, false],
        [p4[0], p4[1], 20 * artScale, false]
      ];
      for (let n = 0; n < nodes.length; n++) {
        const nx = nodes[n][0];
        const ny = nodes[n][1];
        const nr = nodes[n][2];
        const isCenter = nodes[n][3];
        const d = Math.hypot(sx - nx, sy - ny);
        if (d < nr + 5 * artScale + aa) {
          const outer = 1 - smoothstep(nr + 4 * artScale - aa, nr + 4 * artScale + aa, d);
          const inner = 1 - smoothstep(nr - 4 * artScale - aa, nr - 4 * artScale + aa, d);
          if (isCenter) {
            blendPixel(rgba, idx, 15, 19, 25, bgCov * outer);
            blendPixel(rgba, idx, 74, 222, 128, bgCov * inner);
          } else {
            blendPixel(rgba, idx, 138, 180, 255, bgCov * outer);
            blendPixel(rgba, idx, 15, 19, 25, bgCov * inner);
          }
        }
      }
    }
  }
  return encodePngRgba(size, size, rgba);
}

function generateIcons(outDir) {
  const dir = outDir || ROOT;
  fs.mkdirSync(dir, { recursive: true });
  const specs = [
    { name: 'pwa-192x192.png', size: 192, opts: { maskable: false, opaque: false } },
    { name: 'pwa-512x512.png', size: 512, opts: { maskable: false, opaque: false } },
    { name: 'pwa-maskable-512x512.png', size: 512, opts: { maskable: true, opaque: true } },
    { name: 'apple-touch-icon.png', size: 180, opts: { maskable: false, opaque: true } }
  ];
  for (const s of specs) {
    const outPath = path.join(dir, s.name);
    fs.writeFileSync(outPath, renderIcon(s.size, s.opts));
  }
  return specs.map(s => s.name);
}

if (require.main === module) {
  const list = generateIcons(ROOT);
  console.log('Generated PWA PNG icons:', list.join(', '));
}

module.exports = { generateIcons };

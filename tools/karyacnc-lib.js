// KaryaCNC CAM Library for MiniKarya (zero-DOM, browser + Node compatible)
// Converts MiniKarya JSON Job Frame (v1) + Parameter JSON into ready-to-run
// KaryaCNC G-code, compressed GX v1 binary, toolpath moves for overlay/simulation,
// and realistic motion-planned machining time estimates.
//
// Supported operations (Router CNC & Laser):
//   Black  #000000 : Cut (offset compensation inside/outside, multi-pass Z / laser repeat, tabs, dogbone)
//   Purple #800080 : Pocket (concentric inward Clipper clearing with hole avoidance)
//   Blue   #0000ff : Engrave (bidirectional scanline hatch + optional outline pass; step >50 auto-DPI)
//   Red    #ff0000 : Mark / Score (same path handling as Cut with independent power/feed/depth/repeat)
//   Green  #00ff00 : Guide / Material boundary (NEVER converted to G-code; gray fill flips child side)
//   Maroon #800000 : Manual Cutting Tab crossing segments (works in BOTH CNC & Laser)
//   Teal   #008080 : Start point marker (2-pt segment) or custom origin (>2-pt shape)
//   Yellow #ffff00 : Stroke = engrave clip boundary; Fill = flip offset inside/outside
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.KaryaCNCLib = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  const CLIPPER_SCALE = 1000;
  const EPS = 1e-6;

  // ---- Default Parameter Schema (JSON-serializable, no rotate90) -----------
  const DEFAULT_PARAMS = {
    machine: {
      mode: 'cnc',              // 'cnc' (Router) | 'laser'
      toolDiameter: 3.175,      // mm (endmill diameter or laser kerf)
      safeZ: 5,                 // mm
      finalZ: 0,                // mm (return Z at end)
      flipX: false,             // mirror horizontally within job bounding box
      startGcode: 'G90\nG21',
      endGcode: '',
      toolUpGcode: 'G0 F3000 Z=safez',
      toolDownGcode: 'G1 F700 Z=cncz'
    },
    cut: {
      feed: 12,                 // mm/s
      travel: 80,               // mm/s
      repeat: 3,                // number of passes
      zDown: 3.2,               // total cut depth in mm (positive value -> negative Z)
      firstPassFactor: 1.0,     // multiplier for first pass feed
      powerPct: 100,            // 0..100 % (maps to S0..S255)
      climb: false,             // climb vs conventional milling direction
      useFinish: false,         // rough + finish allowance pass (CNC)
      finishAllowance: 0.15,    // mm extra stock left before finish pass
      rampDown: false,          // sloped Z entry along first segment (CNC)
      useSlowSmall: true,       // slow down small contours
      slowSmallLen: 30,         // perimeter threshold (mm)
      slowSmallFactor: 0.5,     // speed multiplier for small contours
      pauseBeforeCut: false,    // pause/dwell before each contour
      dwellSec: 0               // dwell seconds after spindle/laser on
    },
    tabs: {
      enabled: true,            // works in BOTH CNC (Z lift) AND Laser (laser-off micro-tab)
      height: 1.2,              // mm from bottom (CNC only)
      length: 2.5,              // mm gap/bridge length (CNC & Laser)
      everyMm: 180,             // auto-tab spacing along perimeter (0 = manual maroon only)
      maxTabs: 6,               // max auto-tabs per contour
      offset: 0,                // shift along perimeter (mm)
      insideTabs: false         // also place auto-tabs on inside cutouts
    },
    dogbone: {
      mode: 'none',             // 'none' | 'line' | 'bezier'
      overcutExtra: 0.2,        // extra mm beyond radius*(sqrt(2)-1)
      maxAngleDeg: 110,         // corner interior angle threshold (deg)
      minSegLen: 8              // minimum adjacent segment length (mm)
    },
    pocket: {
      strategy: 'wave',         // 'wave' (geodesic wave + outer) | 'adaptive' (DFS + multi-pass slot)
      depth: 2.0,               // mm
      passDepth: 1.5,           // max Z stepdown per pass (mm)
      stepoverPct: 45,          // % of toolDiameter
      feed: 14,                 // mm/s
      powerPct: 80,             // %
      spiralIn: true,           // inside-out clearing order
      climb: false              // false = Conventional (Normal), true = Climb
    },
    vcarve: {
      vAngleDeg: 90,            // V-bit included angle (deg)
      maxDepth: 5.0,            // max cut depth (mm)
      passDepth: 2.5,           // max Z stepdown per pass (mm)
      feed: 20,                 // mm/s
      powerPct: 100,            // %
      cornerSharpen: true,      // ramp Z up to 0 into sharp corners
      cornerAngleDeg: 100,      // max interior angle (deg) treated as sharp corner
      stayDownMm: 0.5           // max gap (mm) to continue G1 without Z lift
    },
    drill: {
      autoConvert: true,        // convert small closed loops to center drill
      maxLength: 7,             // max perimeter (mm) for auto drill conversion
      depth: 3.2,               // mm
      feed: 8,                  // mm/s
      powerPct: 100,            // %
      peckStep: 1.5             // mm per peck (0 = single plunge)
    },
    engrave: {
      feed: 120,                // mm/s (scanline hatch)
      powerPct: 45,             // %
      outlinePass: true,        // also trace blue contour outline
      outlineFeed: 40,          // mm/s
      outlinePowerPct: 55,      // %
      lineSpacingMm: 0.25,      // <=50: mm stepover; >50: auto-detected as DPI (25.4 / value)
      bidirectional: true,      // zig-zag scanlines
      depth: 0.5,               // mm (CNC engrave Z depth)
      engraveFirst: true,       // run engrave before cut
      overshotMm: 0,            // laser raster/engrave overshot (mm)
      laserOffsetMm: 0          // bidirectional backlash compensation (mm)
    },
    bitmap: {
      maxResMm: 0.1,            // mm per pixel (X resolution)
      invert: false,            // invert brightness
      dither: 'floyd',          // 'floyd' | 'sierra2' | 'bw' | 'grayscale'
      gamma: 1,                 // gamma correction (0.1..5)
      brightness: 0,            // brightness offset (-255..255)
      sharpness: 0,             // unsharp mask strength (0..5)
      sharpRadius: 1,           // unsharp mask radius (px)
      overshotMm: 0             // laser raster overshot (mm)
    },
    mark: {
      enabled: true,            // machine red (#ff0000) mark / score paths
      feed: 25,                 // mm/s
      powerPct: 25,             // % (independent from black cut power)
      depth: 0.3,               // mm (CNC)
      repeat: 1                 // passes
    },
    sort: {
      safeInsideOut: true,      // cut holes/children before parent contour
      finishPerPart: true,      // finish one part (holes + outer contour) before moving to another part
      safeCut: true,            // safesort: exit each finished contour at the vertex nearest the next cut
      xWeight: 0,
      yWeight: 0,
      sizeWeight: 0,
      centerWeight: 0,
      ySlowRatio: 1
    },
    upload: {
      machineIp: '',
      proxyUrl: '',
      jobName: 'minikarya_job',
      compressGx: true
    },
    pricing: {
      matPerCm2: 42,            // harga material per cm^2 (Rp/cm^2)
      ratePerMin: 2000,         // harga jasa mesin/laser per menit (Rp/menit)
      matMarginMm: 0            // margin kelonggaran bahan per sisi (mm)
    }
  };

  // ---- Built-in Read-Only Material Presets (Router CNC & Laser) ------------
  // CSV: Name,Speed(mm/s),Repeat,MaterialPrice(/cm2),RatePrice(/min)[,ZDown(mm)]
  const MATERIAL_PRESETS = [
    ['Laser Akrilik 1.5mm', 10, 1, 30, 2000],
    ['Laser Akrilik 2mm', 8, 1, 32, 2000],
    ['Laser Akrilik 2mm Warna', 8, 1, 37, 2000],
    ['Laser Akrilik 3mm', 6, 1, 42, 2000],
    ['Laser Akrilik 3mm Warna', 6, 1, 47, 2000],
    ['Laser Akrilik 4mm', 4, 1, 52, 2000],
    ['Laser Akrilik 4mm Warna', 4, 1, 57, 2000],
    ['Laser Akrilik 5mm', 3, 1, 62, 2000],
    ['Laser Akrilik 5mm Warna', 3, 1, 67, 2000],
    ['Laser Akrilik 6mm', 2, 1, 72, 2000],
    ['Laser Akrilik 6mm Warna', 2, 1, 77, 2000],
    ['Laser Triplek 3mm', 8, 1, 5, 2000],
    ['Laser Triplek 5mm', 6, 1, 7, 2000],
    ['Laser Triplek 9mm', 6, 2, 11, 2000],
    ['Laser Triplek 15mm', 6, 3, 17, 2000],
    ['MDF Hijau 3mm', 6, 1, 7, 2000],
    ['CNC MDF-H 6mm', 30, 3, 9, 2000, 7],
    ['CNC MDF-H 9.5mm', 30, 4, 12, 2000, 10],
    ['CNC ACP 3mm', 20, 1, 22, 2000, 4.5],
    ['CNC ACP 4mm', 25, 2, 29, 2000, 6],
    ['CNC PVC 5mm', 40, 1, 25, 2000, 6],
    ['CNC PVC 9mm', 40, 2, 35, 2000, 10]
  ].map(([name, feed, repeat, matPerCm2, ratePerMin, zDown]) => {
    const isCnc = /^CNC\b/i.test(name);
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return {
      id,
      name,
      patch: isCnc
        ? {
            machine: { mode: 'cnc', toolDiameter: 3.175, safeZ: 5 },
            cut: { feed, travel: 90, repeat, zDown: zDown || 5, powerPct: 100 },
            drill: { depth: zDown || 5 },
            pricing: { matPerCm2, ratePerMin }
          }
        : {
            machine: { mode: 'laser', toolDiameter: 0.2, safeZ: 0 },
            cut: { feed, travel: 150, repeat, zDown: 0, powerPct: 100 },
            pricing: { matPerCm2, ratePerMin }
          }
    };
  });

  // ---- Utility Helpers -----------------------------------------------------
  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function deepMerge(base, patch) {
    const out = deepClone(base);
    if (!patch || typeof patch !== 'object') return out;
    for (const k of Object.keys(patch)) {
      const v = patch[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
        out[k] = deepMerge(out[k], v);
      } else if (v !== undefined) {
        out[k] = v;
      }
    }
    return out;
  }

  function num(v, fallback, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    let r = n;
    if (min !== undefined && r < min) r = min;
    if (max !== undefined && r > max) r = max;
    return r;
  }

  function r2(x) { return Number(x).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1'); }
  function r3(x) { return Number(x).toFixed(3).replace(/\.?0+$/, '') || '0'; }

  // Line step auto-detection: <= 50 is mm stepover; > 50 is DPI (25.4 / value)
  function resolveEngraveStepMm(rawVal) {
    const v = Number(rawVal);
    if (!Number.isFinite(v) || v <= 0) return 0.25;
    if (v > 50) return Math.max(0.01, 25.4 / v);
    return Math.max(0.02, v);
  }

  function normalizeParams(raw) {
    const p = deepMerge(DEFAULT_PARAMS, raw || {});
    p.machine.mode = p.machine.mode === 'laser' ? 'laser' : 'cnc';
    p.machine.toolDiameter = num(p.machine.toolDiameter, 3.175, 0, 50);
    p.machine.safeZ = num(p.machine.safeZ, 5, 0, 100);
    p.machine.finalZ = num(p.machine.finalZ, 0, -50, 100);
    p.machine.flipX = !!p.machine.flipX;
    delete p.machine.rotate90;

    p.cut.feed = num(p.cut.feed, 12, 0.5, 1000);
    p.cut.travel = num(p.cut.travel, 80, 1, 2000);
    p.cut.repeat = Math.max(1, Math.round(num(p.cut.repeat, 3, 1, 50)));
    p.cut.zDown = num(p.cut.zDown, 3.2, 0, 100);
    p.cut.firstPassFactor = num(p.cut.firstPassFactor, 1, 0.1, 3);
    p.cut.powerPct = num(p.cut.powerPct, 100, 0, 100);
    p.cut.climb = !!p.cut.climb;
    p.cut.useFinish = !!p.cut.useFinish;
    p.cut.finishAllowance = num(p.cut.finishAllowance, 0.15, 0, 5);
    p.cut.rampDown = !!p.cut.rampDown;
    p.cut.useSlowSmall = !!p.cut.useSlowSmall;
    p.cut.slowSmallLen = num(p.cut.slowSmallLen, 30, 0, 500);
    p.cut.slowSmallFactor = num(p.cut.slowSmallFactor, 0.5, 0.1, 1);
    p.cut.pauseBeforeCut = !!p.cut.pauseBeforeCut;
    p.cut.dwellSec = num(p.cut.dwellSec, 0, 0, 30);

    p.tabs.enabled = !!p.tabs.enabled;
    p.tabs.height = num(p.tabs.height, 1.2, 0, 50);
    p.tabs.length = num(p.tabs.length, 2.5, 0.1, 50);
    p.tabs.everyMm = num(p.tabs.everyMm, 180, 0, 5000);
    p.tabs.maxTabs = Math.max(0, Math.round(num(p.tabs.maxTabs, 6, 0, 40)));
    p.tabs.offset = num(p.tabs.offset, 0, -500, 500);
    p.tabs.insideTabs = !!p.tabs.insideTabs;

    if (p.dogbone.mode !== 'line' && p.dogbone.mode !== 'bezier') p.dogbone.mode = 'none';
    p.dogbone.overcutExtra = num(p.dogbone.overcutExtra, 0.2, 0, 10);
    p.dogbone.maxAngleDeg = num(p.dogbone.maxAngleDeg, 110, 10, 175);
    p.dogbone.minSegLen = num(p.dogbone.minSegLen, 8, 0.5, 500);

    p.pocket.strategy = (p.pocket.strategy === 'adaptive') ? 'adaptive' : 'wave';
    p.pocket.depth = num(p.pocket.depth, 2.0, 0, 100);
    p.pocket.passDepth = num(p.pocket.passDepth, 1.5, 0.1, 50);
    p.pocket.stepoverPct = num(p.pocket.stepoverPct, 45, 10, 95);
    p.pocket.feed = num(p.pocket.feed, 14, 0.5, 1000);
    p.pocket.powerPct = num(p.pocket.powerPct, 80, 0, 100);
    p.pocket.spiralIn = p.pocket.spiralIn !== false;
    p.pocket.climb = !!p.pocket.climb;

    const vcIn = (p.vcarve && typeof p.vcarve === 'object') ? p.vcarve : {};
    p.vcarve = {
      vAngleDeg: num(vcIn.vAngleDeg, 90, 10, 160),
      maxDepth: num(vcIn.maxDepth, 5.0, 0.1, 50),
      passDepth: num(vcIn.passDepth, 2.5, 0.1, 50),
      feed: num(vcIn.feed, 20, 0.5, 1000),
      powerPct: num(vcIn.powerPct, 100, 0, 100),
      cornerSharpen: vcIn.cornerSharpen !== false,
      cornerAngleDeg: num(vcIn.cornerAngleDeg, 100, 20, 145),
      stayDownMm: num(vcIn.stayDownMm, 0.5, 0, 20)
    };

    p.drill.autoConvert = !!p.drill.autoConvert;
    p.drill.maxLength = num(p.drill.maxLength, 7, 0, 200);
    p.drill.depth = num(p.drill.depth, 3.2, 0, 100);
    p.drill.feed = num(p.drill.feed, 8, 0.5, 500);
    p.drill.powerPct = num(p.drill.powerPct, 100, 0, 100);
    p.drill.peckStep = num(p.drill.peckStep, 1.5, 0, 50);

    p.engrave.feed = num(p.engrave.feed, 120, 1, 2000);
    p.engrave.powerPct = num(p.engrave.powerPct, 45, 0, 100);
    p.engrave.outlinePass = !!p.engrave.outlinePass;
    p.engrave.outlineFeed = num(p.engrave.outlineFeed, 40, 1, 1000);
    p.engrave.outlinePowerPct = num(p.engrave.outlinePowerPct, 55, 0, 100);
    p.engrave.lineSpacingMm = num(p.engrave.lineSpacingMm, 0.25, 0.02, 2540);
    p.engrave.bidirectional = p.engrave.bidirectional !== false;
    p.engrave.depth = num(p.engrave.depth, 0.5, 0, 50);
    p.engrave.engraveFirst = p.engrave.engraveFirst !== false;
    p.engrave.overshotMm = num(p.engrave.overshotMm, 0, 0, 20);
    p.engrave.laserOffsetMm = num(p.engrave.laserOffsetMm, 0, -5, 5);

    const bmIn = (p.bitmap && typeof p.bitmap === 'object') ? p.bitmap : {};
    const validDither = ['floyd', 'sierra2', 'bw', 'grayscale'];
    p.bitmap = {
      maxResMm: num(bmIn.maxResMm, 0.1, 0.02, 5),
      invert: !!bmIn.invert,
      dither: validDither.includes(bmIn.dither) ? bmIn.dither : 'floyd',
      gamma: num(bmIn.gamma, 1, 0.1, 5),
      brightness: num(bmIn.brightness, 0, -255, 255),
      sharpness: num(bmIn.sharpness, 0, 0, 5),
      sharpRadius: Math.max(1, Math.round(num(bmIn.sharpRadius, 1, 1, 10))),
      overshotMm: num(bmIn.overshotMm, 0, 0, 20)
    };

    p.mark.enabled = p.mark.enabled !== false;
    p.mark.feed = num(p.mark.feed, 25, 1, 1000);
    p.mark.powerPct = num(p.mark.powerPct, 25, 0, 100);
    p.mark.depth = num(p.mark.depth, 0.3, 0, 50);
    p.mark.repeat = Math.max(1, Math.round(num(p.mark.repeat, 1, 1, 50)));

    p.sort.safeInsideOut = p.sort.safeInsideOut !== false;
    p.sort.finishPerPart = p.sort.finishPerPart !== false;
    p.sort.safeCut = p.sort.safeCut !== false;
    p.sort.xWeight = num(p.sort.xWeight, 0, -100, 100);
    p.sort.yWeight = num(p.sort.yWeight, 0, -100, 100);
    p.sort.sizeWeight = num(p.sort.sizeWeight, 0, -100, 100);
    p.sort.centerWeight = num(p.sort.centerWeight, 0, -100, 100);
    p.sort.ySlowRatio = num(p.sort.ySlowRatio, 1, 0.1, 10);

    p.upload.machineIp = String(p.upload.machineIp || '').trim();
    p.upload.proxyUrl = String(p.upload.proxyUrl || '').trim();
    p.upload.jobName = String(p.upload.jobName || 'minikarya_job').trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'minikarya_job';
    p.upload.compressGx = p.upload.compressGx !== false;

    p.pricing = p.pricing || {};
    p.pricing.matPerCm2 = num(p.pricing.matPerCm2, 42, 0, 1000000);
    p.pricing.ratePerMin = num(p.pricing.ratePerMin, 2000, 0, 1000000);
    p.pricing.matMarginMm = num(p.pricing.matMarginMm, 0, 0, 200);

    return p;
  }

  function resolveClipper(opts) {
    if (opts && opts.ClipperLib) return opts.ClipperLib;
    if (root && root.ClipperLib) return root.ClipperLib;
    if (typeof require === 'function') {
      try {
        const loaded = require('./clipper.js');
        if (loaded && loaded.Clipper) return loaded;
        if (typeof global !== 'undefined' && global.ClipperLib) return global.ClipperLib;
      } catch (err) { /* fallback */ }
    }
    return null;
  }

  // ---- Color Classification (KaryaCNC semantics) ---------------------------
  function normHex(c, fallback) {
    const s = String(c || '').trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(s)) return s;
    if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    return fallback || '#000000';
  }

  function parseRgb(hex) {
    const h = normHex(hex, '#000000');
    return [
      parseInt(h.slice(1, 3), 16),
      parseInt(h.slice(3, 5), 16),
      parseInt(h.slice(5, 7), 16)
    ];
  }

  function classifyStroke(hex) {
    const h = normHex(hex, '#000000');
    if (h === '#800000') return 'cuttab';
    if (h === '#008080') return 'startpoint';
    if (h === '#ffff00') return 'engravebound';
    const [r, g, b] = parseRgb(h);
    // KaryaCNC color semantics:
    //   Red    #ff0000 : Mark / Score (same as black cut with its own power/feed/depth)
    //   Blue   #0000ff : Engrave (scanline + optional outline)
    //   Purple #800080 : Pocket
    //   Green  #00ff00 : Material / Construction guide (NEVER converted to G-code)
    //   Black  #000000 : Cut
    if (r >= 180 && b <= 60 && g <= 100) return 'mark';       // Red (#ff0000) -> Mark / Score
    if (b >= 180 && r <= 60 && g <= 100) return 'engrave';    // Blue (#0000ff)
    if (r >= 90 && b >= 90 && g <= 80) return 'pocket';       // Purple (#800080)
    if (g >= 110 && r <= 60 && b <= 60) return 'guide';       // Green (#00ff00 / #008000) -> Guide (ignored)
    if (b >= 180 && g >= 180 && r <= 60) return 'vcarve';     // Cyan (#00ffff) -> V-Carve
    if (r >= 90 && r <= 160 && g <= 40 && b <= 40) return 'cuttab';
    return 'cut';                                             // Black (#000000) or default
  }

  function isYellowFill(fill) {
    const f = String(fill || '').trim().toLowerCase();
    return f === '#ffff00' || f === 'yellow';
  }

  function isGrayFill(fill) {
    const f = String(fill || '').trim().toLowerCase();
    return f === '#808000' || f === '#808080' || f === 'gray' || f === 'grey';
  }

  // ---- Geometry Primitives -------------------------------------------------
  function dist2(a, b) {
    const dx = a[0] - b[0], dy = a[1] - b[1];
    return dx * dx + dy * dy;
  }

  function dist(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }

  function polyBounds(pts) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5 };
  }

  function cleanPolyline(rawPts, closed) {
    const out = [];
    for (let i = 0; i < rawPts.length; i++) {
      const q = rawPts[i];
      if (!q || !Number.isFinite(+q[0]) || !Number.isFinite(+q[1])) continue;
      const x = +q[0], y = +q[1];
      const prev = out[out.length - 1];
      if (prev && Math.abs(prev[0] - x) < 1e-5 && Math.abs(prev[1] - y) < 1e-5) continue;
      out.push([x, y]);
    }
    if (closed && out.length > 2) {
      const f = out[0], l = out[out.length - 1];
      if (Math.abs(f[0] - l[0]) < 1e-4 && Math.abs(f[1] - l[1]) < 1e-4) {
        out.pop();
      }
    }
    return out;
  }

  // Signed area in Y-up coordinates: >0 = CCW, <0 = CW
  function signedArea(pts) {
    let a = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a * 0.5;
  }

  function polyLength(pts, closed) {
    let len = 0;
    const n = pts.length;
    if (n < 2) return 0;
    for (let i = 1; i < n; i++) len += dist(pts[i - 1], pts[i]);
    if (closed && n > 2) len += dist(pts[n - 1], pts[0]);
    return len;
  }

  function pointInPoly(pt, poly) {
    const x = pt[0], y = pt[1];
    let inside = false;
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      const intersect = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function segIntersect(a, b, c, d) {
    const dx1 = b[0] - a[0], dy1 = b[1] - a[1];
    const dx2 = d[0] - c[0], dy2 = d[1] - c[1];
    const denom = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(denom) < 1e-9) return null;
    const t = ((c[0] - a[0]) * dy2 - (c[1] - a[1]) * dx2) / denom;
    const u = ((c[0] - a[0]) * dy1 - (c[1] - a[1]) * dx1) / denom;
    if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      const tc = Math.max(0, Math.min(1, t));
      return { x: a[0] + dx1 * tc, y: a[1] + dy1 * tc, t: tc };
    }
    return null;
  }

  // ---- Clipper Offset & Boolean Wrappers -----------------------------------
  function toClipperPath(pts) {
    const out = new Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      out[i] = { X: Math.round(pts[i][0] * CLIPPER_SCALE), Y: Math.round(pts[i][1] * CLIPPER_SCALE) };
    }
    return out;
  }

  function fromClipperPath(cpath) {
    const out = new Array(cpath.length);
    for (let i = 0; i < cpath.length; i++) {
      out[i] = [cpath[i].X / CLIPPER_SCALE, cpath[i].Y / CLIPPER_SCALE];
    }
    return cleanPolyline(out, true);
  }

  function offsetClosedPoly(pts, deltaMm, ClipperLib) {
    if (!ClipperLib || Math.abs(deltaMm) < 1e-5 || pts.length < 3) {
      return [pts.slice()];
    }
    try {
      // Ensure positive orientation (CCW in Y-up) so +delta always expands outward
      // and -delta always shrinks inward.
      const orientPts = signedArea(pts) >= 0 ? pts : pts.slice().reverse();
      const cpath = toClipperPath(orientPts);
      const co = new ClipperLib.ClipperOffset(2.0, 0.02 * CLIPPER_SCALE);
      co.AddPath(cpath, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
      const sol = new ClipperLib.Paths();
      co.Execute(sol, deltaMm * CLIPPER_SCALE);
      const results = [];
      for (let i = 0; i < sol.length; i++) {
        let simp = sol[i];
        if (ClipperLib.JS && typeof ClipperLib.JS.Lighten === 'function') {
          simp = ClipperLib.JS.Lighten(simp, 0.015 * CLIPPER_SCALE);
        }
        const poly = fromClipperPath(simp);
        if (poly.length >= 3 && Math.abs(signedArea(poly)) > 1e-4) {
          results.push(poly);
        }
      }
      return results;
    } catch (err) {
      return [pts.slice()];
    }
  }

  // ---- Dogbone / Overcut Insertion -----------------------------------------
  // Detects concave/inner corners on a compensated closed contour where the
  // round endmill leaves a fillet and inserts a Line or Bezier overcut notch.
  function applyDogbone(pts, closed, isInside, toolRadius, cfg, markers) {
    if (!closed || cfg.mode === 'none' || toolRadius <= 0.05 || pts.length < 3) return pts;
    const n = pts.length;
    const areaSign = signedArea(pts) >= 0 ? 1 : -1;
    // Target corners:
    // - Inside cutout (pocket/hole): tool is inside, sharp material corners are convex vertices of the hole
    // - Outside perimeter: tool is outside, sharp material corners are concave (re-entrant) vertices
    const targetCrossSign = isInside ? areaSign : -areaSign;
    const maxAngleRad = (cfg.maxAngleDeg * Math.PI) / 180;
    const minSeg = Math.max(0.5, cfg.minSegLen);
    const out = [];

    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      const v1x = prev[0] - curr[0], v1y = prev[1] - curr[1];
      const v2x = next[0] - curr[0], v2y = next[1] - curr[1];
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);

      if (len1 >= minSeg && len2 >= minSeg) {
        const u1x = v1x / len1, u1y = v1y / len1;
        const u2x = v2x / len2, u2y = v2y / len2;
        // Cross of incoming direction (curr - prev) and outgoing (next - curr)
        const inX = -u1x, inY = -u1y;
        const cross = inX * u2y - inY * u2x;
        const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
        const interiorAngle = Math.acos(dot);

        if (cross * targetCrossSign > 1e-4 && interiorAngle > 0.15 && interiorAngle < maxAngleRad) {
          // Bisector pointing INTO the corner apex (away from the interior of the pocket/slot)
          let bx = -(u1x + u2x), by = -(u1y + u2y);
          const blen = Math.hypot(bx, by);
          if (blen > 1e-6) {
            bx /= blen;
            by /= blen;
            const halfSin = Math.max(0.25, Math.sin(interiorAngle * 0.5));
            const depth = toolRadius * (1 / halfSin - 1) + cfg.overcutExtra;
            if (cfg.mode === 'bezier') {
              // KaryaCNC Bezier dogbone: goes all the way to the corner vertex `curr`,
              // loops out into the sharp corner tangent to both walls, and returns to `curr`.
              // For 90deg corners, P1 = curr - u1*L and P2 = curr - u2*L with L = 2.25*(R + extra)
              // has exact perpendicular excursion (4/9)*L = R + extra, touching the original contour.
              const handleLen = Math.max(
                2.25 * (toolRadius + cfg.overcutExtra),
                depth / Math.max(0.25, 0.75 * Math.cos(interiorAngle * 0.5))
              );
              const p1 = [curr[0] - u1x * handleLen, curr[1] - u1y * handleLen];
              const p2 = [curr[0] - u2x * handleLen, curr[1] - u2y * handleLen];
              const apexX = 0.25 * curr[0] + 0.375 * (p1[0] + p2[0]);
              const apexY = 0.25 * curr[1] + 0.375 * (p1[1] + p2[1]);
              if (markers) markers.push({ x: apexX, y: apexY, cx: curr[0], cy: curr[1], mode: cfg.mode });
              out.push(curr);
              const SEGS = 12;
              for (let s = 1; s < SEGS; s++) {
                const t = s / SEGS;
                const mt = 1 - t;
                const w0 = mt * mt * mt + t * t * t;
                const w1 = 3 * mt * mt * t;
                const w2 = 3 * mt * t * t;
                out.push([
                  w0 * curr[0] + w1 * p1[0] + w2 * p2[0],
                  w0 * curr[1] + w1 * p1[1] + w2 * p2[1]
                ]);
              }
              out.push(curr);
              continue;
            } else {
              // Classic Line dogbone: corner -> tip -> corner
              const tip = [curr[0] + bx * depth, curr[1] + by * depth];
              if (markers) markers.push({ x: tip[0], y: tip[1], cx: curr[0], cy: curr[1], mode: cfg.mode });
              out.push(curr, tip, curr);
              continue;
            }
          }
        }
      }
      out.push(curr);
    }
    return out;
  }

  // ---- Start Point Rotation (Teal #008080 markers) -------------------------
  function rotateContourStart(pts, closed, startTabs) {
    if (!closed || !startTabs || !startTabs.length || pts.length < 3) return pts;
    const n = pts.length;
    for (let s = 0; s < startTabs.length; s++) {
      const seg = startTabs[s];
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        const hit = segIntersect(a, b, seg[0], seg[1]);
        if (hit) {
          const rotated = [[hit.x, hit.y]];
          for (let k = 1; k <= n; k++) rotated.push(pts[(i + k) % n]);
          return cleanPolyline(rotated, true);
        }
      }
    }
    return pts;
  }

  // ---- Cutting Tabs Computation (CNC Z-lift AND Laser OFF micro-tabs!) -----
  // Returns sorted merged arc-length intervals [{ s0, s1, x0, y0, x1, y1 }]
  function computeTabsForContour(pts, closed, isInside, tabCfg, manualCutTabs) {
    if (!closed || !tabCfg.enabled || pts.length < 3) return [];
    const totalLen = polyLength(pts, true);
    const tabLen = Math.max(0.1, tabCfg.length);
    if (totalLen <= tabLen * 2.2) return [];

    // Build cumulative distances along closed loop (pts[0]..pts[n-1]..pts[0])
    const n = pts.length;
    const segStarts = new Float64Array(n + 1);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      segStarts[i] = acc;
      acc += dist(pts[i], pts[(i + 1) % n]);
    }
    segStarts[n] = acc;

    const centers = [];

    // 1. Manual Maroon (#800000) crossing segments
    if (manualCutTabs && manualCutTabs.length) {
      for (let t = 0; t < manualCutTabs.length; t++) {
        const mseg = manualCutTabs[t];
        for (let i = 0; i < n; i++) {
          const a = pts[i], b = pts[(i + 1) % n];
          const hit = segIntersect(a, b, mseg[0], mseg[1]);
          if (hit) {
            const edgeLen = segStarts[i + 1] - segStarts[i];
            centers.push(segStarts[i] + hit.t * edgeLen);
          }
        }
      }
    }

    // 2. Auto-Tabs when no manual tabs hit this contour (or combined)
    const allowAuto = !isInside || tabCfg.insideTabs;
    if (centers.length === 0 && allowAuto && tabCfg.everyMm > 0 && tabCfg.maxTabs > 0) {
      let count = Math.floor(totalLen / tabCfg.everyMm);
      if (count < 1 && totalLen >= tabCfg.everyMm * 0.5) count = 1;
      count = Math.min(count, tabCfg.maxTabs);
      if (count > 0) {
        const step = totalLen / count;
        const baseOfs = ((tabCfg.offset % totalLen) + totalLen) % totalLen;
        for (let k = 0; k < count; k++) {
          let c = (baseOfs + (k + 0.5) * step) % totalLen;
          // Keep slightly away from start seam (s=0) for cleaner entry/exit
          if (c < tabLen) c = tabLen;
          if (c > totalLen - tabLen) c = totalLen - tabLen;
          centers.push(c);
        }
      }
    }

    if (!centers.length) return [];

    // Convert center positions into non-overlapping [s0, s1] intervals clamped to [0, totalLen]
    const half = tabLen * 0.5;
    const rawIntervals = centers
      .map(c => ({ s0: Math.max(0.05, c - half), s1: Math.min(totalLen - 0.05, c + half) }))
      .filter(iv => iv.s1 - iv.s0 > 0.05)
      .sort((a, b) => a.s0 - b.s0);

    const merged = [];
    for (const iv of rawIntervals) {
      const prev = merged[merged.length - 1];
      if (prev && iv.s0 <= prev.s1 + 0.05) {
        prev.s1 = Math.max(prev.s1, iv.s1);
      } else {
        merged.push({ s0: iv.s0, s1: iv.s1 });
      }
    }
    return merged;
  }

  // Split a polyline into sub-segments tagged with `isTab: true | false`
  // Returns array of { pts: [[x,y],...], isTab: boolean }
  function splitContourByTabs(pts, closed, tabIntervals) {
    const loop = closed ? pts.concat([pts[0]]) : pts.slice();
    if (!tabIntervals || !tabIntervals.length) {
      return [{ pts: loop, isTab: false }];
    }

    // Collect all cut distances along the loop
    const totalLen = polyLength(pts, closed);
    const marks = [0];
    for (const iv of tabIntervals) {
      marks.push(iv.s0, iv.s1);
    }
    marks.push(totalLen);

    function pointAtS(targetS) {
      let acc = 0;
      for (let i = 1; i < loop.length; i++) {
        const a = loop[i - 1], b = loop[i];
        const segLen = dist(a, b);
        if (acc + segLen >= targetS - 1e-7 || i === loop.length - 1) {
          const t = segLen > 1e-9 ? Math.max(0, Math.min(1, (targetS - acc) / segLen)) : 0;
          return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        }
        acc += segLen;
      }
      return loop[loop.length - 1];
    }

    function sliceBetween(sA, sB) {
      const out = [pointAtS(sA)];
      let acc = 0;
      for (let i = 1; i < loop.length; i++) {
        const segLen = dist(loop[i - 1], loop[i]);
        const nextAcc = acc + segLen;
        if (nextAcc > sA + 1e-6 && nextAcc < sB - 1e-6) {
          out.push(loop[i]);
        }
        acc = nextAcc;
      }
      out.push(pointAtS(sB));
      return cleanPolyline(out, false);
    }

    const runs = [];
    for (let i = 0; i < marks.length - 1; i++) {
      const sA = marks[i], sB = marks[i + 1];
      if (sB - sA < 1e-5) continue;
      const mid = (sA + sB) * 0.5;
      const isTab = tabIntervals.some(iv => mid >= iv.s0 && mid <= iv.s1);
      const segPts = sliceBetween(sA, sB);
      if (segPts.length >= 2) {
        runs.push({ pts: segPts, isTab });
      }
    }
    return runs;
  }

  // ---- Pocket Clearing (Concentric Inward Offsets) -------------------------
  function generatePocketPaths(outerPts, holePolys, toolDia, stepoverPct, spiralIn, ClipperLib) {
    if (!ClipperLib || outerPts.length < 3) return [];
    const r = Math.max(0.1, toolDia * 0.5);
    const step = Math.max(0.1, toolDia * (stepoverPct / 100));

    // Build clipped subject region = outer - holes
    let currentPolys = [];
    try {
      const c = new ClipperLib.Clipper();
      const outerC = toClipperPath(signedArea(outerPts) >= 0 ? outerPts : outerPts.slice().reverse());
      c.AddPath(outerC, ClipperLib.PolyType.ptSubject, true);
      if (holePolys && holePolys.length) {
        for (const h of holePolys) {
          const hc = toClipperPath(signedArea(h) >= 0 ? h : h.slice().reverse());
          c.AddPath(hc, ClipperLib.PolyType.ptClip, true);
        }
      }
      const diffSol = new ClipperLib.Paths();
      c.Execute(ClipperLib.ClipType.ctDifference, diffSol, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
      // Initial inward offset by tool radius
      const co0 = new ClipperLib.ClipperOffset(2.0, 0.02 * CLIPPER_SCALE);
      co0.AddPaths(diffSol, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
      const sol0 = new ClipperLib.Paths();
      co0.Execute(sol0, -r * CLIPPER_SCALE);
      currentPolys = sol0;
    } catch (err) {
      return [];
    }

    const rings = [];
    let guard = 0;
    while (currentPolys && currentPolys.length > 0 && guard < 250) {
      guard++;
      const ringSet = [];
      for (let i = 0; i < currentPolys.length; i++) {
        let simp = currentPolys[i];
        if (ClipperLib.JS && typeof ClipperLib.JS.Lighten === 'function') {
          simp = ClipperLib.JS.Lighten(simp, 0.015 * CLIPPER_SCALE);
        }
        const poly = fromClipperPath(simp);
        if (poly.length >= 3 && Math.abs(signedArea(poly)) > 1e-4) {
          ringSet.push(poly);
        }
      }
      if (!ringSet.length) break;
      rings.push(ringSet);

      const co = new ClipperLib.ClipperOffset(2.0, 0.02 * CLIPPER_SCALE);
      co.AddPaths(currentPolys, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
      const nextSol = new ClipperLib.Paths();
      co.Execute(nextSol, -step * CLIPPER_SCALE);
      currentPolys = nextSol;
    }

    // Inside-out order cuts cleaner and avoids trapped slivers
    if (spiralIn) rings.reverse();
    const flat = [];
    for (const ringSet of rings) {
      for (const poly of ringSet) flat.push(poly);
    }
    return flat;
  }

  // ---- Optimal DFS Region-Tree Pocket Clearing (Constant Load via Multi-Pass Slot) ----
  function generateAdaptivePocketPaths(outerPts, holePolys, toolDia, stepoverPct, spiralIn, ClipperLib) {
    if (!ClipperLib || outerPts.length < 3) return [];
    const r = Math.max(0.1, toolDia * 0.5);
    const step = Math.max(0.1, toolDia * ((stepoverPct || 45) / 100));

    let currentPolys = [];
    try {
      const c = new ClipperLib.Clipper();
      const outerC = toClipperPath(signedArea(outerPts) >= 0 ? outerPts : outerPts.slice().reverse());
      c.AddPath(outerC, ClipperLib.PolyType.ptSubject, true);
      if (holePolys && holePolys.length) {
        for (const h of holePolys) {
          const hc = toClipperPath(signedArea(h) >= 0 ? h : h.slice().reverse());
          c.AddPath(hc, ClipperLib.PolyType.ptClip, true);
        }
      }
      const diffSol = new ClipperLib.Paths();
      c.Execute(ClipperLib.ClipType.ctDifference, diffSol, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
      const co0 = new ClipperLib.ClipperOffset(2.0, 0.02 * CLIPPER_SCALE);
      co0.AddPaths(diffSol, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
      const sol0 = new ClipperLib.Paths();
      co0.Execute(sol0, -r * CLIPPER_SCALE);
      currentPolys = sol0;
    } catch (err) {
      return [];
    }

    const levels = [];
    let guard = 0;
    while (currentPolys && currentPolys.length > 0 && guard < 250) {
      guard++;
      const ringSet = [];
      for (let i = 0; i < currentPolys.length; i++) {
        let simp = currentPolys[i];
        if (ClipperLib.JS && typeof ClipperLib.JS.Lighten === 'function') {
          simp = ClipperLib.JS.Lighten(simp, 0.015 * CLIPPER_SCALE);
        }
        const poly = fromClipperPath(simp);
        if (poly.length >= 3 && Math.abs(signedArea(poly)) > 1e-4) {
          ringSet.push({ pts: poly, bounds: polyBounds(poly), children: [] });
        }
      }
      if (!ringSet.length) break;
      levels.push(ringSet);

      const co = new ClipperLib.ClipperOffset(2.0, 0.02 * CLIPPER_SCALE);
      co.AddPaths(currentPolys, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
      const nextSol = new ClipperLib.Paths();
      co.Execute(nextSol, -step * CLIPPER_SCALE);
      currentPolys = nextSol;
    }
    if (!levels.length) return [];

    // Link each inner ring (level L+1) to its enclosing parent ring (level L)
    for (let li = 0; li < levels.length - 1; li++) {
      const parents = levels[li];
      const children = levels[li + 1];
      for (let ci = 0; ci < children.length; ci++) {
        const ch = children[ci];
        const pt = ch.pts[0];
        let bestParent = null;
        for (let pi = 0; pi < parents.length; pi++) {
          const par = parents[pi];
          if (pt[0] < par.bounds.minX || pt[0] > par.bounds.maxX || pt[1] < par.bounds.minY || pt[1] > par.bounds.maxY) continue;
          if (pointInPoly(pt, par.pts)) { bestParent = par; break; }
        }
        if (bestParent) bestParent.children.push(ch);
      }
    }

    // Depth-First Traversal: finish each sub-pocket completely before moving to the next
    const ordered = [];
    function visitNode(node, isTopOuter) {
      if (spiralIn !== false) {
        for (let i = 0; i < node.children.length; i++) {
          visitNode(node.children[i], false);
        }
        ordered.push({ pts: node.pts, isSlot: node.children.length === 0 });
      } else {
        ordered.push({ pts: node.pts, isSlot: isTopOuter });
        for (let i = 0; i < node.children.length; i++) {
          visitNode(node.children[i], false);
        }
      }
    }
    for (let i = 0; i < levels[0].length; i++) {
      visitNode(levels[0][i], true);
    }
    return ordered;
  }

  // ---- Geodesic Wave Path + Outer Finish Pocket Clearing -------------------
  function generateWavePocketPaths(outerPts, holePolys, toolDia, stepoverPct, climb, ClipperLib) {
    if (!ClipperLib || outerPts.length < 3) return [];
    const r = Math.max(0.1, toolDia * 0.5);
    const step = Math.max(0.15, toolDia * ((stepoverPct || 45) / 100));
    const finishAllow = Math.min(0.15, r * 0.25);

    let safePaths = [];
    let roughPaths = [];
    try {
      const c = new ClipperLib.Clipper();
      const outerC = toClipperPath(signedArea(outerPts) >= 0 ? outerPts : outerPts.slice().reverse());
      c.AddPath(outerC, ClipperLib.PolyType.ptSubject, true);
      if (holePolys && holePolys.length) {
        for (const h of holePolys) {
          const hc = toClipperPath(signedArea(h) >= 0 ? h : h.slice().reverse());
          c.AddPath(hc, ClipperLib.PolyType.ptClip, true);
        }
      }
      const diffSol = new ClipperLib.Paths();
      c.Execute(ClipperLib.ClipType.ctDifference, diffSol, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);

      const coSafe = new ClipperLib.ClipperOffset(2.0, 0.02 * CLIPPER_SCALE);
      coSafe.AddPaths(diffSol, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
      coSafe.Execute(safePaths, -r * CLIPPER_SCALE);

      const coRough = new ClipperLib.ClipperOffset(2.0, 0.02 * CLIPPER_SCALE);
      coRough.AddPaths(diffSol, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
      coRough.Execute(roughPaths, -(r + finishAllow) * CLIPPER_SCALE);
    } catch (err) {
      return [];
    }

    const safePolys = safePaths.map(p => fromClipperPath(p)).filter(p => p.length >= 3);
    const roughPolys = roughPaths.map(p => fromClipperPath(p)).filter(p => p.length >= 3);
    if (!safePolys.length) return [];

    // 1. Build 2D grid over roughPolys for geodesic wavefront propagation
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < roughPolys.length; i++) {
      const p = roughPolys[i];
      for (let k = 0; k < p.length; k++) {
        if (p[k][0] < minX) minX = p[k][0];
        if (p[k][1] < minY) minY = p[k][1];
        if (p[k][0] > maxX) maxX = p[k][0];
        if (p[k][1] > maxY) maxY = p[k][1];
      }
    }

    const result = [];
    if (roughPolys.length && maxX > minX && maxY > minY) {
      const w = maxX - minX, h = maxY - minY;
      const cell = Math.max(Math.min(step * 0.35, 0.8), Math.max(w, h) / 170, 0.25);
      const nx = Math.max(4, Math.ceil(w / cell) + 3);
      const ny = Math.max(4, Math.ceil(h / cell) + 3);
      const ox = minX - cell, oy = minY - cell;
      const total = nx * ny;
      const mask = new Uint8Array(total);
      const dist = new Float64Array(total);
      dist.fill(1e9);

      for (let iy = 0; iy < ny; iy++) {
        const py = oy + iy * cell;
        for (let ix = 0; ix < nx; ix++) {
          const px = ox + ix * cell;
          let inside = false;
          for (let pi = 0; pi < roughPolys.length; pi++) {
            if (pointInPoly([px, py], roughPolys[pi])) inside = !inside;
          }
          if (inside) mask[iy * nx + ix] = 1;
        }
      }

      // Seed wavefront along the bottom-most valid row (or minY edge)
      const heapIdx = [];
      const heapDist = [];
      function pushHeap(idx, d) {
        heapIdx.push(idx);
        heapDist.push(d);
        let c = heapIdx.length - 1;
        while (c > 0) {
          const p = (c - 1) >> 1;
          if (heapDist[p] <= heapDist[c]) break;
          let ti = heapIdx[p]; heapIdx[p] = heapIdx[c]; heapIdx[c] = ti;
          let td = heapDist[p]; heapDist[p] = heapDist[c]; heapDist[c] = td;
          c = p;
        }
      }
      function popHeap() {
        const topI = heapIdx[0], topD = heapDist[0];
        const li = heapIdx.pop(), ld = heapDist.pop();
        if (heapIdx.length) {
          heapIdx[0] = li; heapDist[0] = ld;
          let p = 0, n = heapIdx.length;
          while (true) {
            let l = p * 2 + 1, r2 = l + 1, sm = p;
            if (l < n && heapDist[l] < heapDist[sm]) sm = l;
            if (r2 < n && heapDist[r2] < heapDist[sm]) sm = r2;
            if (sm === p) break;
            let ti = heapIdx[p]; heapIdx[p] = heapIdx[sm]; heapIdx[sm] = ti;
            let td = heapDist[p]; heapDist[p] = heapDist[sm]; heapDist[sm] = td;
            p = sm;
          }
        }
        return [topI, topD];
      }

      let seedY = -1;
      for (let iy = 0; iy < ny && seedY < 0; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          if (mask[iy * nx + ix]) { seedY = iy; break; }
        }
      }
      if (seedY >= 0) {
        for (let ix = 0; ix < nx; ix++) {
          const idx = seedY * nx + ix;
          if (mask[idx]) {
            dist[idx] = 0;
            pushHeap(idx, 0);
          }
        }
      }

      // 8-neighbor Dijkstra wavefront (diffracts smoothly around reflex corners & holes)
      const nbrs = [
        [1, 0, cell], [-1, 0, cell], [0, 1, cell], [0, -1, cell],
        [1, 1, cell * 1.41421356], [-1, 1, cell * 1.41421356],
        [1, -1, cell * 1.41421356], [-1, -1, cell * 1.41421356]
      ];
      let maxDist = 0;
      while (heapIdx.length) {
        const [u, du] = popHeap();
        if (du > dist[u] + 1e-9) continue;
        if (du > maxDist) maxDist = du;
        const ux = u % nx, uy = (u / nx) | 0;
        for (let k = 0; k < 8; k++) {
          const vx = ux + nbrs[k][0], vy = uy + nbrs[k][1];
          if (vx < 0 || vx >= nx || vy < 0 || vy >= ny) continue;
          const v = vy * nx + vx;
          if (!mask[v]) continue;
          const nd = du + nbrs[k][2];
          if (nd < dist[v]) {
            dist[v] = nd;
            pushHeap(v, nd);
          }
        }
      }

      // 2. Extract smooth isolines via Marching Squares at d = 0.5*step, 1.5*step, ...
      function extractIsolineSegs(iso) {
        const segs = [];
        for (let iy = 0; iy < ny - 1; iy++) {
          for (let ix = 0; ix < nx - 1; ix++) {
            const i0 = iy * nx + ix, i1 = i0 + 1, i2 = i0 + nx + 1, i3 = i0 + nx;
            if (!mask[i0] || !mask[i1] || !mask[i2] || !mask[i3]) continue;
            const d0 = dist[i0], d1 = dist[i1], d2 = dist[i2], d3 = dist[i3];
            const b0 = d0 >= iso ? 1 : 0, b1 = d1 >= iso ? 2 : 0, b2 = d2 >= iso ? 4 : 0, b3 = d3 >= iso ? 8 : 0;
            const cfg = b0 | b1 | b2 | b3;
            if (cfg === 0 || cfg === 15) continue;
            const x0 = ox + ix * cell, y0 = oy + iy * cell;
            const interp = (va, vb, xa, ya, xb, yb) => {
              const t = Math.abs(vb - va) > 1e-9 ? (iso - va) / (vb - va) : 0.5;
              const tc = Math.max(0, Math.min(1, t));
              return [xa + (xb - xa) * tc, ya + (yb - ya) * tc];
            };
            const e0 = () => interp(d0, d1, x0, y0, x0 + cell, y0);
            const e1 = () => interp(d1, d2, x0 + cell, y0, x0 + cell, y0 + cell);
            const e2 = () => interp(d3, d2, x0, y0 + cell, x0 + cell, y0 + cell);
            const e3 = () => interp(d0, d3, x0, y0, x0, y0 + cell);
            const tbl = {
              1: [[e3, e0]], 2: [[e0, e1]], 3: [[e3, e1]], 4: [[e1, e2]],
              5: [[e3, e0], [e1, e2]], 6: [[e0, e2]], 7: [[e3, e2]],
              8: [[e2, e3]], 9: [[e0, e2]], 10: [[e0, e1], [e2, e3]], 11: [[e1, e2]],
              12: [[e1, e3]], 13: [[e0, e1]], 14: [[e3, e0]]
            };
            const pairs = tbl[cfg];
            if (pairs) {
              for (let pi = 0; pi < pairs.length; pi++) {
                segs.push([pairs[pi][0](), pairs[pi][1]()]);
              }
            }
          }
        }
        return segs;
      }

      function chainSegs(segs) {
        if (!segs.length) return [];
        const used = new Uint8Array(segs.length);
        const chains = [];
        const tol2 = 1e-4;
        for (let si = 0; si < segs.length; si++) {
          if (used[si]) continue;
          used[si] = 1;
          const ch = [segs[si][0], segs[si][1]];
          let grew = true;
          while (grew) {
            grew = false;
            const head = ch[0], tail = ch[ch.length - 1];
            for (let j = 0; j < segs.length; j++) {
              if (used[j]) continue;
              const s = segs[j];
              if ((s[0][0] - tail[0]) ** 2 + (s[0][1] - tail[1]) ** 2 <= tol2) {
                ch.push(s[1]); used[j] = 1; grew = true; break;
              }
              if ((s[1][0] - tail[0]) ** 2 + (s[1][1] - tail[1]) ** 2 <= tol2) {
                ch.push(s[0]); used[j] = 1; grew = true; break;
              }
              if ((s[1][0] - head[0]) ** 2 + (s[1][1] - head[1]) ** 2 <= tol2) {
                ch.unshift(s[0]); used[j] = 1; grew = true; break;
              }
              if ((s[0][0] - head[0]) ** 2 + (s[0][1] - head[1]) ** 2 <= tol2) {
                ch.unshift(s[1]); used[j] = 1; grew = true; break;
              }
            }
          }
          if (ch.length >= 2 && polyLength(ch, false) >= 0.3) chains.push(ch);
        }
        return chains;
      }

      // Collect isoline chains per distance level, then group into connected bands (no jumping between branches)
      const levelChains = [];
      for (let dIso = step * 0.5; dIso <= maxDist; dIso += step) {
        const segs = extractIsolineSegs(dIso);
        const chains = chainSegs(segs);
        if (chains.length) levelChains.push(chains);
      }

      const bands = []; // each band = array of polylines along one connected region
      const bandMaxGap2 = Math.pow(Math.max(step * 4.5, toolDia * 2.5), 2);
      for (let li = 0; li < levelChains.length; li++) {
        const chains = levelChains[li];
        for (let ci = 0; ci < chains.length; ci++) {
          const ch = chains[ci];
          const cMid = ch[ch.length >> 1];
          let bestBand = -1, bestD2 = bandMaxGap2;
          for (let bi = bands.length - 1; bi >= 0; bi--) {
            const lastCh = bands[bi][bands[bi].length - 1];
            const lMid = lastCh[lastCh.length >> 1];
            const d0 = (ch[0][0] - lastCh[0][0]) ** 2 + (ch[0][1] - lastCh[0][1]) ** 2;
            const d1 = (ch[0][0] - lastCh[lastCh.length - 1][0]) ** 2 + (ch[0][1] - lastCh[lastCh.length - 1][1]) ** 2;
            const d2 = (ch[ch.length - 1][0] - lastCh[0][0]) ** 2 + (ch[ch.length - 1][1] - lastCh[0][1]) ** 2;
            const d3 = (ch[ch.length - 1][0] - lastCh[lastCh.length - 1][0]) ** 2 + (ch[ch.length - 1][1] - lastCh[lastCh.length - 1][1]) ** 2;
            const dm = Math.min(d0, d1, d2, d3, (cMid[0] - lMid[0]) ** 2 + (cMid[1] - lMid[1]) ** 2);
            if (dm < bestD2) { bestD2 = dm; bestBand = bi; }
          }
          if (bestBand >= 0) bands[bestBand].push(ch);
          else bands.push([ch]);
        }
      }

      for (let bi = 0; bi < bands.length; bi++) {
        const band = bands[bi];
        for (let wi = 0; wi < band.length; wi++) {
          let ch = band[wi];
          const wantRight = climb ? (wi % 2 === 0) : (wi % 2 === 1);
          if ((ch[ch.length - 1][0] >= ch[0][0]) !== wantRight) ch = ch.slice().reverse();
          result.push({ pts: ch, closed: false, isSlot: wi === 0 });
        }
      }
    }

    // 3. Append Outer Finish Contour(s) around exact pocket boundary (-toolR)
    for (let si = 0; si < safePolys.length; si++) {
      if (Math.abs(signedArea(safePolys[si])) > 1e-4) {
        result.push({ pts: orientLoop(safePolys[si], true, !!climb), closed: true, isSlot: false });
      }
    }
    return result;
  }

  // ---- Blue Engrave Scanline Hatch (Even-Odd Polygon Clipping) -------------
  function generateVCarvePaths(closedPolys, vAngleDeg, maxDepth, passDepth, cornerSharpen, ClipperLib, cornerAngleDeg) {
    if (!closedPolys || !closedPolys.length) return [];
    const halfRad = (Math.max(10, Math.min(160, Number(vAngleDeg) || 90)) * 0.5) * Math.PI / 180;
    const tanHalf = Math.max(0.05, Math.tan(halfRad));
    const maxD = Math.max(0.1, Number(maxDepth) || 5.0);
    const stepD = Math.max(0.1, Number(passDepth) || maxD);
    const maxCornerAng = Math.max(20, Math.min(145, Number(cornerAngleDeg) || 100));
    const maxR = maxD * tanHalf;

    const polys = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let pi = 0; pi < closedPolys.length; pi++) {
      const p = closedPolys[pi];
      if (!p || p.length < 3) continue;
      polys.push(p);
      for (let k = 0; k < p.length; k++) {
        if (p[k][0] < minX) minX = p[k][0];
        if (p[k][1] < minY) minY = p[k][1];
        if (p[k][0] > maxX) maxX = p[k][0];
        if (p[k][1] > maxY) maxY = p[k][1];
      }
    }
    if (!polys.length) return [];

    function pointInEvenOdd(px, py) {
      let inside = false;
      for (let pi = 0; pi < polys.length; pi++) {
        const poly = polys[pi];
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const xi = poly[i][0], yi = poly[i][1];
          const xj = poly[j][0], yj = poly[j][1];
          if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-12) + xi)) {
            inside = !inside;
          }
        }
      }
      return inside;
    }

    function distToBoundary(px, py) {
      let best2 = Infinity;
      for (let pi = 0; pi < polys.length; pi++) {
        const poly = polys[pi];
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const ax = poly[j][0], ay = poly[j][1];
          const bx = poly[i][0], by = poly[i][1];
          const dx = bx - ax, dy = by - ay;
          const len2 = dx * dx + dy * dy;
          let t = len2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const cx = ax + t * dx - px, cy = ay + t * dy - py;
          const d2 = cx * cx + cy * cy;
          if (d2 < best2) best2 = d2;
        }
      }
      return Math.sqrt(best2);
    }

    // 1. Resample boundaries adaptively (preserving vertices & sharp corners)
    let totalPerim = 0;
    for (let pi = 0; pi < polys.length; pi++) totalPerim += polyLength(polys[pi], true);
    const targetStep = Math.max(0.3, Math.min(1.2, Math.max(maxR * 0.35, totalPerim / 750)));

    const pts = []; // { x, y, polyId, segIdx }
    const sharpCorners = []; // { x, y }
    const polyPtRanges = [];

    function walkChordPoint(poly, startIdx, dir, minArmLen) {
      const n = poly.length;
      let acc = 0;
      let cur = startIdx;
      for (let step = 0; step < n - 1; step++) {
        const nxt = (cur + dir + n) % n;
        acc += Math.hypot(poly[nxt][0] - poly[cur][0], poly[nxt][1] - poly[cur][1]);
        cur = nxt;
        if (acc >= minArmLen) break;
      }
      return poly[cur];
    }

    for (let pi = 0; pi < polys.length; pi++) {
      const poly = polys[pi];
      const startIdx = pts.length;
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const prev = poly[(i - 1 + n) % n];
        const curr = poly[i];
        const next = poly[(i + 1) % n];
        if (cornerSharpen !== false) {
          const ux = prev[0] - curr[0], uy = prev[1] - curr[1];
          const vx = next[0] - curr[0], vy = next[1] - curr[1];
          const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
          if (lu > 1e-4 && lv > 1e-4) {
            const cosA = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)));
            const angDeg = Math.acos(cosA) * 180 / Math.PI;
            if (angDeg < maxCornerAng) {
              const pBack = walkChordPoint(poly, i, -1, 0.6);
              const pFwd = walkChordPoint(poly, i, 1, 0.6);
              const bux = pBack[0] - curr[0], buy = pBack[1] - curr[1];
              const bvx = pFwd[0] - curr[0], bvy = pFwd[1] - curr[1];
              const blu = Math.hypot(bux, buy), blv = Math.hypot(bvx, bvy);
              const chordCos = (blu > 1e-4 && blv > 1e-4)
                ? Math.max(-1, Math.min(1, (bux * bvx + buy * bvy) / (blu * blv)))
                : cosA;
              const chordAng = Math.acos(chordCos) * 180 / Math.PI;
              if (chordAng < maxCornerAng) {
                const bx = ux / lu + vx / lv, by = uy / lu + vy / lv;
                const bl = Math.hypot(bx, by);
                if (bl > 1e-4) {
                  const probe = Math.min(0.25, Math.min(lu, lv) * 0.25);
                  if (pointInEvenOdd(curr[0] + (bx / bl) * probe, curr[1] + (by / bl) * probe)) {
                    sharpCorners.push({ x: curr[0], y: curr[1] });
                  }
                }
              }
            }
          }
        }
        const segLen = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
        const divs = Math.max(1, Math.min(80, Math.ceil(segLen / targetStep)));
        for (let s = 0; s < divs; s++) {
          const t = s / divs;
          pts.push({
            x: curr[0] + (next[0] - curr[0]) * t,
            y: curr[1] + (next[1] - curr[1]) * t,
            polyId: pi
          });
        }
      }
      polyPtRanges.push({ start: startIdx, count: pts.length - startIdx });
    }
    if (pts.length < 3) return [];

    function isBoundaryEdge(ia, ib) {
      if (ia >= pts.length || ib >= pts.length) return false;
      const pa = pts[ia], pb = pts[ib];
      if (pa.polyId !== pb.polyId) return false;
      const rg = polyPtRanges[pa.polyId];
      const d = Math.abs(ia - ib);
      return d === 1 || d === rg.count - 1;
    }

    // 2. Bowyer-Watson 2D Delaunay Triangulation
    const span = Math.max(maxX - minX, maxY - minY, 10);
    const midX = (minX + maxX) * 0.5, midY = (minY + maxY) * 0.5;
    const nPts = pts.length;
    const allPts = pts.slice();
    allPts.push({ x: midX - 20 * span, y: midY - 10 * span });
    allPts.push({ x: midX, y: midY + 20 * span });
    allPts.push({ x: midX + 20 * span, y: midY - 10 * span });

    function makeTri(a, b, c) {
      const ax = allPts[a].x, ay = allPts[a].y;
      const bx = allPts[b].x, by = allPts[b].y;
      const cx = allPts[c].x, cy = allPts[c].y;
      const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
      if (Math.abs(d) < 1e-12) return null;
      const a2 = ax * ax + ay * ay;
      const b2 = bx * bx + by * by;
      const c2 = cx * cx + cy * cy;
      const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
      const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
      const r2 = (ux - ax) * (ux - ax) + (uy - ay) * (uy - ay);
      return { a, b, c, cx: ux, cy: uy, r2 };
    }

    let tris = [makeTri(nPts, nPts + 1, nPts + 2)].filter(Boolean);
    for (let pi = 0; pi < nPts; pi++) {
      const p = allPts[pi];
      const bad = [];
      const good = [];
      for (let ti = 0; ti < tris.length; ti++) {
        const t = tris[ti];
        const dx = p.x - t.cx, dy = p.y - t.cy;
        if (dx * dx + dy * dy <= t.r2 + 1e-9) bad.push(t);
        else good.push(t);
      }
      const edgeMap = new Map();
      const addEdge = (u, v) => {
        const key = u < v ? (u + ',' + v) : (v + ',' + u);
        if (edgeMap.has(key)) edgeMap.delete(key);
        else edgeMap.set(key, [u, v]);
      };
      for (let bi = 0; bi < bad.length; bi++) {
        const t = bad[bi];
        addEdge(t.a, t.b);
        addEdge(t.b, t.c);
        addEdge(t.c, t.a);
      }
      tris = good;
      for (const [, e] of edgeMap) {
        const nt = makeTri(e[0], e[1], pi);
        if (nt) tris.push(nt);
      }
    }

    // 3. Extract internal circumcenters -> 3D Medial Axis nodes
    const nodes = []; // { x, y, z, r, adj: [] }
    const triToNode = new Map();
    const edgeOwners = new Map();
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti];
      if (t.a >= nPts || t.b >= nPts || t.c >= nPts) continue;
      if (!pointInEvenOdd(t.cx, t.cy)) continue;
      const r = distToBoundary(t.cx, t.cy);
      const depth = Math.min(maxD, r / tanHalf);
      if (depth < 0.01) continue;
      const nid = nodes.length;
      nodes.push({ x: t.cx, y: t.cy, z: -depth, r, adj: [] });
      triToNode.set(ti, nid);
      const edges = [[t.a, t.b], [t.b, t.c], [t.c, t.a]];
      for (let ei = 0; ei < 3; ei++) {
        const u = edges[ei][0], v = edges[ei][1];
        if (isBoundaryEdge(u, v)) continue;
        const key = u < v ? (u + ',' + v) : (v + ',' + u);
        if (!edgeOwners.has(key)) edgeOwners.set(key, [nid]);
        else edgeOwners.get(key).push(nid);
      }
    }

    const edgeUsed = new Set();
    const addGraphEdge = (u, v) => {
      if (u === v) return;
      const key = u < v ? (u + ',' + v) : (v + ',' + u);
      if (edgeUsed.has(key)) return;
      edgeUsed.add(key);
      nodes[u].adj.push(v);
      nodes[v].adj.push(u);
    };

    for (const [, list] of edgeOwners) {
      if (list.length === 2) {
        const na = nodes[list[0]], nb = nodes[list[1]];
        if (pointInEvenOdd((na.x + nb.x) * 0.5, (na.y + nb.y) * 0.5)) {
          addGraphEdge(list[0], list[1]);
        }
      }
    }

    // 3b. Prune redundant Voronoi boundary spurs whose V-cone is already covered by parent node
    for (let pass = 0; pass < 12; pass++) {
      let pruned = 0;
      for (let ni = 0; ni < nodes.length; ni++) {
        const u = nodes[ni];
        if (u.adj.length !== 1) continue;
        const vi = u.adj[0];
        const v = nodes[vi];
        if (v.adj.length < 2) continue;
        const d = Math.hypot(v.x - u.x, v.y - u.y);
        if (d + u.r <= v.r + 0.18) {
          u.adj.length = 0;
          v.adj = v.adj.filter(x => x !== ni);
          pruned++;
        }
      }
      if (!pruned) break;
    }

    // 4. 3D Corner Sharpening: connect sharp convex corners (Z=0) to nearest medial node
    const medNodeCount = nodes.length;
    if (cornerSharpen !== false && medNodeCount > 0) {
      const maxSearch2 = Math.pow(Math.max(maxR * 4, 25), 2);
      for (let ci = 0; ci < sharpCorners.length; ci++) {
        const sc = sharpCorners[ci];
        let bestNi = -1, bestD2 = maxSearch2;
        for (let ni = 0; ni < medNodeCount; ni++) {
          const nd = nodes[ni];
          if (nd.adj.length === 0) continue;
          const dx = nd.x - sc.x, dy = nd.y - sc.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2 && pointInEvenOdd((nd.x + sc.x) * 0.5, (nd.y + sc.y) * 0.5)) {
            bestD2 = d2;
            bestNi = ni;
          }
        }
        if (bestNi >= 0) {
          const cid = nodes.length;
          nodes.push({ x: sc.x, y: sc.y, z: 0, r: 0, adj: [] });
          addGraphEdge(cid, bestNi);
        }
      }
    }

    // 5. Trace connected 3D chains from Medial Axis graph
    const visitedEdges = new Set();
    const eKey = (u, v) => (u < v ? (u + ',' + v) : (v + ',' + u));
    const rawChains = [];

    function traceFrom(start) {
      for (let ai = 0; ai < nodes[start].adj.length; ai++) {
        const nxt = nodes[start].adj[ai];
        const k0 = eKey(start, nxt);
        if (visitedEdges.has(k0)) continue;
        visitedEdges.add(k0);
        const chain = [[nodes[start].x, nodes[start].y, nodes[start].z]];
        let prev = start, cur = nxt;
        chain.push([nodes[cur].x, nodes[cur].y, nodes[cur].z]);
        while (true) {
          const adj = nodes[cur].adj;
          let bestCand = -1;
          let bestDot = -2;
          const dxIn = nodes[cur].x - nodes[prev].x;
          const dyIn = nodes[cur].y - nodes[prev].y;
          const lenIn = Math.hypot(dxIn, dyIn) || 1;
          for (let j = 0; j < adj.length; j++) {
            const cand = adj[j];
            if (cand === prev) continue;
            if (visitedEdges.has(eKey(cur, cand))) continue;
            if (adj.length === 2) { bestCand = cand; break; }
            const dxOut = nodes[cand].x - nodes[cur].x;
            const dyOut = nodes[cand].y - nodes[cur].y;
            const lenOut = Math.hypot(dxOut, dyOut) || 1;
            const dot = (dxIn * dxOut + dyIn * dyOut) / (lenIn * lenOut);
            if (dot > bestDot) {
              bestDot = dot;
              bestCand = cand;
            }
          }
          if (bestCand < 0) break;
          visitedEdges.add(eKey(cur, bestCand));
          prev = cur;
          cur = bestCand;
          chain.push([nodes[cur].x, nodes[cur].y, nodes[cur].z]);
          if (cur === start) break;
        }
        if (chain.length >= 2) rawChains.push(chain);
      }
    }

    for (let ni = 0; ni < nodes.length; ni++) {
      if (nodes[ni].adj.length === 1) traceFrom(ni);
    }
    for (let ni = 0; ni < nodes.length; ni++) {
      if (nodes[ni].adj.length >= 3) traceFrom(ni);
    }
    for (let ni = 0; ni < nodes.length; ni++) {
      traceFrom(ni);
    }

    // 6. Flat-bottom clearing for wide regions (r > maxR) via ClipperLib
    if (ClipperLib) {
      const clipperPolys = polys.map(p => p.map(pt => ({ X: Math.round(pt[0] * CLIPPER_SCALE), Y: Math.round(pt[1] * CLIPPER_SCALE) })));
      const stepover = Math.max(0.25, maxR * 0.65);
      let curDist = maxR;
      for (let iter = 0; iter < 40; iter++) {
        const co = new ClipperLib.ClipperOffset(2, 0.25 * CLIPPER_SCALE);
        co.AddPaths(clipperPolys, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
        const sol = new ClipperLib.Paths();
        co.Execute(sol, -curDist * CLIPPER_SCALE);
        if (!sol || !sol.length) break;
        for (let si = 0; si < sol.length; si++) {
          const ring = sol[si];
          if (ring.length < 3) continue;
          const ch3 = ring.map(p => [p.X / CLIPPER_SCALE, p.Y / CLIPPER_SCALE, -maxD]);
          ch3.push([ch3[0][0], ch3[0][1], -maxD]);
          rawChains.push(ch3);
        }
        curDist += stepover;
      }
    }

    // 7. Apply multi-pass Z clamping (if passDepth < maxDepth) & nearest-neighbor chain sort
    const finalChains = [];
    const passes = Math.max(1, Math.ceil(maxD / stepD));
    for (let pIdx = 1; pIdx <= passes; pIdx++) {
      const passLimit = Math.min(maxD, pIdx * stepD);
      const prevLimit = (pIdx - 1) * stepD;
      const passChains = [];
      for (let ci = 0; ci < rawChains.length; ci++) {
        const ch = rawChains[ci];
        if (pIdx === 1) {
          passChains.push(ch.map(pt => [pt[0], pt[1], Math.max(-passLimit, pt[2])]));
          continue;
        }
        // For subsequent passes (pIdx > 1), only emit sub-segments that actually cut deeper than prevLimit
        let sub = [];
        for (let k = 0; k < ch.length - 1; k++) {
          const a = ch[k], b = ch[k + 1];
          const needsCut = (-a[2] > prevLimit + 1e-4) || (-b[2] > prevLimit + 1e-4);
          if (needsCut) {
            if (!sub.length) sub.push([a[0], a[1], Math.max(-passLimit, a[2])]);
            sub.push([b[0], b[1], Math.max(-passLimit, b[2])]);
          } else if (sub.length >= 2) {
            passChains.push(sub);
            sub = [];
          } else {
            sub = [];
          }
        }
        if (sub.length >= 2) passChains.push(sub);
      }
      // Nearest-neighbor ordering per pass
      let curX = 0, curY = 0;
      const used = new Uint8Array(passChains.length);
      for (let cnt = 0; cnt < passChains.length; cnt++) {
        let best = -1, bestRev = false, bestD2 = Infinity;
        for (let i = 0; i < passChains.length; i++) {
          if (used[i]) continue;
          const ch = passChains[i];
          const dStart = (ch[0][0] - curX) ** 2 + (ch[0][1] - curY) ** 2;
          const dEnd = (ch[ch.length - 1][0] - curX) ** 2 + (ch[ch.length - 1][1] - curY) ** 2;
          if (dStart < bestD2) { bestD2 = dStart; best = i; bestRev = false; }
          if (dEnd < bestD2) { bestD2 = dEnd; best = i; bestRev = true; }
        }
        if (best < 0) break;
        used[best] = 1;
        const chosenRaw = bestRev ? passChains[best].slice().reverse() : passChains[best];
        const chosen = [];
        for (let k = 0; k < chosenRaw.length; k++) {
          const p = chosenRaw[k];
          if (!chosen.length) {
            chosen.push(p);
          } else {
            const prev = chosen[chosen.length - 1];
            if (Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) > 1e-3) {
              chosen.push(p);
            }
          }
        }
        if (chosen.length >= 2) {
          const prevChain = finalChains.length ? finalChains[finalChains.length - 1] : null;
          const prevEnd = prevChain ? prevChain[prevChain.length - 1] : null;
          if (prevEnd && Math.hypot(chosen[0][0] - prevEnd[0], chosen[0][1] - prevEnd[1], chosen[0][2] - prevEnd[2]) < 0.05) {
            for (let k = 1; k < chosen.length; k++) prevChain.push(chosen[k]);
          } else {
            finalChains.push(chosen);
          }
          curX = chosen[chosen.length - 1][0];
          curY = chosen[chosen.length - 1][1];
        }
      }
    }
    function simplifyChain3D(ch, tol) {
      if (ch.length <= 2) return ch;
      const keep = new Uint8Array(ch.length);
      keep[0] = 1;
      keep[ch.length - 1] = 1;
      const stack = [[0, ch.length - 1]];
      while (stack.length) {
        const [s, e] = stack.pop();
        if (e - s <= 1) continue;
        const a = ch[s], b = ch[e];
        const vx = b[0] - a[0], vy = b[1] - a[1], vz = b[2] - a[2];
        const len2 = vx * vx + vy * vy + vz * vz;
        let maxD = 0, idx = -1;
        for (let i = s + 1; i < e; i++) {
          const p = ch[i];
          const wx = p[0] - a[0], wy = p[1] - a[1], wz = p[2] - a[2];
          let t = len2 > 1e-12 ? (wx * vx + wy * vy + wz * vz) / len2 : 0;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const dx = wx - t * vx, dy = wy - t * vy, dz = wz - t * vz;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d > maxD) { maxD = d; idx = i; }
        }
        if (maxD > tol && idx > s) {
          keep[idx] = 1;
          stack.push([s, idx], [idx, e]);
        }
      }
      const out = [];
      for (let i = 0; i < ch.length; i++) if (keep[i]) out.push(ch[i]);
      return out;
    }

    const filtered = (finalChains.length > 1)
      ? finalChains.filter(ch => {
          let len = 0;
          for (let k = 1; k < ch.length; k++) {
            len += Math.hypot(ch[k][0] - ch[k - 1][0], ch[k][1] - ch[k - 1][1]);
          }
          return len >= 0.4;
        })
      : finalChains;
    return filtered.map(ch => simplifyChain3D(ch, 0.03));
  }

  function generateEngraveScanlines(closedPolys, lineSpacing, bidirectional, clipBounds) {
    if (!closedPolys.length) return [];
    const step = resolveEngraveStepMm(lineSpacing);
    let minY = Infinity, maxY = -Infinity;
    for (const poly of closedPolys) {
      for (const p of poly) {
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    if (!Number.isFinite(minY) || maxY <= minY) return [];

    const hasClip = clipBounds && clipBounds.length > 0;
    const segments = [];
    let rowIdx = 0;
    // Offset slightly by 0.5*step so horizontal edges never cause degeneracy
    for (let y = minY + step * 0.5; y < maxY; y += step, rowIdx++) {
      const xs = [];
      for (let pi = 0; pi < closedPolys.length; pi++) {
        const poly = closedPolys[pi];
        const n = poly.length;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const p1 = poly[j], p2 = poly[i];
          if ((p1[1] <= y && p2[1] > y) || (p2[1] <= y && p1[1] > y)) {
            const x = p1[0] + ((y - p1[1]) / (p2[1] - p1[1])) * (p2[0] - p1[0]);
            xs.push(x);
          }
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);

      const rowSegs = [];
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x1 = xs[k], x2 = xs[k + 1];
        if (x2 - x1 < 0.03) continue;
        if (hasClip) {
          const mid = [(x1 + x2) * 0.5, y];
          if (!clipBounds.some(cb => pointInPoly(mid, cb))) continue;
        }
        rowSegs.push([[x1, y], [x2, y]]);
      }

      if (bidirectional && (rowIdx % 2 === 1)) {
        rowSegs.reverse();
        for (let s = 0; s < rowSegs.length; s++) {
          rowSegs[s] = [rowSegs[s][1], rowSegs[s][0]];
        }
      }
      for (let s = 0; s < rowSegs.length; s++) {
        segments.push(rowSegs[s]);
      }
    }
    return segments;
  }

  // ---- Containment Tree (No Spatial Hash for 100% Accuracy) ----------------
  function buildContainment(items) {
    // Only closed loops with non-trivial area participate in containment
    const closedIdx = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.closed && it.pts.length >= 3 && Math.abs(it.area) > 1e-4) {
        closedIdx.push(i);
      }
    }
    // Sort by ascending abs area so immediate smallest container is found cleanly
    closedIdx.sort((a, b) => Math.abs(items[a].area) - Math.abs(items[b].area));

    for (let a = 0; a < closedIdx.length; a++) {
      const childIdx = closedIdx[a];
      const child = items[childIdx];
      // Skip green non-gray guide lines from acting as holes, though gray-filled green CAN be a container!
      const probe = child.pts[0];
      let parentIdx = -1;
      for (let b = a + 1; b < closedIdx.length; b++) {
        const candIdx = closedIdx[b];
        const cand = items[candIdx];
        // A green guide without gray fill does NOT act as a cut container
        if (cand.op === 'guide' && !cand.isGrayContainer) continue;
        // Red mark / blue engrave loops do not invert inside/outside of cut paths
        if (cand.op === 'mark' && child.op !== 'mark') continue;
        if (cand.op === 'engrave' && child.op !== 'engrave') continue;
        // Quick AABB reject
        if (probe[0] < cand.bounds.minX - 1e-4 || probe[0] > cand.bounds.maxX + 1e-4 ||
            probe[1] < cand.bounds.minY - 1e-4 || probe[1] > cand.bounds.maxY + 1e-4) {
          continue;
        }
        if (pointInPoly(probe, cand.pts)) {
          parentIdx = candIdx;
          break;
        }
      }
      child.parent = parentIdx;
      if (parentIdx >= 0) {
        items[parentIdx].children.push(childIdx);
      }
    }

    // Compute nesting depth & whether inside a gray material container
    for (let i = 0; i < items.length; i++) {
      let depth = 0;
      let grayFlips = 0;
      let cur = items[i].parent;
      let guard = 0;
      while (cur >= 0 && guard < 64) {
        guard++;
        const par = items[cur];
        if (par.isGrayContainer) {
          grayFlips++;
        } else {
          depth++;
        }
        cur = par.parent;
      }
      items[i].depth = depth;
      items[i].grayFlips = grayFlips;
      // Odd depth = inside hole (cut inward); flipped by Yellow fill or odd Gray container!
      let inside = (depth % 2) === 1;
      if (items[i].isYellowFlip) inside = !inside;
      if (grayFlips % 2 === 1) inside = !inside;
      items[i].isInside = inside;
    }

    // Root ancestor (top-level part) id for each item — used by "finish per part" sorting
    for (let i = 0; i < items.length; i++) {
      let cur = i, guard = 0;
      while (items[cur].parent >= 0 && guard < 64) {
        guard++;
        cur = items[cur].parent;
      }
      items[i].rootId = items[cur].id;
    }
  }

  // ---- Smart Path Ordering (Safe Inside-Out + Weighted Nearest-Neighbor) ---
  function sortMachineOps(ops, sortCfg, jobCenter) {
    if (ops.length <= 1) return ops.slice();
    // Fast O(N log N) spatial-window ordering for huge jobs (>600 ops) so
    // 10k-84k line laser/CAD jobs sort in ~20ms instead of 35s+ O(N^2).
    if (ops.length > 600) {
      const cell = 25;
      const keyed = ops.map((op, i) => {
        const p = op.startPt || [0, 0];
        const gx = Math.floor(p[0] / cell);
        const gy = Math.floor(p[1] / cell);
        return { op, i, gx, gy, x: p[0], y: p[1] };
      });
      keyed.sort((a, b) => (a.gy - b.gy) || ((a.gy & 1) ? (b.gx - a.gx) : (a.gx - b.gx)) || (a.x - b.x));
      const out = [];
      const n = keyed.length;
      const used = new Uint8Array(n);
      let curX = 0, curY = 0;
      let head = 0;
      for (let step = 0; step < n; step++) {
        while (head < n && used[head]) head++;
        let bestIdx = head;
        let bestD2 = Infinity;
        const limit = Math.min(n, head + 48);
        for (let j = head; j < limit; j++) {
          if (used[j]) continue;
          const dx = keyed[j].x - curX;
          const dy = keyed[j].y - curY;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) { bestD2 = d2; bestIdx = j; }
        }
        used[bestIdx] = 1;
        const chosen = keyed[bestIdx].op;
        out.push(chosen);
        const ep = chosen.endPt || chosen.startPt || [curX, curY];
        curX = ep[0]; curY = ep[1];
      }
      return out;
    }
    const remaining = new Set(ops.map((_, i) => i));
    const ordered = [];
    let curX = 0, curY = 0;

    // Map sourceId -> set of op indices belonging to children that must finish first
    const bySource = new Map();
    ops.forEach((op, idx) => {
      if (!bySource.has(op.sourceId)) bySource.set(op.sourceId, []);
      bySource.get(op.sourceId).push(idx);
    });

    function hasUnfinishedChild(op) {
      if (!sortCfg.safeInsideOut || !op.childSourceIds || !op.childSourceIds.length) return false;
      for (const cid of op.childSourceIds) {
        const list = bySource.get(cid);
        if (!list) continue;
        for (const idx of list) {
          if (remaining.has(idx)) return true;
        }
      }
      return false;
    }

    // "Finish per part": once a part is started, finish all its ops before moving on
    const finishPerPart = !!sortCfg.finishPerPart;
    let currentPart = null;

    // Safe cut (safesort): rotate each finished closed contour so it exits at
    // the vertex closest to the next cut's start point. Keeps the connecting
    // rapid (G0) move short and inside the scrap web instead of striding across
    // already-separated small parts that may lift or snag the tool.
    const safeCut = !!sortCfg.safeCut;

    while (remaining.size > 0) {
      // If the locked part is fully done, release the lock so another part can start
      if (finishPerPart && currentPart != null) {
        let stillHasOps = false;
        for (const idx of remaining) {
          if (ops[idx].partId === currentPart) { stillHasOps = true; break; }
        }
        if (!stillHasOps) currentPart = null;
      }

      let bestIdx = -1;
      let bestScore = Infinity;

      for (const idx of remaining) {
        const op = ops[idx];
        if (hasUnfinishedChild(op)) continue;
        // Stay within the current part until it is completely finished
        if (finishPerPart && currentPart != null && op.partId !== currentPart) continue;

        const sx = op.startPt[0], sy = op.startPt[1];
        const dx = sx - curX;
        const dy = (sy - curY) * sortCfg.ySlowRatio;
        let score = Math.hypot(dx, dy);

        // User per-object weight from MiniKarya (positive = cut later)
        if (op.weight) score += op.weight;
        // X/Y directional weights
        if (sortCfg.xWeight) score += sx * sortCfg.xWeight;
        if (sortCfg.yWeight) score += sy * sortCfg.yWeight;
        // Size weight
        if (sortCfg.sizeWeight) score += op.perimeter * sortCfg.sizeWeight;
        // Center-out weight
        if (sortCfg.centerWeight && jobCenter) {
          const dc = Math.hypot(op.bounds.cx - jobCenter[0], op.bounds.cy - jobCenter[1]);
          score += dc * sortCfg.centerWeight;
        }
        // Subtle preference for deeper holes first even when not direct children
        if (sortCfg.safeInsideOut) score -= (op.depth || 0) * 12;

        if (score < bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }

      // Fallback if cyclic dependency somehow existed
      if (bestIdx < 0) {
        bestIdx = remaining.values().next().value;
      }

      remaining.delete(bestIdx);
      const chosen = ops[bestIdx];

      // Safe cut: rotate the previously committed CLOSED contour so its start/end
      // seam is the vertex closest to the upcoming contour's start point. Tab
      // intervals are arc-length based, so rotation does not misalign them.
      if (safeCut && ordered.length > 0) {
        const prev = ordered[ordered.length - 1];
        if (prev.closed && prev.pts.length >= 3 && chosen.startPt) {
          const n = prev.pts.length;
          let bestV = 0, bestD = Infinity;
          for (let v = 0; v < n; v++) {
            const d = dist2(prev.pts[v], chosen.startPt);
            if (d < bestD) { bestD = d; bestV = v; }
          }
          if (bestV > 0) {
            prev.pts = prev.pts.slice(bestV).concat(prev.pts.slice(0, bestV));
            prev.startPt = prev.pts[0];
            prev.endPt = prev.pts[0];
          }
        }
      }

      ordered.push(chosen);
      // Lock onto this part so the whole part is completed before the next one
      if (finishPerPart && currentPart == null) currentPart = chosen.partId;
      curX = chosen.endPt[0];
      curY = chosen.endPt[1];
    }

    return ordered;
  }

  // ---- GX Binary Compressor & Decoder (KaryaCNC gcodex.js v1 exact format) --
  const GX_VER = 1;
  const GX_XY_SCALE = 200;  // 0.005 mm resolution
  const GX_Z_SCALE = 10;    // 0.1 mm resolution
  const GX_E_SCALE = 50;
  const GX_F_SCALE = 2;
  const GX_XY_SIZE = 2;
  const GX_Z_SIZE = 1;
  const GX_E_SIZE = 1;
  const GX_XY_LIMIT = (1 << (8 * GX_XY_SIZE - 1)) - 2; // 32766
  const GX_Z_LIMIT = (1 << (8 * GX_Z_SIZE - 1)) - 2;   // 126
  const GX_E_LIMIT = (1 << (8 * GX_E_SIZE - 1)) - 2;   // 126

  function encodeGX(gcodeText) {
    const out = [];
    function write(val, bytes) {
      const v = Math.trunc(val);
      if (bytes > 0) out.push(v & 255);
      if (bytes > 1) out.push((v >> 8) & 255);
      if (bytes > 2) out.push((v >> 16) & 255);
      if (bytes > 3) out.push((v >> 24) & 255);
    }

    // Header: 'G', 'X', version (1)
    write(71, 1);
    write(88, 1);
    write(GX_VER, 1);

    let lx = 0, ly = 0, lz = 0, le = 0;
    let xsub = 0, ysub = 0, zsub = 0;
    let F0 = 50, F1 = 50, lF0 = 0, lF1 = 0;
    let isRel = 0;
    let lastG = 0;

    function writeLine(h, dx, dy, dz, f) {
      if (f > 0) h |= 1 << 3;
      if (dx !== 0) h |= 1 << 4;
      if (dy !== 0) h |= 1 << 5;
      if (dz !== 0) h |= 1 << 6;
      write(h, 1);
      if (f > 0) write(f, 1);
      if (dx !== 0) write(dx + GX_XY_LIMIT, GX_XY_SIZE);
      if (dy !== 0) write(dy + GX_XY_LIMIT, GX_XY_SIZE);
      if (dz !== 0) write(dz + GX_Z_LIMIT, GX_Z_SIZE);
    }

    const lines = String(gcodeText || '').split(/\r?\n/);
    for (let li = 0; li < lines.length; li++) {
      let g = lines[li].trim().toUpperCase();
      if (!g || g[0] === ';') continue;
      const semi = g.indexOf(';');
      if (semi >= 0) g = g.slice(0, semi).trim();
      if (!g) continue;

      // Parse words
      const gd = {};
      const gk = [];
      const re = /([MGXYZEFSTRIJKP])(-?\d*\.?\d+)/g;
      let m;
      while ((m = re.exec(g)) !== null) {
        const key = m[1];
        const val = parseFloat(m[2]);
        if (Number.isFinite(val)) {
          gd[key] = val;
          gk.push(key);
        }
      }
      if (!gk.length) continue;

      const has = (k) => gd[k] !== undefined;
      let is92 = false;
      if (has('G')) {
        if (gd.G === 90) { isRel = 0; continue; }
        if (gd.G === 91) { isRel = 1; continue; }
        if (gd.G === 92) is92 = true;
      }

      if (has('M')) {
        let h = 1;
        let s = has('S') ? Math.max(0, Math.min(255, Math.round(gd.S))) : 255;
        if (gd.M === 3) {
          h |= 0;
        } else if (gd.M === 5) {
          h |= 0;
          s = 0;
        } else if (gd.M === 109) {
          h |= 1 << 1;
        } else if (gd.M === 2 || gd.M === 30) {
          h |= 2 << 1;
        } else {
          continue;
        }
        h |= 1 << 3;
        if (has('X')) h |= 1 << 4;
        if (has('Y')) h |= 1 << 5;
        if (has('P')) h |= 1 << 7;
        write(h, 1);
        write(s, 1);
        if (has('X')) write(Math.round(gd.X * 0.01 * GX_XY_SCALE) + GX_XY_LIMIT, GX_XY_SIZE);
        if (has('Y')) write(Math.round(gd.Y * 0.01 * GX_XY_SCALE) + GX_XY_LIMIT, GX_XY_SIZE);
        if (has('P')) write(Math.max(0, Math.min(255, Math.round(gd.P * 0.01))), GX_E_SIZE);
        continue;
      }

      const G = has('G') ? gd.G : lastG;
      lastG = G;
      let h = 0;
      if (G === 0) h |= 0 << 1;
      else if (G === 1) h |= 1 << 1;
      else if (G === 28) h |= 2 << 1;
      else if (G === 92) { /* coordinate offset handled below */ }
      else continue;

      let F = 0;
      if (has('F') && !is92) {
        F = Math.max(1, Math.min(255, Math.round(gd.F / (GX_F_SCALE * 60))));
        if (G === 1) F1 = F;
        else F0 = F;
      }

      let dx = 0, dy = 0, dz = 0, de = 0;
      if (has('X')) {
        if (is92) {
          xsub = -lx + gd.X * GX_XY_SCALE;
        } else {
          let X = Math.round(gd.X * GX_XY_SCALE - xsub);
          if (isRel) X += lx;
          dx = X - lx;
          lx = X;
        }
      }
      if (has('Y')) {
        if (is92) {
          ysub = -ly + gd.Y * GX_XY_SCALE;
        } else {
          let Y = Math.round(gd.Y * GX_XY_SCALE - ysub);
          if (isRel) Y += ly;
          dy = Y - ly;
          ly = Y;
        }
      }
      if (has('Z')) {
        if (is92) {
          zsub = -lz + gd.Z * GX_Z_SCALE;
        } else {
          let Z = Math.round(gd.Z * GX_Z_SCALE - zsub);
          if (isRel) Z += lz;
          dz = Z - lz;
          lz = Z;
        }
      }
      if (is92) {
        if (!has('X') && !has('Y') && !has('Z')) { xsub = 0; ysub = 0; zsub = 0; }
        continue;
      }
      if (has('E')) {
        let E = Math.round(gd.E * GX_E_SCALE);
        if (isRel) E += le;
        de = E - le;
        le = E;
      }

      if (G === 28) {
        let gh = h;
        if (has('X')) gh |= 1 << 4;
        if (has('Y')) gh |= 1 << 5;
        if (has('Z')) gh |= 1 << 6;
        write(gh, 1);
        if (has('X')) write(Math.round(gd.X * GX_XY_SCALE) + GX_XY_LIMIT, GX_XY_SIZE);
        if (has('Y')) write(Math.round(gd.Y * GX_XY_SCALE) + GX_XY_LIMIT, GX_XY_SIZE);
        if (has('Z')) write(Math.round(gd.Z * GX_XY_SCALE) + GX_XY_LIMIT, GX_XY_SIZE);
        continue;
      }

      const chunks = Math.max(
        Math.ceil(Math.abs(dx) / GX_XY_LIMIT),
        Math.ceil(Math.abs(dy) / GX_XY_LIMIT),
        Math.ceil(Math.abs(dz) / GX_Z_LIMIT),
        Math.ceil(Math.abs(de) / GX_E_LIMIT)
      );
      if (chunks === 0) continue;

      const curF = G === 0 ? F0 : F1;
      const prevF = G === 0 ? lF0 : lF1;
      let emitF = curF !== prevF ? curF : 0;
      if (G === 0) lF0 = F0;
      else lF1 = F1;

      const stepX = Math.trunc(dx / chunks);
      const stepY = Math.trunc(dy / chunks);
      const stepZ = Math.trunc(dz / chunks);
      const remX = dx - stepX * (chunks - 1);
      const remY = dy - stepY * (chunks - 1);
      const remZ = dz - stepZ * (chunks - 1);

      for (let k = 1; k <= chunks; k++) {
        const wx = k === chunks ? remX : stepX;
        const wy = k === chunks ? remY : stepY;
        const wz = k === chunks ? remZ : stepZ;
        writeLine(h, wx, wy, wz, k === 1 ? emitF : 0);
      }
    }

    // End of file marker (M2)
    write(1 | (2 << 1), 1);
    return new Uint8Array(out);
  }

  function decodeGX(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (arr.length < 4 || arr[0] !== 71 || arr[1] !== 88) {
      throw new Error('Invalid GX binary header');
    }
    let pos = 3;
    function read(n) {
      if (pos + n > arr.length) return null;
      let v = 0;
      for (let i = 0; i < n; i++) v += arr[pos + i] << (8 * i);
      pos += n;
      return v;
    }
    let ax = 0, ay = 0, az = 0;
    const lines = [];
    while (pos < arr.length) {
      const h = read(1);
      if (h === null) break;
      if (h & 1) {
        const sub = (h >> 1) & 3;
        if (sub === 2) break; // M2 end
        const M = sub === 1 ? 109 : 3;
        let ln = 'M' + M;
        if (h & (1 << 3)) ln += ' S' + read(1);
        if (h & (1 << 4)) ln += ' X' + r2(((read(GX_XY_SIZE) - GX_XY_LIMIT) / GX_XY_SCALE) * 100);
        if (h & (1 << 5)) ln += ' Y' + r2(((read(GX_XY_SIZE) - GX_XY_LIMIT) / GX_XY_SCALE) * 100);
        if (h & (1 << 7)) ln += ' P' + (read(GX_E_SIZE) * 100);
        lines.push(ln);
      } else {
        const sub = (h >> 1) & 3;
        const G = sub === 0 ? 0 : sub === 1 ? 1 : sub === 2 ? 28 : 92;
        let ln = 'G' + G;
        if (h & (1 << 3)) ln += ' F' + (read(1) * GX_F_SCALE * 60);
        if (h & (1 << 4)) {
          ax += (read(GX_XY_SIZE) - GX_XY_LIMIT) / GX_XY_SCALE;
          ln += ' X' + r3(ax);
        }
        if (h & (1 << 5)) {
          ay += (read(GX_XY_SIZE) - GX_XY_LIMIT) / GX_XY_SCALE;
          ln += ' Y' + r3(ay);
        }
        if (h & (1 << 6)) {
          if (G === 28) {
            az = (read(GX_XY_SIZE) - GX_XY_LIMIT) / GX_XY_SCALE;
          } else {
            az += (read(GX_Z_SIZE) - GX_Z_LIMIT) / GX_Z_SCALE;
          }
          ln += ' Z' + r2(az);
        }
        lines.push(ln);
      }
    }
    return lines.join('\n');
  }

  // ---- Realistic Motion Planner & Move Parser (for Simulation + ETA) -------
  // Parses generated G-code line-by-line into exact motion moves with trapezoidal
  // acceleration time estimates and exact lineIndex synchronization.
  function parseGcodeToMoves(gcodeText, opts) {
    const accelXy = (opts && opts.accelXy) || 450;  // mm/s^2
    const accelZ = (opts && opts.accelZ) || 200;    // mm/s^2
    const lines = String(gcodeText || '').split(/\r?\n/);
    const moves = [];
    let x = 0, y = 0, z = 0;
    let f0 = 3000, f1 = 720; // mm/min
    let power = 0;
    let isRel = false;
    let curOp = 'cut';
    let cumTime = 0;
    let rapidMm = 0, cutMm = 0, pocketMm = 0, engraveMm = 0, markMm = 0, drillMm = 0, vcarveMm = 0;

    for (let li = 0; li < lines.length; li++) {
      const raw = lines[li].trim();
      if (!raw) continue;
      if (raw[0] === ';') {
        const lc = raw.toLowerCase();
        if (lc.indexOf('; op:') === 0) {
          curOp = lc.slice(5).trim().split(/\s+/)[0] || 'cut';
        }
        continue;
      }
      const upper = raw.split(';')[0].trim().toUpperCase();
      if (!upper) continue;

      const words = {};
      const re = /([GMXYZFPS])(-?\d*\.?\d+)/g;
      let m;
      while ((m = re.exec(upper)) !== null) {
        words[m[1]] = parseFloat(m[2]);
      }

      if (words.G === 90) { isRel = false; continue; }
      if (words.G === 91) { isRel = true; continue; }
      if (words.G === 4) {
        const dwell = words.P ? (words.P > 20 ? words.P / 1000 : words.P) : (words.S || 0);
        if (dwell > 0) cumTime += dwell;
        continue;
      }
      if (words.M === 3) {
        power = words.S !== undefined ? words.S : 255;
        continue;
      }
      if (words.M === 5) {
        power = 0;
        continue;
      }

      const gCode = words.G;
      if (gCode !== 0 && gCode !== 1 && words.X === undefined && words.Y === undefined && words.Z === undefined) {
        continue;
      }
      const isRapid = gCode === 0;
      if (words.F !== undefined && words.F > 0) {
        if (isRapid) f0 = words.F;
        else f1 = words.F;
      }

      const nx = words.X !== undefined ? (isRel ? x + words.X : words.X) : x;
      const ny = words.Y !== undefined ? (isRel ? y + words.Y : words.Y) : y;
      const nz = words.Z !== undefined ? (isRel ? z + words.Z : words.Z) : z;

      const dx = nx - x, dy = ny - y, dz = nz - z;
      const distXy = Math.hypot(dx, dy);
      const dist3 = Math.hypot(distXy, dz);
      if (dist3 > 1e-6) {
        const feedMmMin = isRapid ? f0 : f1;
        const vMax = Math.max(0.5, feedMmMin / 60); // mm/s
        const acc = distXy > 1e-4 ? accelXy : accelZ;
        // Trapezoidal / triangular velocity profile time
        const dAccel = (vMax * vMax) / acc;
        let dur;
        if (dist3 >= dAccel) {
          dur = (2 * vMax / acc) + ((dist3 - dAccel) / vMax);
        } else {
          dur = 2 * Math.sqrt(dist3 / acc);
        }
        const opType = isRapid ? 'rapid' : curOp;
        if (isRapid) rapidMm += dist3;
        else if (curOp === 'pocket') pocketMm += dist3;
        else if (curOp === 'vcarve') vcarveMm += dist3;
        else if (curOp === 'engrave') engraveMm += dist3;
        else if (curOp === 'mark') markMm += dist3;
        else if (curOp === 'drill') drillMm += dist3;
        else cutMm += dist3; // cut, cut_in, cut_out

        cumTime += dur;
        moves.push({
          type: opType,
          isRapid,
          x1: x, y1: y, z1: z,
          x2: nx, y2: ny, z2: nz,
          feed: Math.round(feedMmMin),
          power: isRapid ? 0 : power,
          lineIndex: li,
          dist: dist3,
          durationSec: dur,
          cumTimeSec: cumTime
        });
      }
      x = nx; y = ny; z = nz;
    }

    return {
      moves,
      totalTimeSec: cumTime,
      rapidMm,
      cutMm,
      pocketMm,
      vcarveMm,
      engraveMm,
      markMm,
      drillMm
    };
  }

  // ---- Main CAM Pipeline: generate(jobJson, paramsJson, opts) --------------
  function generate(jobJson, paramsJson, opts) {
    const params = normalizeParams(paramsJson);
    const ClipperLib = resolveClipper(opts);
    const warnings = [];
    const isLaser = params.machine.mode === 'laser';

    const rawPaths = (jobJson && Array.isArray(jobJson.paths)) ? jobJson.paths : [];
    const rawImages = (jobJson && Array.isArray(jobJson.images)) ? jobJson.images : [];

    if (!rawPaths.length && !rawImages.length) {
      return {
        gcode: '',
        engraveGcode: '',
        combinedGcode: '',
        gxBytes: new Uint8Array([71, 88, 1, 5]),
        moves: [],
        sourceOverlay: [],
        markers: { tabs: [], dogbones: [], drills: [], starts: [] },
        stats: {
          bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
          cutBbox: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
          cutMm: 0, pocketMm: 0, vcarveMm: 0, engraveMm: 0, markMm: 0, drillMm: 0, rapidMm: 0,
          totalTimeSec: 0, lineCount: 0, rawBytes: 0, gxBytesLen: 4,
          pathCountsByOp: { cut: 0, pocket: 0, vcarve: 0, engrave: 0, drill: 0, mark: 0 }
        },
        warnings: ['No vector paths in job JSON.'],
        params
      };
    }

    // 1. Ingest & classify raw paths
    const manualCutTabs = [];
    const startTabs = [];
    const engraveBoundsRaw = [];
    const centerOrigins = [];
    const geomItems = [];

    for (let i = 0; i < rawPaths.length; i++) {
      const rp = rawPaths[i];
      if (!rp || !Array.isArray(rp.pts) || rp.pts.length < 2) continue;
      const color = normHex(rp.color, '#000000');
      const fill = rp.fill || 'none';
      const op = classifyStroke(color);

      // Determine closedness
      let closed;
      if (rp.closed !== undefined) {
        closed = !!rp.closed;
      } else {
        const a = rp.pts[0], b = rp.pts[rp.pts.length - 1];
        closed = rp.pts.length > 2 && dist2(a, b) < 0.01;
      }

      const pts = cleanPolyline(rp.pts, closed);
      if (pts.length < (closed ? 3 : 2)) continue;

      if (op === 'cuttab') {
        if (pts.length >= 2) manualCutTabs.push([pts[0], pts[pts.length - 1]]);
        continue;
      }
      if (op === 'startpoint') {
        if (pts.length === 2 && !closed) {
          startTabs.push([pts[0], pts[1]]);
        } else {
          const b = polyBounds(pts);
          centerOrigins.push([b.cx, b.cy]);
        }
        continue;
      }
      if (op === 'engravebound') {
        if (closed && pts.length >= 3) engraveBoundsRaw.push(pts);
        continue;
      }

      // Per-path depth override: explicit p.depth takes precedence, else CNC green-channel encoding
      let depthOverride = 0;
      if (typeof rp.depth === 'number' && Number.isFinite(rp.depth) && rp.depth > 0) {
        depthOverride = rp.depth;
      } else if (!isLaser && op !== 'guide' && op !== 'engrave') {
        const [, gCh] = parseRgb(color);
        if (gCh > 0) depthOverride = gCh * 0.1;
      }

      const weight = (typeof rp.weight === 'number' && Number.isFinite(rp.weight)) ? rp.weight : 0;

      geomItems.push({
        id: i,
        op,
        color,
        fill,
        isYellowFlip: isYellowFill(fill),
        isGrayContainer: isGrayFill(fill),
        closed,
        pts,
        depthOverride,
        weight,
        parent: -1,
        children: [],
        depth: 0,
        isInside: false
      });
    }

    const machinableItems = geomItems.filter(it => it.op !== 'guide');
    if (!machinableItems.length) {
      warnings.push('No machinable geometry found (green guides are never converted to G-code).');
    }

    // 2. Stock bounding box — INCLUDES green material/guide boxes: they define the
    // physical sheet, so machine origin 0,0 sits at the stock corner and the job
    // size is the full stock. Green never generates G-code, but it must anchor the
    // coordinate system, otherwise cuts are offset from where the machine was
    // zeroed. A separate machinable bbox is kept for billing (calculatePricing).
    const bboxItems = geomItems;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const it of bboxItems) {
      for (const p of it.pts) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    const imageCornersOf = (im) => {
      const x = Number(im.x) || 0, y = Number(im.y) || 0;
      const ax = isFinite(Number(im.ax)) ? Number(im.ax) : (Number(im.w) || 0);
      const ay = isFinite(Number(im.ay)) ? Number(im.ay) : 0;
      const bx = isFinite(Number(im.bx)) ? Number(im.bx) : 0;
      const by = isFinite(Number(im.by)) ? Number(im.by) : (Number(im.h) || 0);
      return [[x, y], [x + ax, y + ay], [x + bx, y + by], [x + ax + bx, y + ay + by]];
    };
    const effectiveImageBounds = (im) => {
      let ix0 = Infinity, iy0 = Infinity, ix1 = -Infinity, iy1 = -Infinity;
      for (const p of imageCornersOf(im)) {
        if (p[0] < ix0) ix0 = p[0];
        if (p[0] > ix1) ix1 = p[0];
        if (p[1] < iy0) iy0 = p[1];
        if (p[1] > iy1) iy1 = p[1];
      }
      if (!engraveBoundsRaw.length) return [[ix0, iy0], [ix1, iy1]];
      let ex0 = Infinity, ey0 = Infinity, ex1 = -Infinity, ey1 = -Infinity;
      for (const poly of engraveBoundsRaw) {
        for (const p of poly) {
          if (p[0] < ex0) ex0 = p[0];
          if (p[0] > ex1) ex1 = p[0];
          if (p[1] < ey0) ey0 = p[1];
          if (p[1] > ey1) ey1 = p[1];
        }
      }
      const cx0 = Math.max(ix0, ex0), cy0 = Math.max(iy0, ey0);
      const cx1 = Math.min(ix1, ex1), cy1 = Math.min(iy1, ey1);
      return (cx0 < cx1 && cy0 < cy1) ? [[cx0, cy0], [cx1, cy1]] : [];
    };
    for (const im of rawImages) {
      for (const p of effectiveImageBounds(im)) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 0; maxY = 0; }
    const jobW = maxX - minX;
    const jobH = maxY - minY;

    // Machinable-only bbox (excludes green guides) for billable area / margins.
    let cutMinX = Infinity, cutMinY = Infinity, cutMaxX = -Infinity, cutMaxY = -Infinity;
    for (const it of machinableItems) {
      for (const p of it.pts) {
        if (p[0] < cutMinX) cutMinX = p[0];
        if (p[0] > cutMaxX) cutMaxX = p[0];
        if (p[1] < cutMinY) cutMinY = p[1];
        if (p[1] > cutMaxY) cutMaxY = p[1];
      }
    }
    for (const im of rawImages) {
      for (const p of effectiveImageBounds(im)) {
        if (p[0] < cutMinX) cutMinX = p[0];
        if (p[0] > cutMaxX) cutMaxX = p[0];
        if (p[1] < cutMinY) cutMinY = p[1];
        if (p[1] > cutMaxY) cutMaxY = p[1];
      }
    }
    if (!Number.isFinite(cutMinX)) { cutMinX = 0; cutMinY = 0; cutMaxX = 0; cutMaxY = 0; }

    // Optional Teal custom origin (>2-pt teal shape shifts 0,0 to its center)
    let originX = minX;
    let originY = minY;
    if (centerOrigins.length > 0) {
      let sx = 0, sy = 0;
      for (const c of centerOrigins) { sx += c[0]; sy += c[1]; }
      originX = sx / centerOrigins.length;
      originY = sy / centerOrigins.length;
    }

    function xformPt(pt) {
      let x = pt[0] - originX;
      let y = pt[1] - originY;
      if (params.machine.flipX) {
        x = (maxX - originX) - (x - (minX - originX));
      }
      return [x, y];
    }

    for (const it of geomItems) {
      it.pts = it.pts.map(xformPt);
      it.bounds = polyBounds(it.pts);
      it.area = it.closed ? signedArea(it.pts) : 0;
      it.perimeter = polyLength(it.pts, it.closed);
    }
    const normCutTabs = manualCutTabs.map(seg => [xformPt(seg[0]), xformPt(seg[1])]);
    const normStartTabs = startTabs.map(seg => [xformPt(seg[0]), xformPt(seg[1])]);
    const normEngraveBounds = engraveBoundsRaw.map(poly => poly.map(xformPt));

    // Build sourceOverlay (exact normalized vectors matching G-code coordinates)
    const sourceOverlay = geomItems.map(it => ({
      id: it.id,
      op: it.op,
      color: it.color,
      fill: it.fill,
      closed: it.closed,
      pts: it.pts
    }));
    for (const seg of normCutTabs) {
      sourceOverlay.push({ id: -1, op: 'cuttab', color: '#800000', fill: 'none', closed: false, pts: seg });
    }
    for (const seg of normStartTabs) {
      sourceOverlay.push({ id: -2, op: 'startpoint', color: '#008080', fill: 'none', closed: false, pts: seg });
    }

    // 3. Build Containment Tree (exact parent-child inside/outside detection)
    const noHierarchy = !!(jobJson && jobJson.noHierarchy);
    if (!noHierarchy) buildContainment(geomItems);

    const toolRadius = noHierarchy ? 0 : (params.machine.toolDiameter * 0.5);
    if (toolRadius > 0 && !ClipperLib) {
      warnings.push('ClipperLib unavailable — offset & pocket compensation skipped.');
    }

    const markers = {
      tabs: [],
      dogbones: [],
      drills: [],
      starts: normStartTabs.map(s => ({ x: (s[0][0] + s[1][0]) * 0.5, y: (s[0][1] + s[1][1]) * 0.5 }))
    };

    const pathCountsByOp = { cut: 0, pocket: 0, vcarve: 0, engrave: 0, drill: 0, mark: 0 };
    const machineOps = [];      // Cut, Pocket, Drill, Mark
    const blueClosedPolys = []; // Collected together for even-odd scanline engrave
    const blueOutlineItems = [];
    const blueOpenItems = [];
    const vcarveClosedItems = []; // Collected with hierarchy for per-letter/part V-Carve
    const vcarveOpenItems = [];

    // 4. Generate Compensated Geometry per Operation
    for (let i = 0; i < geomItems.length; i++) {
      const it = geomItems[i];
      const childIds = it.children.map(ci => geomItems[ci].id);

      // GREEN (#00ff00): Material / construction guide — NEVER converted to G-code
      if (it.op === 'guide') continue;

      // ---- CYAN (#00ffff): V-Carve ----
      if (it.op === 'vcarve') {
        pathCountsByOp.vcarve++;
        if (it.closed) {
          vcarveClosedItems.push(it);
        } else {
          vcarveOpenItems.push(it);
        }
        continue;
      }

      // ---- BLUE: Engrave ----
      if (it.op === 'engrave') {
        pathCountsByOp.engrave++;
        if (it.closed) {
          blueClosedPolys.push(it.pts);
          if (params.engrave.outlinePass) blueOutlineItems.push(it);
        } else {
          blueOpenItems.push(it);
        }
        continue;
      }

      // ---- RED (#ff0000): Mark / Score (same pipeline as Black Cut, own power/feed/depth/repeat) ----
      if (it.op === 'mark' && !params.mark.enabled) continue;

      // ---- AUTO-DRILL: small closed Black Cut loops ONLY -> center peck drill ----
      const isSmallAutoDrill = it.op === 'cut' && it.closed && params.drill.autoConvert &&
        params.drill.maxLength > 0 && it.perimeter <= params.drill.maxLength && it.children.length === 0;

      if (isSmallAutoDrill) {
        pathCountsByOp.drill++;
        const cx = it.bounds.cx, cy = it.bounds.cy;
        markers.drills.push({ x: cx, y: cy, r: Math.max(0.6, Math.min(it.bounds.w, it.bounds.h) * 0.5) });
        machineOps.push({
          op: 'drill',
          sourceId: it.id,
          childSourceIds: childIds,
          partId: it.rootId,
          depth: it.depth,
          weight: it.weight,
          closed: false,
          isInside: true,
          pts: [[cx, cy]],
          tabs: [],
          targetDepth: it.depthOverride > 0 ? it.depthOverride : params.drill.depth,
          feed: params.drill.feed,
          powerPct: params.drill.powerPct,
          repeat: 1,
          bounds: it.bounds,
          perimeter: it.perimeter,
          startPt: [cx, cy],
          endPt: [cx, cy]
        });
        continue;
      }

      // ---- PURPLE: Pocket ----
      if (it.op === 'pocket') {
        if (!it.closed) {
          warnings.push('Skipped open purple path (pocket requires a closed loop).');
          continue;
        }
        // Even-odd compound path rule: odd-depth purple loops are holes/islands inside
        // an enclosing purple pocket (already subtracted via holePolys), not pockets themselves.
        let pocketAncestors = 0;
        let pIdxWalk = it.parent;
        while (pIdxWalk >= 0 && geomItems[pIdxWalk]) {
          if (geomItems[pIdxWalk].op === 'pocket' && geomItems[pIdxWalk].closed) pocketAncestors++;
          pIdxWalk = geomItems[pIdxWalk].parent;
        }
        if (pocketAncestors % 2 === 1) continue;

        pathCountsByOp.pocket++;
        const pocketDia = Math.max(0.2, params.machine.toolDiameter || 1.0);
        const holePolys = it.children
          .map(ci => geomItems[ci])
          .filter(ch => ch && ch.closed)
          .map(ch => ch.pts);
        const strat = params.pocket.strategy === 'adaptive' ? 'adaptive' : 'wave';
        const ringObjs = strat === 'wave'
          ? generateWavePocketPaths(it.pts, holePolys, pocketDia, params.pocket.stepoverPct, !!params.pocket.climb, ClipperLib)
          : generateAdaptivePocketPaths(it.pts, holePolys, pocketDia, params.pocket.stepoverPct, params.pocket.spiralIn, ClipperLib);
        const pDepth = it.depthOverride > 0 ? it.depthOverride : params.pocket.depth;
        const pStep = Math.max(0.1, params.pocket.passDepth || pDepth);
        const pPasses = isLaser ? 1 : Math.max(1, Math.ceil(pDepth / pStep));
        const orderedRings = ringObjs.map(ro => ({
          pts: ro.closed === false ? ro.pts : orientLoop(ro.pts, true, !!params.pocket.climb),
          closed: ro.closed !== false,
          isSlot: !!ro.isSlot
        }));
        if (orderedRings.length) {
          machineOps.push({
            op: 'pocket',
            strategy: strat,
            sourceId: it.id,
            childSourceIds: childIds,
            partId: it.rootId,
            depth: it.depth,
            weight: it.weight,
            closed: true,
            pts: it.pts,
            holePolys,
            rings: orderedRings,
            pocketDia,
            tabs: [],
            targetDepth: pDepth,
            passDepth: pStep,
            feed: params.pocket.feed,
            powerPct: params.pocket.powerPct,
            repeat: pPasses,
            bounds: it.bounds,
            perimeter: it.perimeter,
            startPt: orderedRings[0].pts[0],
            endPt: orderedRings[0].pts[0]
          });
        }
        continue;
      }

      // ---- BLACK (Cut) & RED (Mark/Score): Identical Offset, Orientation, Dogbone, Finish & Tabs ----
      const isMark = it.op === 'mark';
      if (isMark) pathCountsByOp.mark++;
      else pathCountsByOp.cut++;

      const opName = isMark ? 'mark' : 'cut';
      const cutDepth = it.depthOverride > 0 ? it.depthOverride : (isMark ? params.mark.depth : params.cut.zDown);
      const cutPasses = isMark ? (params.mark.repeat || 1) : params.cut.repeat;
      const baseOpFeed = isMark ? params.mark.feed : params.cut.feed;
      const opPowerPct = isMark ? params.mark.powerPct : params.cut.powerPct;

      if (!it.closed) {
        let openFeed = baseOpFeed;
        if (params.cut.useSlowSmall && it.perimeter < params.cut.slowSmallLen) {
          openFeed = Math.max(0.5, openFeed * params.cut.slowSmallFactor);
        }
        machineOps.push({
          op: opName,
          sourceId: it.id,
          childSourceIds: childIds,
          partId: it.rootId,
          depth: it.depth,
          weight: it.weight,
          closed: false,
          isInside: false,
          pts: it.pts,
          tabs: [],
          targetDepth: cutDepth,
          feed: openFeed,
          powerPct: opPowerPct,
          repeat: cutPasses,
          bounds: it.bounds,
          perimeter: it.perimeter,
          startPt: it.pts[0],
          endPt: it.pts[it.pts.length - 1]
        });
        continue;
      }

      // Offset direction: inside hole -> inward (-r), outside contour -> outward (+r)
      const dirSign = it.isInside ? -1 : 1;
      const finishOff = (!isLaser && params.cut.useFinish && params.cut.finishAllowance > 0)
        ? params.cut.finishAllowance
        : 0;

      const passConfigs = [];
      if (finishOff > 0) {
        passConfigs.push({ delta: dirSign * (toolRadius + finishOff), isFinish: false });
        passConfigs.push({ delta: dirSign * toolRadius, isFinish: true });
      } else {
        passConfigs.push({ delta: dirSign * toolRadius, isFinish: false });
      }

      for (const pc of passConfigs) {
        const compPolys = Math.abs(pc.delta) > 1e-5
          ? offsetClosedPoly(it.pts, pc.delta, ClipperLib)
          : [it.pts.slice()];

        for (let poly of compPolys) {
          poly = orientLoop(poly, it.isInside, params.cut.climb);
          poly = rotateContourStart(poly, true, normStartTabs);
          if (!isLaser && params.dogbone.mode !== 'none' && toolRadius > 0.05) {
            poly = applyDogbone(poly, true, it.isInside, toolRadius, params.dogbone, markers.dogbones);
          }

          // Compute Cutting Tabs (applies to BOTH Router CNC AND Laser!)
          const tabIntervals = pc.isFinish
            ? []
            : computeTabsForContour(poly, true, it.isInside, params.tabs, normCutTabs);

          if (tabIntervals.length) {
            const runs = splitContourByTabs(poly, true, tabIntervals);
            for (const run of runs) {
              if (run.isTab && run.pts.length >= 2) {
                const a = run.pts[0], b = run.pts[run.pts.length - 1];
                markers.tabs.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], mode: params.machine.mode });
              }
            }
          }

          const pb = polyBounds(poly);
          const perim = polyLength(poly, true);
          let effFeed = baseOpFeed;
          if (params.cut.useSlowSmall && perim < params.cut.slowSmallLen) {
            effFeed = Math.max(0.5, effFeed * params.cut.slowSmallFactor);
          }

          machineOps.push({
            op: opName,
            sourceId: it.id,
            childSourceIds: childIds,
            partId: it.rootId,
            depth: it.depth,
            weight: it.weight + (pc.isFinish ? 0.5 : 0),
            closed: true,
            isInside: !!it.isInside,
            pts: poly,
            tabs: tabIntervals,
            targetDepth: cutDepth,
            feed: effFeed,
            powerPct: opPowerPct,
            repeat: pc.isFinish ? 1 : cutPasses,
            bounds: pb,
            perimeter: perim,
            startPt: poly[0],
            endPt: poly[0]
          });
        }
      }
    }

    // 5. Sort machine operations: ALWAYS finish Mark (#ff0000) before Cut/Pocket/Drill (#000000/#800080)
    const jobCenter = [
      (minX - originX) + jobW * 0.5,
      (minY - originY) + jobH * 0.5
    ];
    const markOps = machineOps.filter(o => o.op === 'mark');
    const pocketOps = machineOps.filter(o => o.op === 'pocket');
    const cutOps = machineOps.filter(o => o.op !== 'mark' && o.op !== 'pocket');
    const sortedOps = sortMachineOps(markOps, params.sort, jobCenter)
      .concat(sortMachineOps(pocketOps, params.sort, jobCenter))
      .concat(sortMachineOps(cutOps, params.sort, jobCenter));

    // 6. Emit Cut/Pocket/Drill/Mark G-code
    const cutLines = [];
    const travF = Math.round(params.cut.travel * 60);
    const safeZ = params.machine.safeZ;

    function powerS(pct) {
      return Math.max(0, Math.min(255, Math.round((pct / 100) * 255)));
    }

    let activeLaserS = -1;
    function emitToolUp(linesArr) {
      if (!isLaser) {
        const tpl = (params.machine.toolUpGcode || '').trim();
        if (tpl) {
          linesArr.push(tpl.replace(/=safez/gi, r2(safeZ)));
        } else {
          linesArr.push('G0 F' + travF + ' Z' + r2(safeZ));
        }
      }
    }

    function emitToolDown(linesArr, zVal, sVal) {
      if (isLaser) {
        if (sVal !== activeLaserS) {
          linesArr.push('M3 S' + sVal);
          activeLaserS = sVal;
        }
      } else {
        const tpl = (params.machine.toolDownGcode || '').trim();
        if (tpl) {
          linesArr.push(tpl.replace(/=cncz/gi, r2(zVal)));
        } else {
          linesArr.push('G1 F700 Z' + r2(zVal));
        }
      }
      if (params.cut.dwellSec > 0) {
        linesArr.push('G4 P' + Math.round(params.cut.dwellSec * 1000));
      }
    }

    let activeCncS = isLaser ? -1 : powerS(params.cut.powerPct);
    if (!isLaser && sortedOps.length) {
      cutLines.push('M3 S' + activeCncS);
      emitToolUp(cutLines);
    }

    for (let oi = 0; oi < sortedOps.length; oi++) {
      const op = sortedOps[oi];
      let opTag = op.op;
      if (op.op === 'cut' && op.closed) {
        opTag = op.isInside ? 'cut_in' : 'cut_out';
      } else if (op.op === 'mark' && op.closed) {
        opTag = 'mark ' + (op.isInside ? '(in)' : '(out)');
      }
      cutLines.push('; op:' + opTag);

      const sVal = powerS(op.powerPct);
      const baseFeed = Math.round(op.feed * 60);
      if (!isLaser && sVal !== activeCncS) {
        cutLines.push('M3 S' + sVal);
        activeCncS = sVal;
      }

      // ---- OPTIMAL POCKET CLEARING CYCLE (Stay-down stepover + Multi-pass) ----
      if (op.op === 'pocket') {
        const rings = op.rings || [];
        const passes = Math.max(1, op.repeat || 1);
        const totalDepth = Math.max(0, op.targetDepth || 0);
        const stepD = Math.max(0.1, op.passDepth || totalDepth || 1);
        const maxStayDist = Math.max(1.0, (op.pocketDia || 2) * 3.5);

        const segInsidePocket = (ax, ay, bx, by) => {
          for (let f = 0.25; f <= 0.75; f += 0.25) {
            if (!pointInPocketRegion(ax + (bx - ax) * f, ay + (by - ay) * f)) return false;
          }
          return true;
        };

        const pointInPocketRegion = (px, py) => {
          if (!pointInPoly([px, py], op.pts)) return false;
          if (op.holePolys && op.holePolys.length) {
            for (let hi = 0; hi < op.holePolys.length; hi++) {
              if (pointInPoly([px, py], op.holePolys[hi])) return false;
            }
          }
          return true;
        };

        for (let pIdx = 1; pIdx <= passes; pIdx++) {
          const prevZ = isLaser ? 0 : -Math.min(totalDepth, (pIdx - 1) * stepD);
          const passZ = isLaser ? 0 : -Math.min(totalDepth, pIdx * stepD);
          let curPos = null;
          let toolDown = false;
          for (let ri = 0; ri < rings.length; ri++) {
            const ringObj = rings[ri];
            const ring = ringObj && ringObj.pts ? ringObj.pts : ringObj;
            const isClosedRing = !ringObj || ringObj.closed !== false;
            if (!ring || ring.length < 2) continue;
            let rot = ring;
            if (isClosedRing && curPos) {
              let startIdx = 0;
              let bestD2 = Infinity;
              for (let k = 0; k < ring.length; k++) {
                const dx = ring[k][0] - curPos[0], dy = ring[k][1] - curPos[1];
                const d2 = dx * dx + dy * dy;
                if (d2 < bestD2) { bestD2 = d2; startIdx = k; }
              }
              rot = startIdx === 0 ? ring : ring.slice(startIdx).concat(ring.slice(0, startIdx));
            } else if (!isClosedRing && curPos) {
              const dStart = (ring[0][0] - curPos[0]) ** 2 + (ring[0][1] - curPos[1]) ** 2;
              const dEnd = (ring[ring.length - 1][0] - curPos[0]) ** 2 + (ring[ring.length - 1][1] - curPos[1]) ** 2;
              if (dEnd < dStart) rot = ring.slice().reverse();
            }
            const sPt = rot[0];
            const ePt = isClosedRing ? sPt : rot[rot.length - 1];
            const gap = curPos ? Math.hypot(sPt[0] - curPos[0], sPt[1] - curPos[1]) : Infinity;
            const canStayDown = !isLaser && toolDown && curPos && gap <= maxStayDist &&
              segInsidePocket(curPos[0], curPos[1], sPt[0], sPt[1]);

            // Heavy full-width slot rings use 2 half-depth sub-passes
            const slotSubDepths = (!isLaser && ringObj && ringObj.isSlot && (prevZ - passZ) > 0.25)
              ? [(prevZ + passZ) * 0.5, passZ]
              : [passZ];

            for (let si = 0; si < slotSubDepths.length; si++) {
              const targetZ = slotSubDepths[si];
              if (si === 0 && canStayDown) {
                cutLines.push('G1 F' + baseFeed + ' X' + r3(sPt[0]) + ' Y' + r3(sPt[1]));
                if (Math.abs(targetZ - passZ) > 1e-3) {
                  cutLines.push('G1 F' + Math.round(baseFeed * 0.75) + ' Z' + r2(targetZ));
                }
              } else if (si > 0) {
                const nPt = rot[1];
                const segL = Math.hypot(nPt[0] - sPt[0], nPt[1] - sPt[1]);
                const rampL = Math.min(segL, Math.max(2, (op.pocketDia || 3) * 2));
                const tRamp = segL > 1e-4 ? (rampL / segL) : 0;
                const rx = sPt[0] + (nPt[0] - sPt[0]) * tRamp;
                const ry = sPt[1] + (nPt[1] - sPt[1]) * tRamp;
                cutLines.push('G1 F' + Math.round(baseFeed * 0.75) + ' X' + r3(rx) + ' Y' + r3(ry) + ' Z' + r2(targetZ));
                cutLines.push('G1 F' + baseFeed + ' X' + r3(sPt[0]) + ' Y' + r3(sPt[1]));
              } else {
                emitToolUp(cutLines);
                cutLines.push('G0 F' + travF + ' X' + r3(sPt[0]) + ' Y' + r3(sPt[1]));
                if (!isLaser && rot.length >= 2) {
                  const nPt = rot[1];
                  const segL = Math.hypot(nPt[0] - sPt[0], nPt[1] - sPt[1]);
                  const rampL = Math.min(segL, Math.max(2, (op.pocketDia || 3) * 2));
                  const tRamp = segL > 1e-4 ? (rampL / segL) : 0;
                  const rx = sPt[0] + (nPt[0] - sPt[0]) * tRamp;
                  const ry = sPt[1] + (nPt[1] - sPt[1]) * tRamp;
                  const zEntry = pIdx === 1 ? 0.2 : Math.min(0.2, prevZ + 0.2);
                  cutLines.push('G0 F' + travF + ' Z' + r2(zEntry));
                  cutLines.push('G1 F' + Math.round(baseFeed * 0.75) + ' X' + r3(rx) + ' Y' + r3(ry) + ' Z' + r2(targetZ));
                  cutLines.push('G1 F' + baseFeed + ' X' + r3(sPt[0]) + ' Y' + r3(sPt[1]));
                } else {
                  emitToolDown(cutLines, targetZ, sVal);
                }
                toolDown = true;
              }
              for (let k = 1; k < rot.length; k++) {
                cutLines.push('G1 F' + baseFeed + ' X' + r3(rot[k][0]) + ' Y' + r3(rot[k][1]));
              }
              if (isClosedRing) {
                cutLines.push('G1 F' + baseFeed + ' X' + r3(sPt[0]) + ' Y' + r3(sPt[1]));
              }
            }
            curPos = ePt;
          }
          emitToolUp(cutLines);
        }
        continue;
      }

      // ---- DRILL POINT CYCLE ----
      if (op.op === 'drill') {
        const pt = op.pts[0];
        if (isLaser) {
          cutLines.push('G0 F' + travF + ' X' + r3(pt[0]) + ' Y' + r3(pt[1]));
          if (sVal !== activeLaserS) {
            cutLines.push('M3 S' + sVal);
            activeLaserS = sVal;
          }
          cutLines.push('G4 P120');
        } else {
          emitToolUp(cutLines);
          cutLines.push('G0 F' + travF + ' X' + r3(pt[0]) + ' Y' + r3(pt[1]));
          const dTotal = Math.max(0.1, op.targetDepth);
          const peck = params.drill.peckStep > 0 ? params.drill.peckStep : dTotal;
          let zCur = 0;
          while (zCur < dTotal - 1e-4) {
            zCur = Math.min(dTotal, zCur + peck);
            cutLines.push('G1 F' + baseFeed + ' Z' + r2(-zCur));
            if (zCur < dTotal - 1e-4) {
              cutLines.push('G0 F' + travF + ' Z' + r2(Math.min(safeZ, 1.5)));
            }
          }
          emitToolUp(cutLines);
        }
        continue;
      }

      // ---- POLYLINE / CONTOUR PASSES (Cut, Pocket, Mark, Red Score) ----
      const passes = Math.max(1, op.repeat || 1);
      const totalDepth = Math.max(0, op.targetDepth || 0);
      const tabRuns = (op.tabs && op.tabs.length) ? splitContourByTabs(op.pts, op.closed, op.tabs) : null;
      const tabZ = -Math.max(0, totalDepth - params.tabs.height);

      // Rapid to start
      emitToolUp(cutLines);
      cutLines.push('G0 F' + travF + ' X' + r3(op.pts[0][0]) + ' Y' + r3(op.pts[0][1]));
      if (params.cut.pauseBeforeCut) {
        cutLines.push('G4 P500 ; pause before cut');
      }

      for (let pass = 1; pass <= passes; pass++) {
        const passZ = isLaser ? 0 : -(totalDepth * (pass / passes));
        const passFeed = Math.round(baseFeed * (pass === 1 ? params.cut.firstPassFactor : 1));

        if (!isLaser && pass === 1 && params.cut.rampDown && op.pts.length >= 2) {
          // Sloped ramp-down entry along first edge
          const p0 = op.pts[0], p1 = op.pts[1];
          cutLines.push('G0 F' + travF + ' Z0');
          cutLines.push('G1 F' + Math.round(passFeed * 0.7) + ' X' + r3(p1[0]) + ' Y' + r3(p1[1]) + ' Z' + r2(passZ));
          cutLines.push('G1 F' + passFeed + ' X' + r3(p0[0]) + ' Y' + r3(p0[1]));
        } else if (pass === 1 || !op.closed) {
          if (pass > 1 && !op.closed) {
            emitToolUp(cutLines);
            cutLines.push('G0 F' + travF + ' X' + r3(op.pts[0][0]) + ' Y' + r3(op.pts[0][1]));
          }
          if (!tabRuns || !tabRuns[0].isTab) {
            emitToolDown(cutLines, passZ, sVal);
          }
        } else if (!isLaser) {
          // Subsequent closed CNC pass: plunge deeper at current seam
          cutLines.push('G1 F700 Z' + r2(passZ));
        } else if (!tabRuns || !tabRuns[0].isTab) {
          // Subsequent closed Laser pass: only emit M3 S if power changed
          if (sVal !== activeLaserS) {
            cutLines.push('M3 S' + sVal);
            activeLaserS = sVal;
          }
        }

        if (tabRuns) {
          // Emit contour with Cutting Tabs (CNC Z-lift OR Laser OFF micro-tab!)
          const needCncTabLift = !isLaser && passZ < tabZ - 1e-4;
          for (let ri = 0; ri < tabRuns.length; ri++) {
            const run = tabRuns[ri];
            const rpts = run.pts;
            if (rpts.length < 2) continue;

            if (run.isTab) {
              if (isLaser) {
                // LASER CUTTING TAB: G0 across the tab gap automatically turns laser OFF!
                cutLines.push('; tab (laser off)');
                const endPt = rpts[rpts.length - 1];
                cutLines.push('G0 F' + travF + ' X' + r3(endPt[0]) + ' Y' + r3(endPt[1]));
              } else if (needCncTabLift) {
                // CNC CUTTING TAB: lift Z to tab height, bridge across, plunge back to passZ
                cutLines.push('; tab (Z lift)');
                cutLines.push('G0 F' + travF + ' Z' + r2(tabZ));
                for (let k = 1; k < rpts.length; k++) {
                  cutLines.push('G1 F' + passFeed + ' X' + r3(rpts[k][0]) + ' Y' + r3(rpts[k][1]));
                }
                cutLines.push('G1 F700 Z' + r2(passZ));
              } else {
                // Shallow CNC pass above tab top: cut normally
                for (let k = 1; k < rpts.length; k++) {
                  cutLines.push('G1 F' + passFeed + ' X' + r3(rpts[k][0]) + ' Y' + r3(rpts[k][1]));
                }
              }
            } else {
              for (let k = 1; k < rpts.length; k++) {
                cutLines.push('G1 F' + passFeed + ' X' + r3(rpts[k][0]) + ' Y' + r3(rpts[k][1]));
              }
            }
          }
        } else {
          // Standard contour without tabs
          const loopPts = op.closed ? op.pts.concat([op.pts[0]]) : op.pts;
          for (let k = 1; k < loopPts.length; k++) {
            cutLines.push('G1 F' + passFeed + ' X' + r3(loopPts[k][0]) + ' Y' + r3(loopPts[k][1]));
          }
        }
      }

      emitToolUp(cutLines);
    }

    // 7. Emit Blue Engrave G-code (Scanlines + Optional Outline + Open Blue)
    const engraveLines = [];
    const engS = powerS(params.engrave.powerPct);
    const engOutS = powerS(params.engrave.outlinePowerPct);
    const engFeed = Math.round(params.engrave.feed * 60);
    const engOutFeed = Math.round(params.engrave.outlineFeed * 60);
    const engZ = isLaser ? 0 : -Math.max(0.05, params.engrave.depth);

    const scanSegs = generateEngraveScanlines(
      blueClosedPolys,
      params.engrave.lineSpacingMm,
      params.engrave.bidirectional,
      normEngraveBounds
    );

    if (scanSegs.length || blueOutlineItems.length || blueOpenItems.length) {
      engraveLines.push('; op:engrave');
      if (scanSegs.length) {
        const effStep = resolveEngraveStepMm(params.engrave.lineSpacingMm);
        if (params.engrave.lineSpacingMm > 50) {
          engraveLines.push('; engrave step: ' + r3(effStep) + 'mm (' + r2(params.engrave.lineSpacingMm) + ' DPI)');
        }
      }
      if (!isLaser) {
        engraveLines.push('M3 S' + engS);
        emitToolUp(engraveLines);
      }
      const engOvershot = isLaser ? (Number(params.engrave.overshotMm) || 0) : 0;
      const engLsofs = isLaser ? (-(Number(params.engrave.laserOffsetMm) || 0) * 0.5) : 0;
      for (let si = 0; si < scanSegs.length; si++) {
        const seg = scanSegs[si];
        const dir = seg[1][0] >= seg[0][0] ? 1 : -1;
        const x0 = seg[0][0] + engLsofs * dir;
        const x1 = seg[1][0] + engLsofs * dir;
        const y0 = seg[0][1];
        const y1 = seg[1][1];
        if (isLaser) {
          if (engOvershot > 0) {
            engraveLines.push('G0 F' + travF + ' X' + r3(x0 - dir * engOvershot) + ' Y' + r3(y0));
            engraveLines.push('G0 F' + travF + ' X' + r3(x0) + ' Y' + r3(y0));
          } else {
            engraveLines.push('G0 F' + travF + ' X' + r3(x0) + ' Y' + r3(y0));
          }
          if (si === 0) engraveLines.push('M3 S' + engS);
          engraveLines.push('G1 F' + engFeed + ' X' + r3(x1) + ' Y' + r3(y1));
          if (engOvershot > 0) {
            engraveLines.push('G0 F' + travF + ' X' + r3(x1 + dir * engOvershot) + ' Y' + r3(y1));
          }
        } else {
          emitToolUp(engraveLines);
          engraveLines.push('G0 F' + travF + ' X' + r3(x0) + ' Y' + r3(y0));
          emitToolDown(engraveLines, engZ, engS);
          engraveLines.push('G1 F' + engFeed + ' X' + r3(x1) + ' Y' + r3(y1));
        }
      }
      // vector engrave finished (G0 handles laser off)

      // Blue outline & open blue paths
      const outlineList = blueOutlineItems.concat(blueOpenItems);
      for (const it of outlineList) {
        const lp = it.closed ? it.pts.concat([it.pts[0]]) : it.pts;
        const zDepth = it.depthOverride > 0 ? -it.depthOverride : engZ;
        emitToolUp(engraveLines);
        engraveLines.push('G0 F' + travF + ' X' + r3(lp[0][0]) + ' Y' + r3(lp[0][1]));
        emitToolDown(engraveLines, zDepth, engOutS);
        for (let k = 1; k < lp.length; k++) {
          engraveLines.push('G1 F' + engOutFeed + ' X' + r3(lp[k][0]) + ' Y' + r3(lp[k][1]));
        }
        emitToolUp(engraveLines);
      }
    }

    // 7b. Bitmap / Raster Engraving (with #ffff00 yellow clip boundary)
    const bitmapOverlays = [];
    if (rawImages.length) {
      for (let ii = 0; ii < rawImages.length; ii++) {
        const ov = rasterizeBitmapImage(
          rawImages[ii],
          normEngraveBounds,
          xformPt,
          params,
          isLaser,
          engraveLines,
          travF,
          engFeed,
          engZ,
          engS,
          warnings
        );
        if (ov) bitmapOverlays.push(ov);
      }
    }

    // 7c. Cyan (#00ffff) V-Carve 3D Toolpath (per-part/letter, always before Cut)
    const vcarveLines = [];
    if (vcarveClosedItems.length || vcarveOpenItems.length) {
      const vcP = params.vcarve || DEFAULT_PARAMS.vcarve;
      const vcFeed = Math.round((vcP.feed || 20) * 60);
      const vcS = powerS(vcP.powerPct);

      // Group closed V-Carve shapes by outer contour + its enclosed V-Carve holes
      const vcById = new Map();
      for (let i = 0; i < vcarveClosedItems.length; i++) vcById.set(vcarveClosedItems[i].id, vcarveClosedItems[i]);
      const vcGroupsMap = new Map();
      for (let i = 0; i < vcarveClosedItems.length; i++) {
        const it = vcarveClosedItems[i];
        // Walk up parent chain while parent is also a closed vcarve shape
        let root = it;
        let curP = it.parent >= 0 ? geomItems[it.parent] : null;
        while (curP && curP.op === 'vcarve' && curP.closed) {
          root = curP;
          curP = curP.parent >= 0 ? geomItems[curP.parent] : null;
        }
        let g = vcGroupsMap.get(root.id);
        if (!g) {
          g = { polys: [], cx: root.bounds.cx, cy: root.bounds.cy };
          vcGroupsMap.set(root.id, g);
        }
        g.polys.push(it.pts);
      }

      // Order V-Carve groups by nearest-neighbor from (0,0)
      const rawGroups = Array.from(vcGroupsMap.values());
      const orderedGroups = [];
      const gUsed = new Uint8Array(rawGroups.length);
      let gCurX = 0, gCurY = 0;
      for (let cnt = 0; cnt < rawGroups.length; cnt++) {
        let best = -1, bestD2 = Infinity;
        for (let gi = 0; gi < rawGroups.length; gi++) {
          if (gUsed[gi]) continue;
          const d2 = (rawGroups[gi].cx - gCurX) ** 2 + (rawGroups[gi].cy - gCurY) ** 2;
          if (d2 < bestD2) { bestD2 = d2; best = gi; }
        }
        if (best < 0) break;
        gUsed[best] = 1;
        orderedGroups.push(rawGroups[best]);
        gCurX = rawGroups[best].cx;
        gCurY = rawGroups[best].cy;
      }

      const vcChains = [];
      for (let gi = 0; gi < orderedGroups.length; gi++) {
        const partChains = generateVCarvePaths(
          orderedGroups[gi].polys,
          vcP.vAngleDeg,
          vcP.maxDepth,
          vcP.passDepth,
          vcP.cornerSharpen,
          ClipperLib,
          vcP.cornerAngleDeg
        );
        for (let ci = 0; ci < partChains.length; ci++) vcChains.push(partChains[ci]);
      }
      if (vcChains.length || vcarveOpenItems.length) {
        vcarveLines.push('; op:vcarve (v2.4 V=' + r2(vcP.vAngleDeg) + 'deg maxZ=' + r2(vcP.maxDepth) + 'mm corner<=' + r2(vcP.cornerAngleDeg) + 'deg)');
        vcarveLines.push('M3 S' + vcS);
        emitToolUp(vcarveLines);
        const stayDown = Math.max(0, Number(vcP.stayDownMm) || 0);
        const skimLimit = Math.max(stayDown + 0.8, stayDown * 2);
        let prevEnd = null;
        for (let ci = 0; ci < vcChains.length; ci++) {
          const ch = vcChains[ci];
          if (!ch || ch.length < 2) continue;
          const gap = prevEnd ? Math.hypot(ch[0][0] - prevEnd[0], ch[0][1] - prevEnd[1]) : Infinity;
          if (prevEnd && gap <= stayDown) {
            if (!isLaser) {
              vcarveLines.push('G1 F' + vcFeed + ' X' + r3(ch[0][0]) + ' Y' + r3(ch[0][1]) + ' Z' + r3(ch[0][2]));
            } else {
              vcarveLines.push('G1 F' + vcFeed + ' X' + r3(ch[0][0]) + ' Y' + r3(ch[0][1]));
            }
          } else {
            if (prevEnd) {
              if (!isLaser && gap <= skimLimit) vcarveLines.push('G0 F' + travF + ' Z0.2');
              else emitToolUp(vcarveLines);
            }
            vcarveLines.push('G0 F' + travF + ' X' + r3(ch[0][0]) + ' Y' + r3(ch[0][1]));
            if (!isLaser) vcarveLines.push('G1 F700 Z' + r3(ch[0][2]));
          }
          for (let k = 1; k < ch.length; k++) {
            const pt = ch[k];
            if (isLaser) {
              vcarveLines.push('G1 F' + vcFeed + ' X' + r3(pt[0]) + ' Y' + r3(pt[1]));
            } else {
              vcarveLines.push('G1 F' + vcFeed + ' X' + r3(pt[0]) + ' Y' + r3(pt[1]) + ' Z' + r3(pt[2]));
            }
          }
          prevEnd = ch[ch.length - 1];
        }
        if (prevEnd) emitToolUp(vcarveLines);
        for (let oi = 0; oi < vcarveOpenItems.length; oi++) {
          const it = vcarveOpenItems[oi];
          if (!it.pts || it.pts.length < 2) continue;
          const targetD = Math.max(0.1, vcP.maxDepth || 2);
          const stepD = Math.max(0.1, vcP.passDepth || targetD);
          const passes = isLaser ? 1 : Math.max(1, Math.ceil(targetD / stepD));
          for (let pIdx = 1; pIdx <= passes; pIdx++) {
            const zPass = isLaser ? 0 : -Math.min(targetD, pIdx * stepD);
            vcarveLines.push('G0 F' + travF + ' X' + r3(it.pts[0][0]) + ' Y' + r3(it.pts[0][1]));
            emitToolDown(vcarveLines, zPass, vcS);
            for (let k = 1; k < it.pts.length; k++) {
              vcarveLines.push('G1 F' + vcFeed + ' X' + r3(it.pts[k][0]) + ' Y' + r3(it.pts[k][1]));
            }
            emitToolUp(vcarveLines);
          }
        }
      }
    }

    // 8. Assemble Combined G-code
    const headerLines = [
      '; Generated by MiniKarya KaryaCNC CAM',
      '; Mode: ' + (isLaser ? 'Laser' : 'Router CNC') + ' | Tool: ' + r2(params.machine.toolDiameter) + 'mm | Size: ' + r2(jobW) + 'x' + r2(jobH) + 'mm'
    ];
    if (params.machine.startGcode && params.machine.startGcode.trim()) {
      headerLines.push(params.machine.startGcode.trim());
    }
    // KaryaCNC firmware job-bounds hint comment/header
    headerLines.push('M3 S0 X' + r2(jobW) + ' Y' + r2(jobH));

    const footerLines = [];
    if (isLaser) {
      footerLines.push('M3 S0');
    } else {
      footerLines.push('G0 F' + travF + ' Z' + r2(safeZ));
      footerLines.push('M5');
    }
    footerLines.push('G0 F' + travF + ' X0 Y0');
    if (!isLaser && params.machine.finalZ !== safeZ) {
      footerLines.push('G0 F' + travF + ' Z' + r2(params.machine.finalZ));
    }
    if (params.machine.endGcode && params.machine.endGcode.trim()) {
      footerLines.push(params.machine.endGcode.trim());
    }
    footerLines.push('M2');

    const gcode = cutLines.join('\n');
    const engraveGcode = engraveLines.join('\n');
    const vcarveGcode = vcarveLines.join('\n');
    const bodyParts = params.engrave.engraveFirst
      ? [engraveGcode, vcarveGcode, gcode]
      : [vcarveGcode, gcode, engraveGcode];

    const combinedGcode = []
      .concat(headerLines)
      .concat(bodyParts.filter(Boolean))
      .concat(footerLines)
      .join('\n') + '\n';

    // 9. Compress to KaryaCNC GX v1 binary & Parse moves/timing
    const gxBytes = encodeGX(combinedGcode);
    const parsed = parseGcodeToMoves(combinedGcode, {
      accelXy: isLaser ? 1200 : 450,
      accelZ: 200
    });

    const lineCount = combinedGcode.split('\n').length;

    return {
      gcode,
      engraveGcode,
      combinedGcode,
      gxBytes,
      moves: parsed.moves,
      sourceOverlay,
      bitmapOverlays,
      markers,
      stats: {
        bbox: {
          minX: minX - originX,
          minY: minY - originY,
          maxX: maxX - originX,
          maxY: maxY - originY,
          width: jobW,
          height: jobH
        },
        // Billable bounds: machinable geometry only — green stock/guides don't
        // inflate the quoted material area.
        cutBbox: {
          minX: cutMinX - originX,
          minY: cutMinY - originY,
          maxX: cutMaxX - originX,
          maxY: cutMaxY - originY,
          width: cutMaxX - cutMinX,
          height: cutMaxY - cutMinY
        },
        cutMm: parsed.cutMm,
        pocketMm: parsed.pocketMm,
        vcarveMm: parsed.vcarveMm,
        engraveMm: parsed.engraveMm,
        markMm: parsed.markMm,
        drillMm: parsed.drillMm,
        rapidMm: parsed.rapidMm,
        totalTimeSec: parsed.totalTimeSec,
        lineCount,
        rawBytes: combinedGcode.length,
        gxBytesLen: gxBytes.length,
        pathCountsByOp,
        tabCount: markers.tabs.length,
        dogboneCount: markers.dogbones.length,
        drillCount: markers.drills.length,
        imageCount: rawImages.length
      },
      warnings,
      params
    };
  }

  // Orient closed contour for climb vs conventional milling
  function orientLoop(pts, isInside, climb) {
    const area = signedArea(pts);
    // Conventional: outer = CCW (>0), inside = CW (<0). Climb flips both.
    const wantCCW = climb ? isInside : !isInside;
    if ((wantCCW && area < 0) || (!wantCCW && area > 0)) {
      return pts.slice().reverse();
    }
    return pts.slice();
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(rem).padStart(2, '0');
    return m + ':' + String(rem).padStart(2, '0');
  }

  function calculatePricing(stats, params) {
    const p = (params && params.pricing) || DEFAULT_PARAMS.pricing;
    const matPerCm2 = num(p.matPerCm2, 42, 0, 1000000);
    const ratePerMin = num(p.ratePerMin, 2000, 0, 1000000);
    const marginMm = num(p.matMarginMm, 0, 0, 200);
    // Bill on the MACHINABLE footprint (green stock/guides never inflate the
    // price); fall back to the job bbox for old callers that pass raw stats.
    const bbox = (stats && (stats.cutBbox || stats.bbox)) || { width: 0, height: 0 };
    const rawW = Math.max(0, Number(bbox.width) || 0);
    const rawH = Math.max(0, Number(bbox.height) || 0);
    const hasGeom = rawW > 0 || rawH > 0;
    const wMm = hasGeom ? (rawW + marginMm * 2) : 0;
    const hMm = hasGeom ? (rawH + marginMm * 2) : 0;
    const wCm = wMm / 10;
    const hCm = hMm / 10;
    const areaCm2 = wCm * hCm;
    const timeSec = Math.max(0, Number(stats && stats.totalTimeSec) || 0);
    const minutes = timeSec / 60;
    const materialCost = areaCm2 * matPerCm2;
    const serviceCost = minutes * ratePerMin;
    const totalCost = materialCost + serviceCost;
    return {
      wMm,
      hMm,
      wCm,
      hCm,
      areaCm2,
      timeSec,
      minutes,
      matPerCm2,
      ratePerMin,
      matMarginMm: marginMm,
      materialCost,
      serviceCost,
      totalCost
    };
  }

  function applyBitmapToneAndSharpness(data, w, h, bmParams) {
    const n = w * h;
    const gray = new Float32Array(n);
    let minP = 255, maxP = 0;
    for (let i = 0; i < n; i++) {
      const a = i * 4;
      const v = 0.3 * data[a] + 0.5 * data[a + 1] + 0.2 * data[a + 2];
      gray[i] = v;
      if (v < minP) minP = v;
      if (v > maxP) maxP = v;
    }
    const range = Math.max(1e-6, maxP - minP);
    const gamma = Math.max(0.1, Number(bmParams.gamma) || 1);
    const bright = Number(bmParams.brightness) || 0;
    for (let i = 0; i < n; i++) {
      const norm = (gray[i] - minP) / range;
      const gc = Math.pow(Math.max(0, norm), 1 / gamma);
      gray[i] = gc + (bright / 255);
    }
    const sharp = Number(bmParams.sharpness) || 0;
    if (sharp > 0) {
      const tmp = new Float32Array(gray);
      const amount = sharp * 5;
      const rad = Math.max(1, Math.ceil(Number(bmParams.sharpRadius) || 1));
      for (let j = rad; j < h - rad; j++) {
        for (let i = rad; i < w - rad; i++) {
          const idx = j * w + i;
          let sum = 0, cnt = 0;
          for (let y = -rad; y <= rad; y++) {
            for (let x = -rad; x <= rad; x++) {
              sum += gray[(j + y) * w + (i + x)];
              cnt++;
            }
          }
          const diff = gray[idx] - (sum / cnt);
          tmp[idx] = gray[idx] + diff * amount;
        }
      }
      for (let i = 0; i < n; i++) gray[i] = tmp[i];
    }
    const inv = !!bmParams.invert;
    for (let i = 0; i < n; i++) {
      let v = Math.min(255, Math.max(0, Math.round(gray[i] * 255)));
      if (inv) v = 255 - v;
      const a = i * 4;
      data[a] = v;
      data[a + 1] = v;
      data[a + 2] = v;
      data[a + 3] = 255;
    }
  }

  function ditherAndEmitBitmap(bmData, cw, ch, bx0, by0, bw, bh, params, isLaser, engraveLines, travF, engFeed, engZ, engS) {
    const bmP = params.bitmap;
    const metode = bmP.dither === 'grayscale' ? 0
      : bmP.dither === 'sierra2' ? 2
      : bmP.dither === 'bw' ? 3 : 1;
    const floyd1 = [7, 4, 4, 1];
    const sierra2 = [5, 3, 2, 4, 5, 4, 2, 2, 3, 2];
    const dx = metode === 2 ? 2 : (metode === 3 ? 0 : 1);
    const dy = metode === 2 ? 2 : (metode === 3 ? 0 : 1);
    const row = cw * 4;
    const xStep = bw / cw;
    const yStep = bh / ch;
    const bidir = params.engrave.bidirectional !== false;
    const overshot = isLaser ? (Number(params.engrave.overshotMm) || Number(bmP.overshotMm) || 0) : 0;
    const lsofs = isLaser ? (-(Number(params.engrave.laserOffsetMm) || 0) * 0.5) : 0;
    const emitGcode = Array.isArray(engraveLines);
    const scanSegs = [];

    let lastLaserS = -1;
    let pendingEnd = null;
    if (emitGcode) {
      engraveLines.push('; op:engrave (bitmap ' + bmP.dither + ' ' + cw + 'x' + ch + ')');
      if (!isLaser || metode !== 0) {
        engraveLines.push('M3 S' + engS);
        lastLaserS = engS;
      }
    }

    for (let j = 0; j < ch; j++) {
      if (j >= ch - dy) {
        for (let i = 0; i < cw; i++) bmData[(j * cw + i) * 4 + 3] = 0;
        continue;
      }
      for (let i = 0; i < dx; i++) bmData[(j * cw + i) * 4 + 3] = 0;
      for (let i = Math.max(dx, cw - dx); i < cw; i++) bmData[(j * cw + i) * 4 + 3] = 0;
      let gc = '';
      let pxstart = cw;
      let pxstop = 0;
      let skip = true;

      for (let i = dx; i < cw - dx; i++) {
        const a = j * row + i * 4;
        const oldr = bmData[a];
        let newr;
        if (metode === 0) {
          newr = Math.max(4, Math.min(250, oldr));
        } else {
          newr = oldr > 128 ? 255 : 0;
        }
        const err = oldr - newr;
        const cc = String.fromCharCode(Math.floor((255 - newr) / 10) + 97);
        if (cc !== 'a') {
          skip = false;
          if (i < pxstart) pxstart = i;
          if (i > pxstop) pxstop = i;
        }
        gc += cc;
        bmData[a] = 128;
        bmData[a + 1] = 128;
        bmData[a + 2] = 255;
        bmData[a + 3] = newr >= 250 ? 0 : 255;

        if (metode < 3 && err !== 0) {
          if (metode === 0 || metode === 1) {
            const e16 = err / 16;
            bmData[a + 4] += e16 * floyd1[0];
            bmData[a + row - 4] += e16 * floyd1[1];
            bmData[a + row] += e16 * floyd1[2];
            bmData[a + row + 4] += e16 * floyd1[3];
          } else if (metode === 2) {
            const e32 = err / 32;
            bmData[a + 4] += e32 * sierra2[0];
            bmData[a + 8] += e32 * sierra2[1];
            bmData[a + row - 8] += e32 * sierra2[2];
            bmData[a + row - 4] += e32 * sierra2[3];
            bmData[a + row] += e32 * sierra2[4];
            bmData[a + row + 4] += e32 * sierra2[5];
            bmData[a + row + 8] += e32 * sierra2[6];
            bmData[a + 2 * row - 4] += e32 * sierra2[7];
            bmData[a + 2 * row] += e32 * sierra2[8];
            bmData[a + 2 * row + 4] += e32 * sierra2[9];
          }
        }
      }

      if (!skip && pxstop >= pxstart) {
        const ipxstart = Math.max(0, pxstart - 2);
        const ipxstop = Math.min(gc.length - 1, pxstop + 2);
        const dir = (bidir && (j % 2 === 1)) ? -1 : 1;
        let idx = dir === -1 ? ipxstop : ipxstart;
        // Row y in world mm (Y-up: image top at by0+bh, bottom at by0, OR matching canvas Y)
        const wy = by0 + (j + 0.5) * yStep;
        let xStart = bx0 + (idx + dx) * xStep + lsofs * dir - dir * overshot;
        let lv = 'a';
        let burnStartX = null;

        let needY = true;
        if (emitGcode && !isLaser) {
          engraveLines.push('G0 F' + travF + ' Z' + r2(params.machine.safeZ));
          engraveLines.push('G0 F' + travF + ' X' + r3(xStart) + ' Y' + r3(wy));
        }

        for (let k = ipxstart; k <= ipxstop; k++) {
          const v = gc[idx] || 'a';
          const wx = bx0 + (idx + dx) * xStep + lsofs * dir;
          if (v !== lv) {
            if (lv === 'a') {
              burnStartX = wx;
              if (emitGcode) {
                if (isLaser) {
                  if (needY && overshot > 0) {
                    let turnX;
                    if (pendingEnd && pendingEnd.dir !== dir) {
                      turnX = pendingEnd.dir === 1
                        ? Math.max(pendingEnd.endX + overshot, wx + overshot)
                        : Math.min(pendingEnd.endX - overshot, wx - overshot);
                    } else {
                      turnX = wx - dir * overshot;
                    }
                    engraveLines.push('G0 F' + travF + ' X' + r3(turnX) + ' Y' + r3(wy));
                    engraveLines.push('G0 F' + travF + ' X' + r3(wx));
                    pendingEnd = null;
                  } else {
                    engraveLines.push('G0 F' + travF + ' X' + r3(wx) + (needY ? ' Y' + r3(wy) : ''));
                  }
                  needY = false;
                  if (metode === 0) {
                    const sVal = Math.round(((v.charCodeAt(0) - 97) / 25) * engS);
                    if (sVal !== lastLaserS) {
                      engraveLines.push('M3 S' + sVal);
                      lastLaserS = sVal;
                    }
                  }
                } else {
                  engraveLines.push('G0 F' + travF + ' X' + r3(wx));
                  engraveLines.push('G1 F' + engFeed + ' Z' + r3(engZ));
                }
              }
            } else if (isLaser && metode === 0 && v !== 'a') {
              if (emitGcode) {
                engraveLines.push('G1 F' + engFeed + ' X' + r3(wx));
                const sVal = Math.round(((v.charCodeAt(0) - 97) / 25) * engS);
                if (sVal !== lastLaserS) {
                  engraveLines.push('M3 S' + sVal);
                  lastLaserS = sVal;
                }
              }
            } else {
              if (burnStartX != null) scanSegs.push([[burnStartX, wy], [wx, wy]]);
              burnStartX = null;
              if (emitGcode) {
                engraveLines.push('G1 F' + engFeed + ' X' + r3(wx));
                if (!isLaser) engraveLines.push('G0 F' + travF + ' Z' + r2(params.machine.safeZ));
              }
            }
            lv = v;
          }
          idx += dir;
        }
        if (lv !== 'a' && burnStartX != null) {
          const endX = bx0 + (idx + dx) * xStep + lsofs * dir;
          scanSegs.push([[burnStartX, wy], [endX, wy]]);
          if (emitGcode) {
            engraveLines.push('G1 F' + engFeed + ' X' + r3(endX));
            if (isLaser) {
              if (overshot > 0) pendingEnd = { endX, dir };
            } else {
              engraveLines.push('G0 F' + travF + ' Z' + r2(params.machine.safeZ));
            }
          }
        } else if (emitGcode && isLaser && overshot > 0 && scanSegs.length) {
          const lastSeg = scanSegs[scanSegs.length - 1];
          pendingEnd = { endX: lastSeg[1][0], dir };
        }
      }
    }
    if (emitGcode && isLaser && overshot > 0 && pendingEnd) {
      engraveLines.push('G0 F' + travF + ' X' + r3(pendingEnd.endX + pendingEnd.dir * overshot));
    }
    return scanSegs;
  }

  function rasterizeBitmapImage(im, normEngraveBounds, xformPt, params, isLaser, engraveLines, travF, engFeed, engZ, engS, warnings) {
    const rawX = Number(im.x) || 0, rawY = Number(im.y) || 0;
    const ax = isFinite(Number(im.ax)) ? Number(im.ax) : (Number(im.w) || 0);
    const ay = isFinite(Number(im.ay)) ? Number(im.ay) : 0;
    const bx = isFinite(Number(im.bx)) ? Number(im.bx) : 0;
    const by = isFinite(Number(im.by)) ? Number(im.by) : (Number(im.h) || 0);
    const p0 = xformPt([rawX, rawY]);
    const p1 = xformPt([rawX + ax, rawY + ay]);
    const p2 = xformPt([rawX + bx, rawY + by]);
    const p3 = xformPt([rawX + ax + bx, rawY + ay + by]);

    const bx0 = Math.min(p0[0], p1[0], p2[0], p3[0]);
    const bx1 = Math.max(p0[0], p1[0], p2[0], p3[0]);
    const by0 = Math.min(p0[1], p1[1], p2[1], p3[1]);
    const by1 = Math.max(p0[1], p1[1], p2[1], p3[1]);
    const bw = bx1 - bx0, bh = by1 - by0;
    if (!(bw > 0.1 && bh > 0.1)) return null;

    const maxRes = Math.max(0.02, Number(params.bitmap.maxResMm) || 0.1);
    const yStep = Math.max(0.02, resolveEngraveStepMm(params.engrave.lineSpacingMm));
    let cw = Math.max(4, Math.round(bw / maxRes));
    let ch = Math.max(4, Math.round(bh / yStep));
    const MAX_DIM = 2200;
    if (cw > MAX_DIM || ch > MAX_DIM) {
      const s = Math.min(MAX_DIM / cw, MAX_DIM / ch);
      cw = Math.max(4, Math.round(cw * s));
      ch = Math.max(4, Math.round(ch * s));
    }

    let bmData = null;
    let outCanvas = null;

    if (typeof document !== 'undefined' && im._img && im._img.width > 0 && im._img.height > 0) {
      const img = im._img;
      const c2 = document.createElement('canvas');
      const scale2 = Math.min(1, 1024 / Math.max(img.width, img.height));
      c2.width = Math.max(1, Math.round(img.width * scale2));
      c2.height = Math.max(1, Math.round(img.height * scale2));
      const ctx2 = c2.getContext('2d', { willReadFrequently: true });
      ctx2.fillStyle = '#ffffff';
      ctx2.fillRect(0, 0, c2.width, c2.height);
      ctx2.drawImage(img, 0, 0, c2.width, c2.height);
      const bm2 = ctx2.getImageData(0, 0, c2.width, c2.height);
      applyBitmapToneAndSharpness(bm2.data, c2.width, c2.height, params.bitmap);
      ctx2.putImageData(bm2, 0, 0);

      outCanvas = document.createElement('canvas');
      outCanvas.width = cw;
      outCanvas.height = ch;
      const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);

      const xStep = bw / cw;
      const yStepEff = bh / ch;
      if (normEngraveBounds && normEngraveBounds.length) {
        ctx.save();
        ctx.beginPath();
        for (const poly of normEngraveBounds) {
          if (!poly || poly.length < 3) continue;
          ctx.moveTo((poly[0][0] - bx0) / xStep, (poly[0][1] - by0) / yStepEff);
          for (let k = 1; k < poly.length; k++) {
            ctx.lineTo((poly[k][0] - bx0) / xStep, (poly[k][1] - by0) / yStepEff);
          }
          ctx.closePath();
        }
        ctx.clip('evenodd');
      }

      // Affine map from c2 (0..c2.w, 0..c2.h) -> outCanvas (Y-down matching Sketcher/normEngraveBounds)
      const sx0 = (p0[0] - bx0) / xStep, sy0 = (p0[1] - by0) / yStepEff;
      const sx1 = (p1[0] - bx0) / xStep, sy1 = (p1[1] - by0) / yStepEff;
      const sx2 = (p2[0] - bx0) / xStep, sy2 = (p2[1] - by0) / yStepEff;
      ctx.setTransform(
        (sx1 - sx0) / c2.width, (sy1 - sy0) / c2.width,
        (sx2 - sx0) / c2.height, (sy2 - sy0) / c2.height,
        sx0, sy0
      );
      ctx.drawImage(c2, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (normEngraveBounds && normEngraveBounds.length) ctx.restore();

      const bm = ctx.getImageData(0, 0, cw, ch);
      bmData = bm.data;
      ditherAndEmitBitmap(bmData, cw, ch, bx0, by0, bw, bh, params, isLaser, engraveLines, travF, engFeed, engZ, engS);
      ctx.putImageData(bm, 0, 0);
    } else if (im.rgba && im.width > 0 && im.height > 0) {
      // Headless / Node buffer path
      const srcW = im.width, srcH = im.height;
      const work = new Uint8ClampedArray(im.rgba);
      applyBitmapToneAndSharpness(work, srcW, srcH, params.bitmap);
      bmData = new Uint8ClampedArray(cw * ch * 4);
      const xStep = bw / cw, yStepEff = bh / ch;
      for (let j = 0; j < ch; j++) {
        const wy = by0 + (j + 0.5) * yStepEff;
        const sy = Math.min(srcH - 1, Math.max(0, Math.floor((j / ch) * srcH)));
        for (let i = 0; i < cw; i++) {
          const wx = bx0 + i * xStep;
          let inside = true;
          if (normEngraveBounds && normEngraveBounds.length) {
            let parity = false;
            for (const poly of normEngraveBounds) {
              if (poly.length >= 3 && pointInPoly([wx, wy], poly)) parity = !parity;
            }
            inside = parity;
          }
          const dst = (j * cw + i) * 4;
          if (!inside) {
            bmData[dst] = 255; bmData[dst + 1] = 255; bmData[dst + 2] = 255; bmData[dst + 3] = 255;
          } else {
            const sx = Math.min(srcW - 1, Math.max(0, Math.floor((i / cw) * srcW)));
            const sIdx = (sy * srcW + sx) * 4;
            bmData[dst] = work[sIdx];
            bmData[dst + 1] = work[sIdx + 1];
            bmData[dst + 2] = work[sIdx + 2];
            bmData[dst + 3] = 255;
          }
        }
      }
      ditherAndEmitBitmap(bmData, cw, ch, bx0, by0, bw, bh, params, isLaser, engraveLines, travF, engFeed, engZ, engS);
    } else {
      if (warnings) warnings.push('Bitmap image skipped (image data not yet decoded).');
      return null;
    }

    return { x: bx0, y: by0, w: bw, h: bh, width: cw, height: ch, canvas: outCanvas };
  }

  function processBitmapPreview(imgEl, paramsJson, boundsPolys, imgMeta) {
    if (!imgEl || !imgEl.width || !imgEl.height) return null;
    const params = normalizeParams(paramsJson);
    const meta = imgMeta || { x: 0, y: 0, w: imgEl.width * 0.1, h: imgEl.height * 0.1 };
    const im = { ...meta, _img: imgEl };
    return rasterizeBitmapImage(im, boundsPolys || [], (p) => p, params, true, null, 3000, 3000, 0, 255, null);
  }

  function formatRupiah(v) {
    const n = Math.round(Number(v) || 0);
    const sign = n < 0 ? '-' : '';
    return sign + 'Rp ' + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  if (typeof window !== 'undefined' && typeof console !== 'undefined' && console.info) {
    console.info('[KaryaCNC] V-Carve engine v2.4 loaded');
  }

  return {
    VERSION: '1.1.0',
    DEFAULT_PARAMS,
    MATERIAL_PRESETS,
    normalizeParams,
    resolveEngraveStepMm,
    sortMachineOps,
    generate,
    processBitmapPreview,
    encodeGX,
    decodeGX,
    parseGcodeToMoves,
    formatDuration,
    calculatePricing,
    formatRupiah
  };
});

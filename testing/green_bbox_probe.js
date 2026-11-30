'use strict';
// Probe: green (#00ff00) guide/stock geometry DEFINES the job bounding box and
// the machine origin (0,0) even though it never generates G-code. Billing
// (calculatePricing) must still use only the machinable footprint.
const path = require('path');
const L = require(path.resolve(__dirname, '../tools/karyacnc-lib.js'));

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
};

function circlePts(cx, cy, r, n) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  pts.push([cx + r, cy]);
  return pts;
}

const job = {
  version: 1,
  paths: [
    // green stock/guide square — material boundary, defines origin & size
    { color: '#00ff00', fill: 'none', closed: true, pts: [[0, 0], [500, 0], [500, 500], [0, 500], [0, 0]] },
    // black circle to be cut, centred at 250,250 r=50 -> bounds 200..300
    { color: '#000000', fill: 'none', closed: true, pts: circlePts(250, 250, 50, 64) }
  ]
};

const params = L.normalizeParams({
  machine: { mode: 'cnc' },
  cut: { repeat: 1 },
  tabs: { enabled: false },
  drill: { autoConvert: false }
});

const res = L.generate(job, params);
const bb = res.stats.bbox;
const cut = res.stats.cutBbox;

// 1. Job (stock) bbox includes green: 500x500, origin at green corner (0,0).
check('job bbox width includes green stock (500)',
  Math.abs(bb.width - 500) < 1e-3, JSON.stringify(bb));
check('job bbox height includes green stock (500)',
  Math.abs(bb.height - 500) < 1e-3, JSON.stringify(bb));
check('origin (0,0) sits at the green-stock corner',
  Math.abs(bb.minX) < 1e-9 && Math.abs(bb.minY) < 1e-9 &&
  Math.abs(bb.maxX - 500) < 1e-3 && Math.abs(bb.maxY - 500) < 1e-3,
  JSON.stringify(bb));

// 2. Header / machine bounds advertise the stock size.
const header = res.combinedGcode.split('\n').find(l => /^M3 S0 X/.test(l)) || '';
check('M3 S0 header advertises stock size 500x500',
  /M3 S0 X500\b/.test(header) && / Y500\b/.test(header), header);

// 3. Cuts land inside the circle's position relative to the stock origin
// (circle world bounds 200..300 → normalized 200..300).
const firstCut = res.moves.find(m => !m.isRapid && m.type && /cut|mark|pocket/.test(m.type));
check('first cut sits at the circle (not at 0,0)',
  firstCut && firstCut.x1 > 150 && firstCut.x1 < 350 && firstCut.y1 > 150 && firstCut.y1 < 350,
  firstCut ? firstCut.x1.toFixed(2) + ',' + firstCut.y1.toFixed(2) : 'no cut');

// 4. Billing still uses ONLY the machinable circle (100x100 → 10cm x 10cm = 100 cm²).
check('cutBbox stays machinable-only (100x100)',
  Math.abs(cut.width - 100) < 1e-3 && Math.abs(cut.height - 100) < 1e-3,
  JSON.stringify(cut));
const quote = L.calculatePricing(res.stats, params);
check('quote area uses the circle, not the green stock (100 cm²)',
  Math.abs(quote.areaCm2 - 100) < 1e-6, String(quote.areaCm2));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

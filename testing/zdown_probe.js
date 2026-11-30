'use strict';
// Probe: cut zDown must be reached on the FINAL pass. Multi-pass cuts step down
// (zDown / repeat each pass), so intermediate plunges are shallower — the last
// one must always equal -zDown.
const path = require('path');
const L = require(path.resolve(__dirname, '../tools/karyacnc-lib.js'));

const job = {
  version: 1,
  paths: [
    { color: '#000000', fill: 'none', closed: true, pts: [[10, 10], [60, 10], [60, 60], [10, 60], [10, 10]] }
  ]
};

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
};

function run(label, zDown, repeat, tabsEnabled) {
  const params = L.normalizeParams({
    machine: { mode: 'cnc' },
    cut: { zDown: zDown, repeat: repeat },
    tabs: { enabled: tabsEnabled, height: 1.5, length: 3, everyMm: 80, maxTabs: 4 },
    drill: { autoConvert: false }
  });
  const res = L.generate(job, params);
  const zVals = res.combinedGcode.split('\n')
    .map(l => { const m = l.match(/Z(-?\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : null; })
    .filter(v => v !== null && v < 0)
    .sort((a, b) => a - b);
  const minZ = zVals.length ? zVals[0] : null;
  console.log(label);
  console.log('  negative Z values:', zVals.join(', '));
  return { minZ, zVals };
}

// repeat=3, zDown=6 → steps -2, -4, -6; final = -6
const a = run('repeat=3, zDown=6, tabs off', 6, 3, false);
check('repeat=3 step 1 is -2 (6/3)', a.zVals.includes(-2), a.zVals.join(','));
check('repeat=3 step 2 is -4', a.zVals.includes(-4), a.zVals.join(','));
check('repeat=3 final is -6', a.minZ === -6, String(a.minZ));

// tabs on must still reach -6 on the final pass
const b = run('repeat=3, zDown=6, tabs on', 6, 3, true);
check('repeat=3 with tabs final is -6', b.minZ === -6, String(b.minZ));

// repeat=1 → single plunge straight to -6, no intermediates
const c = run('repeat=1, zDown=6', 6, 1, false);
check('repeat=1 only reaches -6', c.zVals.length === 1 && c.minZ === -6, c.zVals.join(','));

// custom depth e.g. zDown=4, repeat=2 → -2 then -4
const d = run('repeat=2, zDown=4', 4, 2, false);
check('repeat=2 final is -4', d.minZ === -4 && d.zVals.includes(-2), d.zVals.join(','));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

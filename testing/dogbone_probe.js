'use strict';
// Verifies KaryaCNC-compatible Bezier dogbone corner loops in tools/karyacnc-lib.js.

const path = require('path');
const KaryaCNCLib = require(path.resolve(__dirname, '../tools/karyacnc-lib.js'));

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  [' + extra + ']' : '')); }
};

console.log('karyacnc dogbone bezier: inside cutout');
{
  const job = {
    version: 1,
    paths: [
      { color: '#000000', closed: true, pts: [[0, 0], [200, 0], [200, 200], [0, 200], [0, 0]] },
      { color: '#000000', closed: true, pts: [[50, 50], [150, 50], [150, 150], [50, 150], [50, 50]] }
    ]
  };
  const params = KaryaCNCLib.normalizeParams({
    machine: { mode: 'cnc', toolDiameter: 4 },
    cut: { repeat: 1 },
    tabs: { enabled: false },
    dogbone: { mode: 'bezier', overcutExtra: 0, maxAngleDeg: 135, minSegLen: 2 }
  });
  const res = KaryaCNCLib.generate(job, params);
  check('detects 4 inside hole corners', res.stats.dogboneCount === 4, String(res.stats.dogboneCount));

  const inMoves = res.moves.filter(m => m.type === 'cut_in' && m.z1 === m.z2);
  const corner52 = inMoves.filter(m => m.x1 <= 53 && m.x2 <= 53 && m.y1 <= 53 && m.y2 <= 53);
  const xs = corner52.flatMap(m => [m.x1, m.x2]);
  const ys = corner52.flatMap(m => [m.y1, m.y2]);
  check('loop visits exact offset corner (52, 52)',
    corner52.some(m => Math.abs(m.x1 - 52) < 1e-3 && Math.abs(m.y1 - 52) < 1e-3) &&
    corner52.some(m => Math.abs(m.x2 - 52) < 1e-3 && Math.abs(m.y2 - 52) < 1e-3));
  check('loop minX touches material edge x=50', Math.abs(Math.min(...xs) - 50) < 0.05, String(Math.min(...xs)));
  check('loop minY touches material edge y=50', Math.abs(Math.min(...ys) - 50) < 0.05, String(Math.min(...ys)));

  const m52 = res.markers.dogbones.find(d => Math.abs(d.cx - 52) < 0.1 && Math.abs(d.cy - 52) < 0.1);
  check('marker sits on Bezier apex (50.3125, 50.3125)',
    m52 && Math.abs(m52.x - 50.3125) < 1e-3 && Math.abs(m52.y - 50.3125) < 1e-3,
    JSON.stringify(m52));
}

console.log('karyacnc dogbone bezier: outside perimeter concave corner');
{
  const lJob = {
    version: 1,
    paths: [{
      color: '#000000', closed: true,
      pts: [[0, 0], [100, 0], [100, 50], [50, 50], [50, 100], [0, 100], [0, 0]]
    }]
  };
  const params = KaryaCNCLib.normalizeParams({
    machine: { mode: 'cnc', toolDiameter: 4 },
    cut: { repeat: 1 },
    tabs: { enabled: false },
    dogbone: { mode: 'bezier', overcutExtra: 0, maxAngleDeg: 135, minSegLen: 2 }
  });
  const res = KaryaCNCLib.generate(lJob, params);
  check('only the 1 concave corner gets a dogbone', res.stats.dogboneCount === 1, String(res.stats.dogboneCount));
  const db = res.markers.dogbones[0];
  check('concave dogbone points into inner corner (x < cx, y < cy)',
    db && db.cx === 52 && db.cy === 52 && db.x < db.cx && db.y < db.cy,
    JSON.stringify(db));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

'use strict';
// Verifies the "Safe cut" (safesort) port from the original KaryaCNC app:
// when enabled, each finished CLOSED contour is rotated to exit at the vertex
// closest to the next contour's start point, so the connecting rapid (G0) move
// stays short and inside the scrap web instead of striding over separated parts.

const path = require('path');
const KaryaCNCLib = require(path.resolve(__dirname, '../tools/karyacnc-lib.js'));

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  [' + extra + ']' : '')); }
};

const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const ringSet = pts => [...new Set(pts.map(p => p[0].toFixed(6) + ',' + p[1].toFixed(6)))].sort().join(' ');

function makeOp(sourceId, pts, partId) {
  const ring = pts.slice();
  return {
    sourceId,
    childSourceIds: [],
    partId,
    depth: 0,
    weight: 0,
    closed: true,
    isInside: false,
    pts: ring,
    tabs: [],
    bounds: { cx: 0, cy: 0 },
    perimeter: 40,
    startPt: ring[0],
    endPt: ring[0]
  };
}

const sortCfg = (safeCut) => ({
  safeInsideOut: true,
  finishPerPart: false,
  xWeight: 0, yWeight: 0, sizeWeight: 0, centerWeight: 0,
  ySlowRatio: 1,
  safeCut
});

console.log('karyacnc safe cut: params');
{
  const def = KaryaCNCLib.normalizeParams({});
  check('normalizeParams defaults sort.safeCut = true', def.sort.safeCut === true, String(def.sort.safeCut));
  const off = KaryaCNCLib.normalizeParams({ sort: { safeCut: false } });
  check('normalizeParams respects safeCut = false', off.sort.safeCut === false, String(off.sort.safeCut));
}

console.log('karyacnc safe cut: sorter unit tests');
{
  const A = makeOp('a', [[0, 0], [10, 0], [10, 10], [0, 10]], 'p1');
  const B = makeOp('b', [[100, 80], [110, 80], [110, 90], [100, 90]], 'p2');

  // Nearest vertex of A to B.start (100,80) is (10,10) — unique.
  const on = KaryaCNCLib.sortMachineOps([A, B], sortCfg(true), null);
  check('safe cut: order preserved', on[0].sourceId === 'a' && on[1].sourceId === 'b');
  check('safe cut: previous contour rotates to nearest vertex',
    d(on[0].startPt, [10, 10]) < 1e-9,
    JSON.stringify(on[0].startPt));
  check('safe cut: startPt/endPt sync after rotation',
    d(on[0].startPt, on[0].endPt) < 1e-9);
  check('safe cut: vertex ring preserved unchanged',
    ringSet(on[0].pts) === ringSet(A.pts), ringSet(on[0].pts));
  check('safe cut: next contour untouched',
    on[1].startPt[0] === 100 && on[1].startPt[1] === 80);

  const A2 = makeOp('a', [[0, 0], [10, 0], [10, 10], [0, 10]], 'p1');
  const B2 = makeOp('b', [[100, 80], [110, 80], [110, 90], [100, 90]], 'p2');
  const off = KaryaCNCLib.sortMachineOps([A2, B2], sortCfg(false), null);
  check('safe cut off: previous contour not rotated',
    off[0].startPt[0] === 0 && off[0].startPt[1] === 0);
}

console.log('karyacnc safe cut: end-to-end generate');
{
  const job = {
    version: 1,
    paths: [
      { color: '#000000', closed: true, pts: [[0, 0], [40, 0], [40, 40], [0, 40], [0, 0]] },
      { color: '#000000', closed: true, pts: [[200, 0], [240, 0], [240, 40], [200, 40], [200, 0]] },
      { color: '#000000', closed: true, pts: [[100, 120], [140, 120], [140, 160], [100, 160], [100, 120]] },
      { color: '#000000', closed: true, pts: [[0, 220], [40, 220], [40, 260], [0, 260], [0, 220]] },
      { color: '#000000', closed: true, pts: [[220, 220], [260, 220], [260, 260], [220, 260], [220, 220]] }
    ]
  };
  const base = () => KaryaCNCLib.normalizeParams({
    machine: { mode: 'cnc' },
    cut: { repeat: 1 },
    tabs: { enabled: false },
    drill: { autoConvert: false }
  });

  const pOff = base(); pOff.sort.safeCut = false;
  const pOn = base(); pOn.sort.safeCut = true;
  const resOff = KaryaCNCLib.generate(job, pOff);
  const resOn = KaryaCNCLib.generate(job, pOn);

  function cutRuns(moves) {
    const runs = [];
    let cur = null;
    for (const m of moves) {
      if (m.isRapid) {
        if (cur) runs.push(cur);
        cur = null;
        continue;
      }
      if (m.type !== 'cut_out' && m.type !== 'cut_in') continue;
      if (!cur) cur = { start: [m.x1, m.y1], end: [m.x2, m.y2], pts: [] };
      cur.pts.push([m.x1, m.y1], [m.x2, m.y2]);
      cur.end = [m.x2, m.y2];
    }
    if (cur) runs.push(cur);
    for (const r of runs) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      const seen = new Set();
      const verts = [];
      for (const p of r.pts) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
        const k = p[0].toFixed(4) + ',' + p[1].toFixed(4);
        if (!seen.has(k)) { seen.add(k); verts.push([p[0], p[1]]); }
      }
      r.vertices = verts;
      // Bounding-box centre is invariant under start-point rotation.
      r.center = [(minX + maxX) * 0.5, (minY + maxY) * 0.5];
    }
    return runs;
  }

  const offRuns = cutRuns(resOff.moves);
  const onRuns = cutRuns(resOn.moves);

  check('both generate all 5 contours', offRuns.length === 5 && onRuns.length === 5);
  check('same contour order (matched by centroid)',
    offRuns.length === onRuns.length &&
    onRuns.every((r, i) => d(r.center, offRuns[i].center) < 1e-6));

  let travelOff = 0, travelOn = 0;
  for (let i = 0; i < offRuns.length - 1; i++) travelOff += d(offRuns[i].end, offRuns[i + 1].start);
  for (let i = 0; i < onRuns.length - 1; i++) travelOn += d(onRuns[i].end, onRuns[i + 1].start);
  check('safe cut reduces total inter-contour rapid travel',
    travelOn < travelOff - 1e-3,
    travelOn.toFixed(3) + ' < ' + travelOff.toFixed(3));

  // Every non-last contour exits exactly on one of its own vertices (seam moved
  // to the polygon, never to a stray/interpolated point).
  const allSeamOnVerts = onRuns.slice(0, -1).every(r => {
    return r.vertices.some(v => d(v, r.end) < 1e-6);
  });
  check('safe cut: every exit seam lies on its own contour vertex', allSeamOnVerts);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

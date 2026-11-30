'use strict';
// Reproduces the real boolfail.sketch scenario: one Art (target, picked first)
// plus two polyline "curves" that are stored as many line entities (tool).
// The container boolean must chain the line curves into closed loops and cut the
// art with them — not fail with "Tool has no usable geometry".
//
// Run: node testing/boolfail_file_probe.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  -> ' + extra : '')); }
};

const CLIP = require(path.join(__dirname, '..', 'tools', 'clipper.js'));
function signedAreaPts(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}
function pointInPoly(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if (((yi > pt.y) !== (yj > pt.y)) && (pt.x < ((xj - xi) * (pt.y - yi)) / ((yj - yi) || 1e-12) + xi)) inside = !inside;
  }
  return inside;
}
function interiorProbe(poly) {
  let cx = 0, cy = 0;
  for (const p of poly) { cx += p.x; cy += p.y; }
  return { x: cx / poly.length, y: cy / poly.length };
}

const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'boolfail.sketch'), 'utf8'));
const st = doc.state;
// .sketch stores points as [x, y] arrays; the app runtime uses {x, y}.
const pointsObj = {};
for (const id of Object.keys(st.points || {})) {
  const p = st.points[id];
  pointsObj[id] = Array.isArray(p) ? { x: p[0], y: p[1] } : p;
}
const P = (id) => (pointsObj[+id] || null);

// Build the Art's world contours from its frame points + fractional contours.
const artEnt = Object.values(st.entities).find(e => e.type === 'art');
const p0 = P(artEnt.p0), pw = P(artEnt.pw), ph = P(artEnt.ph);
const w = pw.x - p0.x, h = ph.y - p0.y;
const artWorldContours = (artEnt.contours || []).map(loop => ({
  pts: loop.map(([u, v]) => ({ x: p0.x + u * w, y: p0.y + v * h })),
  closed: true
}));
const guideIds = new Set((artEnt.guide || []).map(Number));
const lineEnts = Object.values(st.entities).filter(e => e.type === 'line' && !guideIds.has(+e.id));

// --- harness --------------------------------------------------------------
const world = {
  state: { points: pointsObj, entities: {}, constraints: {}, layers: [{ id: 1, name: 'L', visible: true, locked: false }], nextId: 200000 },
  ui: { selection: [], activeLayer: 1, raw: null },
  settings: { booleanFit: 'poly', curveFitTol: 0.2, curveSharpAngle: 25 },
  toasts: [], history: 0, commits: 0, removed: [],
  newId: () => ++world.state.nextId,
  toast: (m) => world.toasts.push(String(m)),
  pushHistory: () => { world.history++; },
  commit: () => { world.commits++; },
  invalidateLoops: () => {},
  removeEntities: (ids) => { for (const id of ids) { delete world.state.entities[+id]; world.removed.push(+id); } },
  colorOf: (e) => (e && e.color) || '#000000',
  entityWorldPolylines: (e) => {
    if (!e) return [];
    if (e._probePolys) return e._probePolys.map(pts => ({ pts, closed: true }));
    if (e.type === 'art') return artWorldContours;
    if (e.type === 'line' && e.a != null && e.b != null) {
      const a = P(e.a), b = P(e.b);
      if (a && b) return [{ pts: [{ x: a.x, y: a.y }, { x: b.x, y: b.y }], closed: false }];
    }
    if (e.type === 'spline' && Array.isArray(e.pts)) {
      const ps = e.pts.map(pid => P(pid)).filter(Boolean);
      if (ps.length >= 3) return [{ pts: ps.map(p => ({ x: p.x, y: p.y })), closed: !!e.closed }];
    }
    return [];
  },
  signedAreaPts,
  pointInPoly,
  interiorProbe,
  clipperLib: () => CLIP,
  OFFSET_SCALE: 1000,
  OFFSET_PRECISION: 0.001,
  addPanelEntity: (pts, color) => {
    const id = world.newId();
    world.state.entities[id] = { id, type: 'panel', pts, color };
    return id;
  },
  addFittedSpline: (pts, color) => world.addPanelEntity(pts, color),
  ownedGuideIds: () => new Set(),
  entityEditable: () => true,
  orderLoopsBySelection: (a) => a,
  loopsByRecency: (a) => a,
  pickedLoops: () => [],
  dedupeLoops: (a) => a,
  loopsSameRegion: () => false,
  clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
  fmt: (v) => String(Math.round(v * 100) / 100),
  arcData: () => null, norm2pi: (a) => a, ensureSplineHandles: () => {},
  entityPointIds: () => [], autoHandles: () => [], circleData: () => null,
  pointAtWorld: () => null, privatePoint: (x, y) => { const id = world.newId(); world.state.points[id] = { x, y }; return id; },
  wrapPi: (a) => a, arcCubicNodes: () => [], render: () => {}, loopEntities: (l) => l && l.entities || []
};

const fakeWindow = { MiniSketchModules: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'boolean-engine.js'), 'utf8'), { window: fakeWindow, console });
const api = fakeWindow.MiniSketchModules['boolean'](world);

// Art first (target), then every line entity of the two curves (tool).
const artWrapper = Object.assign({}, artEnt, { _probePolys: artWorldContours.map(c => c.pts) });
const ents = [artWrapper].concat(lineEnts.map(l => Object.assign({}, l)));
console.log('  ents:', ents.length, '(1 art +', lineEnts.length, 'line segments)');
console.log('  artWorldContours length:', artWorldContours.length, 'min pts:', Math.min.apply(null, artWorldContours.map(c => c.pts.length)));
console.log('  mock entityWorldPolylines(art) length:', world.entityWorldPolylines(artWrapper).length);

api.runContainerBoolean('cut', ents, false, false);

console.log('  toasts:', world.toasts.join(' | '));
check('no "Tool has no usable geometry" toast',
  !world.toasts.some(t => t.indexOf('Tool has no usable geometry') >= 0),
  world.toasts.join(' | '));

const resultEntities = Object.values(world.state.entities).filter(e => e.type === 'panel');
check('cut produced result rings', resultEntities.length >= 2, String(resultEntities.length));

const box = (e) => ({
  minX: Math.min.apply(null, e.pts.map(p => p.x)), maxX: Math.max.apply(null, e.pts.map(p => p.x)),
  minY: Math.min.apply(null, e.pts.map(p => p.y)), maxY: Math.max.apply(null, e.pts.map(p => p.y))
});
const area = (e) => { const b = box(e); return (b.maxX - b.minX) * (b.maxY - b.minY); };
const outer = resultEntities.slice().sort((a, b) => area(b) - area(a))[0];
const innerRings = resultEntities.filter(e => e !== outer);
check('outer result is bigger than every inner ring (holes cut through)',
  innerRings.every(e => area(e) < area(outer)),
  JSON.stringify(innerRings.map(e => area(e).toFixed(0))) + ' vs outer ' + area(outer).toFixed(0));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

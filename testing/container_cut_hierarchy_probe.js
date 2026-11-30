'use strict';
// Probe: container boolean cut (Art × Art) must respect the containment
// hierarchy inside each Art — an inner shape is a HOLE, not another solid to
// union. Classic failure: a ring tool (two concentric circles) is unioned as a
// filled disc, so the cut punches a full round hole and drops the "island" that
// should survive inside it.
//
// Run: node testing/container_cut_hierarchy_probe.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  -> ' + extra : '')); }
};

const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'boolean-engine.js'), 'utf8');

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

function circlePts(cx, cy, r, n) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}
function rectPts(x0, y0, x1, y1) {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

// --- minimal host harness ------------------------------------------------
const world = {
  state: { points: {}, entities: {}, constraints: {}, layers: [{ id: 1, name: 'L', visible: true, locked: false }], nextId: 500 },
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
  entityWorldPolylines: (e) => (e && e._probePolys)
    ? e._probePolys.map(pts => ({ pts, closed: true }))
    : [],
  signedAreaPts,
  pointInPoly,
  interiorProbe,
  clipperLib: () => require(path.join(__dirname, '..', 'tools', 'clipper.js')),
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
  P: (id) => world.state.points[+id] || null,
  arcData: () => null, norm2pi: (a) => a, ensureSplineHandles: () => {},
  entityPointIds: () => [], autoHandles: () => [], circleData: () => null,
  pointAtWorld: () => null, privatePoint: (x, y) => { const id = world.newId(); world.state.points[id] = { x, y }; return id; },
  wrapPi: (a) => a, arcCubicNodes: () => [], render: () => {}, loopEntities: (l) => l && l.entities || []
};

const fakeWindow = { MiniSketchModules: {} };
vm.runInNewContext(src, { window: fakeWindow, console });
const initBoolean = fakeWindow.MiniSketchModules['boolean'];
const api = initBoolean(world);

// --- shapes ---------------------------------------------------------------
// Target: filled 200×200 square (0,0)-(200,200)
const targetArt = { id: 1, type: 'art', color: '#000000', _probePolys: [rectPts(0, 0, 200, 200)] };
// Tool: ring — outer circle r=50 + inner circle r=25, same centre (100,100).
// Correct hierarchy => inner circle is a hole => tool is a donut.
const toolArt = { id: 2, type: 'art', color: '#000000', _probePolys: [circlePts(100, 100, 50, 72), circlePts(100, 100, 25, 72)] };

api.runContainerBoolean('cut', [targetArt, toolArt], false, false);

const resultEntities = Object.values(world.state.entities).filter(e => e.type === 'panel');
console.log('  result entities:', resultEntities.length);
console.log('  toasts:', world.toasts.join(' | '));

// Expect the cut of a square by a DONUT tool to keep the inner island: the
// output should contain >1 contour, and at least one contour entirely within
// the r=25 disc (the survived core at 100,100).
check('cut ran and produced at least 2 rings (outer + inner island)',
  resultEntities.length >= 2, String(resultEntities.length));

// Expected result geometry: outer rectangle, then the r≈50 hole the donut
// tool leaves, then the r≈25 island that survives inside that hole. If the
// tool were (wrongly) unioned as a filled disc, the cut would drop the island
// and only 2 rings would come out — exactly the bug being guarded against.
const ringInfo = resultEntities.map(e => ({
  pts: e.pts,
  minX: Math.min.apply(null, e.pts.map(p => p.x)),
  maxX: Math.max.apply(null, e.pts.map(p => p.x)),
  minY: Math.min.apply(null, e.pts.map(p => p.y)),
  maxY: Math.max.apply(null, e.pts.map(p => p.y))
})).sort((a, b) => ((b.maxX - b.minX) * (b.maxY - b.minY)) - ((a.maxX - a.minX) * (a.maxY - a.minY)));

check('result has exactly 3 rings (outer + hole + island)',
  ringInfo.length === 3, String(ringInfo.length));

const nested = (inner, outer) =>
  inner.minX > outer.minX && inner.maxX < outer.maxX && inner.minY > outer.minY && inner.maxY < outer.maxY;

const outerR = ringInfo[0], holeR = ringInfo[1], islandR = ringInfo[2];
check('hole sits inside the outer ring', nested(holeR, outerR));
check('island sits inside the hole', nested(islandR, holeR));
check('island is small (r≈25, not a filled r≈50 disc)',
  (islandR.maxX - islandR.minX) < 55 && (islandR.maxY - islandR.minY) < 55,
  String(islandR.maxX - islandR.minX) + 'x' + String(islandR.maxY - islandR.minY));

// --- case 2: Art (target) × plain curve path (tool) -------------------------
// A single closed spline (a curve) must work as the cut tool against an Art.
function resetWorld() {
  world.state.entities = {};
  world.state.points = {};
  world.state.constraints = {};
  world.toasts = [];
  world.removed = [];
}
{
  resetWorld();
  const artT = { id: 10, type: 'art', color: '#000000', _probePolys: [rectPts(0, 0, 200, 200)] };
  const curveTool = { id: 11, type: 'spline', closed: true, color: '#000000', _probePolys: [circlePts(100, 100, 40, 72)] };
  api.runContainerBoolean('cut', [artT, curveTool], false, false);
  const ents = Object.values(world.state.entities).filter(e => e.type === 'panel');
  check('art × plain-curve cut produces 2 rings (outer + hole)',
    ents.length === 2,
    String(ents.length) + ' :: ' + JSON.stringify(ents.map(e => e.pts.length)));
  const box = (e) => ({
    minX: Math.min.apply(null, e.pts.map(p => p.x)), maxX: Math.max.apply(null, e.pts.map(p => p.x)),
    minY: Math.min.apply(null, e.pts.map(p => p.y)), maxY: Math.max.apply(null, e.pts.map(p => p.y))
  });
  const area = (e) => { const b = box(e); return (b.maxX - b.minX) * (b.maxY - b.minY); };
  const byArea = ents.slice().sort((a, b) => area(b) - area(a));
  const outer = byArea[0], hole = byArea[1];
  const bOuter = box(outer), bHole = box(hole);
  check('curve hole sits inside the art target',
    bHole.minX > bOuter.minX && bHole.maxX < bOuter.maxX && bHole.minY > bOuter.minY && bHole.maxY < bOuter.maxY,
    JSON.stringify({ outer: bOuter, hole: bHole }));
  check('curve hole radius ≈ 40 (not the whole square)',
    (bHole.maxX - bHole.minX) < 85 && (bHole.maxY - bHole.minY) < 85,
    String(bHole.maxX - bHole.minX) + 'x' + String(bHole.maxY - bHole.minY));
}

// --- case 3: UNION must include EVERY picked entity (no separate tool) ------
{
  resetWorld();
  const artRect = { id: 20, type: 'art', color: '#000000', _probePolys: [rectPts(0, 0, 100, 100)] };
  const curveBulge = { id: 21, type: 'spline', closed: true, color: '#000000', _probePolys: [circlePts(75, 50, 60, 72)] };
  api.runContainerBoolean('union', [artRect, curveBulge], false, false);
  const ents = Object.values(world.state.entities).filter(e => e.type === 'panel');
  check('union merges art + curve into one ring', ents.length === 1, String(ents.length));
  if (ents.length === 1) {
    const xs = ents[0].pts.map(p => p.x), ys = ents[0].pts.map(p => p.y);
    const maxX = Math.max.apply(null, xs), minX = Math.min.apply(null, xs);
    const maxY = Math.max.apply(null, ys), minY = Math.min.apply(null, ys);
    const area = (maxX - minX) * (maxY - minY);
    check('union result extends to the curve (maxX > 100)', maxX > 100, String(maxX));
    check('union result area is larger than the art alone (> 10000)', area > 10000, String(area));
  }
}

// --- case 4: tool whose world-contour sampler is empty falls back to its pts -
{
  resetWorld();
  const ptsIds = [];   // point id list for the tool curve
  for (const p of rectPts(60, 60, 140, 140)) ptsIds.push(world.privatePoint(p.x, p.y));
  const artT = { id: 30, type: 'art', color: '#000000', _probePolys: [rectPts(0, 0, 200, 200)] };
  const curveFallback = { id: 31, type: 'spline', closed: true, pts: ptsIds, _probePolys: [] };
  api.runContainerBoolean('cut', [artT, curveFallback], false, false);
  const ents = Object.values(world.state.entities).filter(e => e.type === 'panel');
  check('cut with point-id fallback tool produces 2 rings', ents.length === 2, String(ents.length));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

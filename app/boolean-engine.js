// MiniKarya lazy feature module: boolean
window.MiniKaryaModules = window.MiniKaryaModules || Object.create(null);
window.MiniKaryaModules["boolean"] = function init_boolean(_H) {
  'use strict';
  const {
    P, arcData, norm2pi, ensureSplineHandles, entityPointIds, autoHandles, circleData, pointAtWorld, privatePoint, wrapPi, newId, ui, addPanelEntity, arcCubicNodes, interiorProbe, pointInPoly, invalidateLoops, render, toast, colorOf, loopEntities, pushHistory, commit, removeEntities, entityWorldPolylines, signedAreaPts, clipperLib, OFFSET_SCALE, OFFSET_PRECISION, settings, addFittedSpline, ownedGuideIds, entityEditable, orderLoopsBySelection, loopsByRecency, pickedLoops, dedupeLoops, loopsSameRegion, clamp, fmt,
    textExactLoopsWorld, artCurveSource, artContoursWorld, arrayInstanceOffsets, arrayXformPoint, explodeArrayToCurves
  } = _H;

  // --- Exact bezier boolean (PathBool) ---------------------------------------
  // tools/path-bool.js (vendored, MIT — github.com/r-flash/PathBool.js) runs
  // the boolean straight on lines, arcs and cubics: no flatten to a polygon,
  // no Clipper integer rounding, no fit-back — the result keeps the exact
  // shape (and the exact corner positions) the constraints were put on. When
  // the library is missing, or the setting asks for it, cmdBoolean still falls
  // back to the legacy Clipper path below.
  function pathBoolLib() {
    return (typeof window !== 'undefined' && window.PathBool) || null;
  }

  const BOOL_EPS = 1e-6;

  // One loop (a getLoops() result) as absolute PathBool commands. Segments
  // stay exact: a line is an L, an arc is an A, a spline span is a C built
  // from its real handles. Arc commands follow SVG semantics, but PathBool
  // computes them in plain math coordinates, so sweep flag 1 draws
  // counter-clockwise in our y-up world (verified against the library).
  // THE winding rule, in one place. A closed ring is a solid and must enter
  // the boolean counter-clockwise; a ring drawn (or produced by a previous
  // boolean) clockwise has to be reversed first, otherwise the NEXT operation
  // reads it inside-out and returns garbage. Reversal is: ring reversed, and
  // the out/in handle arrays TRADED (a span [P0,O,I,P1] walked backwards reads
  // [P1,I,O,P0] — swapping only the array order attaches every handle to the
  // wrong node and folds the curve over itself).
  // Returns true when the entity was flipped.
  function normalizeSplineWinding(e) {
    if (!e || e.type !== 'spline' || !e.closed || !e.pts || e.pts.length < 3) return false;
    const ps = e.pts.map(pid => P(pid)).filter(Boolean);
    if (ps.length !== e.pts.length) return false;
    let ar = 0;
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i], b = ps[(i + 1) % ps.length];
      ar += a.x * b.y - b.x * a.y;
    }
    if (ar >= 0) return false;                       // already counter-clockwise
    const o = e.hs && e.hs.o, ii = e.hs && e.hs.i;
    e.pts = e.pts.slice().reverse();
    if (o && ii && o.length === ps.length && ii.length === ps.length) {
      e.hs = { o: ii.slice().reverse(), i: o.slice().reverse() };
    }
    return true;
  }

  function loopToBoolCommands(loop) {
    const segs = [];
    const lineEndsOf = (e) => {
      const a = P(e.a), b = P(e.b);
      return a && b ? [a, b] : null;
    };
    const arcSeg = (e, forward) => {
      const ad = arcData(e);
      if (!ad) return false;
      const s = P(e.s), en = P(e.e);
      if (!s || !en) return false;
      const a0 = Math.atan2(s.y - ad.c.y, s.x - ad.c.x);
      const a1 = Math.atan2(en.y - ad.c.y, en.x - ad.c.x);
      if (forward) segs.push({ k: 'A', c: ad.c, r: ad.r, sa: a0, ea: a0 + norm2pi(a1 - a0), ccw: true });
      // backwards along the same arc = clockwise by the arc's OWN sweep
      // (norm2pi(a1 - a0)); using norm2pi(a0 - a1) here swept the complement
      // and landed the end point mirrored, leaving the ring open
      else segs.push({ k: 'A', c: ad.c, r: ad.r, sa: a1, ea: a1 - norm2pi(a1 - a0), ccw: false });
      return true;
    };
    const cubicSegs = (e, forward, closed) => {
      ensureSplineHandles(e);
      let cps = entityPointIds(e).map(id => P(id)).filter(Boolean);
      if (cps.length < 2) return false;
      // an imported outline often repeats its first node as an explicit
      // closing node: that duplicate would become a zero-length span, and a
      // zero-length edge makes PathBoolean's face flagging throw
      if (closed && cps.length > 2 &&
          Math.hypot(cps[0].x - cps[cps.length - 1].x, cps[0].y - cps[cps.length - 1].y) < 1e-7) {
        cps = cps.slice(0, -1);
      }
      const hs = e.hs || autoHandles(cps, !!closed);
      const n = cps.length;
      const nsegs = closed ? n : n - 1;
      const spans = [];
      for (let s = 0; s < nsegs; s++) {
        const j = closed ? (s + 1) % n : s + 1;
        const p0 = cps[s], c1 = hs.o[s] || cps[s], c2 = hs.i[j] || cps[j], p3 = cps[j];
        // skip degenerate spans (all four points on one spot)
        if (Math.hypot(p3.x - p0.x, p3.y - p0.y) < 1e-9 &&
            Math.hypot(c1.x - p0.x, c1.y - p0.y) < 1e-9 &&
            Math.hypot(c2.x - p0.x, c2.y - p0.y) < 1e-9) continue;
        spans.push([p0, c1, c2, p3]);
      }
      if (!spans.length) return false;
      if (!forward) {
        spans.reverse();
        for (const sp of spans) sp.reverse();   // [P3,P2,P1,P0] traverses backwards
      }
      for (const sp of spans) segs.push({ k: 'C', a: sp[0], c1: sp[1], c2: sp[2], b: sp[3], raw: sp });
      return true;
    };
    if (loop.circle) {
      const e = _H.state.entities[loop.entity];
      const cd = e && circleData(e);
      if (!cd) return null;
      // a full circle is two half arcs: a single A from a point to itself is
      // degenerate in the SVG arc model
      segs.push({ k: 'A', c: cd.c, r: cd.r, sa: 0, ea: Math.PI, ccw: true });
      segs.push({ k: 'A', c: cd.c, r: cd.r, sa: Math.PI, ea: Math.PI * 2, ccw: true });
    } else if (loop.splineEntity != null) {
      const e = _H.state.entities[loop.splineEntity];
      if (!e) return null;
      normalizeSplineWinding(e);
      if (!cubicSegs(e, true, true)) return null;
    } else {
      for (const step of (loop.steps || [])) {
        const e = _H.state.entities[step.edge.entity];
        if (!e) return null;
        const forward = step.from === step.edge.aNode;
        if (e.type === 'line') {
          const ends = lineEndsOf(e);
          if (!ends) return null;
          const [a, b] = forward ? ends : [ends[1], ends[0]];
          segs.push({ k: 'L', a, b });
        } else if (e.type === 'arc') {
          if (!arcSeg(e, forward)) return null;
        } else if (e.type === 'spline') {
          if (!cubicSegs(e, forward, false)) return null;
        } else return null;
      }
    }
    if (segs.length < 2) return null;
    // Same rule as the Clipper path: every picked loop is a solid, so each
    // one enters the operation wound positively — under NonZero opposite
    // windings would cancel inside their overlap. The sign authority is the
    // loop's OWN dense poly (getLoops samples it): the shoelace over a
    // bezier's control polygon can mis-sign a lightly-curved loop whose
    // handles bulge the other way, which is exactly the CW-drawn-loop bug
    // (CCW worked, CW produced garbage).
    let area = null;
    if (loop.poly && loop.poly.length >= 3) {
      let ar = 0;
      const P = loop.poly;
      for (let i = 0; i < P.length; i++) {
        const a = P[i], b = P[(i + 1) % P.length];
        ar += a.x * b.y - b.x * a.y;
      }
      area = ar / 2;
    }
    if (area == null) area = (() => {
      let ar = 0, prev = null;
      const step = (p) => {
        if (prev) ar += prev.x * p.y - p.x * prev.y;
        prev = p;
      };
      for (const s of segs) {
        step(s.k === 'A'
          ? { x: s.c.x + Math.cos(s.sa) * s.r, y: s.c.y + Math.sin(s.sa) * s.r }
          : s.a);
        const n = s.k === 'L' ? 1 : 16;
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          if (s.k === 'L') step(s.b);
          else if (s.k === 'C') {
            const u = 1 - t;
            step({
              x: u * u * u * s.a.x + 3 * u * u * t * s.c1.x + 3 * u * t * t * s.c2.x + t * t * t * s.b.x,
              y: u * u * u * s.a.y + 3 * u * u * t * s.c1.y + 3 * u * t * t * s.c2.y + t * t * t * s.b.y
            });
          } else step({ x: s.c.x + Math.cos(s.sa + (s.ea - s.sa) * t) * s.r, y: s.c.y + Math.sin(s.sa + (s.ea - s.sa) * t) * s.r });
        }
      }
      return ar / 2;
    })();
    if (area < 0) {
      segs.reverse();
      for (const s of segs) {
        if (s.k === 'L') { const t = s.a; s.a = s.b; s.b = t; }
        else if (s.k === 'C') {
          // reverse the cubic by re-deriving its points from the raw node
          // order, NOT by swapping the built fields: swapping c1/c2 here
          // attaches each handle to the WRONG node (the handle drawn at node
          // N's "out" side ends up on the previous node's span), which is
          // exactly the mangled-curves bug on CW-drawn loops. Cubic span was
          // stored as {a, c1, c2, b}; s.raw = [p0, o, i, p3] by cubicSegs.
          if (s.raw) {
            const [p0, o, i, p3] = s.raw;
            s.a = p3; s.b = p0; s.c1 = i; s.c2 = o;
          } else {
            const t = s.a; s.a = s.b; s.b = s.c2; s.c2 = s.c1; s.c1 = t;
          }
        }
        else { const t = s.sa; s.sa = s.ea; s.ea = t; s.ccw = !s.ccw; }
      }
    }
    const start = segs[0].k === 'A'
      ? { x: segs[0].c.x + Math.cos(segs[0].sa) * segs[0].r, y: segs[0].c.y + Math.sin(segs[0].sa) * segs[0].r }
      : segs[0].a;
    const cmds = [['M', [start.x, start.y]]];
    let lastOut = start;
    for (const s of segs) {
      // zero-length segments of any kind make PathBoolean's face flagging
      // throw — drop them before they reach the library
      const end = s.k === 'L' ? s.b
        : s.k === 'C' ? s.b
        : { x: s.c.x + Math.cos(s.ea) * s.r, y: s.c.y + Math.sin(s.ea) * s.r };
      const c1 = s.k === 'C' ? s.c1 : end, c2 = s.k === 'C' ? s.c2 : end;
      if (Math.hypot(end.x - lastOut.x, end.y - lastOut.y) < 1e-9 &&
          Math.hypot(c1.x - lastOut.x, c1.y - lastOut.y) < 1e-9 &&
          Math.hypot(c2.x - lastOut.x, c2.y - lastOut.y) < 1e-9) continue;
      if (s.k === 'L') cmds.push(['L', [s.b.x, s.b.y]]);
      else if (s.k === 'C') cmds.push(['C', [s.c1.x, s.c1.y], [s.c2.x, s.c2.y], [s.b.x, s.b.y]]);
      // both flags NUMERIC: PathBool compares fA === fS strictly, so a boolean
      // large-arc next to a numeric sweep never matches and every major arc
      // reads as its mirrored minor
      else cmds.push(['A', s.r, s.r, 0, Math.abs(s.ea - s.sa) > Math.PI + 1e-9 ? 1 : 0, s.ccw ? 1 : 0,
        [s.c.x + Math.cos(s.ea) * s.r, s.c.y + Math.sin(s.ea) * s.r]]);
      lastOut = end;
    }
    if (cmds.length < 3) return null;
    cmds.push(['Z']);
    return cmds;
  }

  // SVG arc (endpoint form) -> centre form, in plain math coordinates:
  // returns { cx, cy, a0, da } or null. r must be a true circle radius
  // (rx === ry); callers fall back to a cubic conversion otherwise.
  function boolArcCenter(sx, sy, ex, ey, r, large, sweep) {
    // SVG spec centre parameterisation, in plain math coordinates (verified
    // against PathBool's own arc sampling: sweep flag 1 = CCW here)
    const x1p = (sx - ex) / 2, y1p = (sy - ey) / 2;
    const den = x1p * x1p + y1p * y1p;
    if (den < 1e-18) return null;
    let rr = r;
    if (rr * rr < den) rr = Math.sqrt(den) * (1 + 1e-12);   // radii scaled up per spec
    const sign = (large === !!sweep) ? -1 : 1;
    const coef = Math.sqrt(Math.max(0, (rr * rr - den) / den));
    const cx = sign * coef * y1p + (sx + ex) / 2;
    const cy = -sign * coef * x1p + (sy + ey) / 2;
    const a0 = Math.atan2(sy - cy, sx - cx);
    let da = Math.atan2(ey - cy, ex - cx) - a0;
    if (!!sweep && da < 0) da += Math.PI * 2;
    if (!sweep && da > 0) da -= Math.PI * 2;
    return { cx, cy, a0, da, r: rr };
  }

  // The boolean result paths -> real entities. Arc segments come back as arc
  // entities (consecutive ones on the same circle merged), line/cubic runs as
  // one closed-or-open spline with true handles. Runs meet at shared points,
  // so the loop graph stays connected. A corner that coincides with an old
  // loop point lands on that SAME point id (pointAtWorld), which is what
  // keeps point-anchored constraints alive across the operation.
  //
  // `avoid` lists point ids the result must NOT weld onto — the kept tool's
  // points in cut-keep mode (Ctrl+Shift+- / Shift+click Cut). Welding a result
  // corner onto a kept tool corner tied the two together, so dragging the tool
  // dragged the result with it (and the other way). Fresh points are created
  // there instead.
  function boolPathsToEntities(PB, resultPaths, color, avoid) {
    const shared = new Map();
    const madeIds = [];
    const avoidSet = avoid && avoid.size ? avoid : null;
    // PathBool.get() returns regions: [[contour, contour, …], …] — flatten to a
    // plain contour list so each face (outer AND holes) becomes its own entity.
    // A "contour" may be either command segments (["L", a, b], …) or a raw
    // point list ([[x,y], …]); detect regions only when the inner arrays hold
    // nested content (segments/points), never plain numeric pairs.
    const flatPaths = [];
    for (const p of resultPaths || []) {
      if (Array.isArray(p) && p.length && Array.isArray(p[0]) &&
          (typeof p[0][0] === 'string' || (Array.isArray(p[0][0]) && p[0][0].length && typeof p[0][0][0] !== 'number'))) {
        for (const pp of p) flatPaths.push(pp);
      } else if (Array.isArray(p)) {
        flatPaths.push(p);
      }
    }
    // Normalize a contour to command segments, accepting both the command-tuple
    // form and the raw point-list form.
    const toSegs = (path) => {
      const out = [];
      let prev = null;
      for (const item of path) {
        if (item && typeof item === 'object' && typeof item[0] === 'string') {
          out.push(item);
        } else if (Array.isArray(item) && item.length >= 2 &&
                   typeof item[0] === 'number' && typeof item[1] === 'number') {
          const p = [item[0], item[1]];
          if (prev) out.push(['L', prev, p]);
          prev = p;
        }
      }
      return out;
    };
    const pidAt = (x, y) => {
      const key = Math.round(x / BOOL_EPS) + ',' + Math.round(y / BOOL_EPS);
      if (shared.has(key)) return shared.get(key);
      let id = pointAtWorld(x, y, color);
      if (avoidSet && avoidSet.has(id)) {
        id = privatePoint(x, y);   // a fresh point: never weld onto the kept tool
        _H.state.points[id].x = x; _H.state.points[id].y = y;
      }
      shared.set(key, id);
      return id;
    };
    const endPointOf = (seg) => {
      if (seg[0] === 'L') return seg[2];
      if (seg[0] === 'C') return seg[4];
      if (seg[0] === 'Q') return seg[3];
      return seg[7];
    };
    const addArcRun = (run) => {
      // merge consecutive arcs sitting on the same circle
      const merged = [];
      for (const seg of run) {
        const st = seg[1], en = seg[7];
        const cc = boolArcCenter(st[0], st[1], en[0], en[1], seg[2], seg[5], seg[6]);
        if (!cc) return false;
        const last = merged[merged.length - 1];
        if (last && Math.abs(last.da + cc.da) < Math.PI * 2 - 1e-6 &&
            Math.hypot(last.cx - cc.cx, last.cy - cc.cy) < 1e-6 &&
            Math.abs(last.r - cc.r) < 1e-6 &&
            Math.abs(wrapPi((cc.a0 - (last.a0 + last.da)))) < 1e-6) {
          last.da += cc.da;
          last.en = en;
          continue;
        }
        merged.push({ cx: cc.cx, cy: cc.cy, r: cc.r, a0: cc.a0, da: cc.da, st, en });
      }
      for (const m of merged) {
        if (Math.abs(m.da) < 1e-9) continue;
        // minikarya arcs always read counter-clockwise (arcData uses
        // norm2pi), so a clockwise result arc is stored start-for-end — the
        // shape stays exactly the same swept arc
        const ccw = m.da > 0;
        const from = ccw ? m.st : m.en;
        const to = ccw ? m.en : m.st;
        const sId = pidAt(from[0], from[1]);
        const eId = pidAt(to[0], to[1]);
        const cId = pidAt(m.cx, m.cy);
        if (sId === eId) return false;   // a full circle arc: keep as two halves
        const id = newId();
        _H.state.entities[id] = { id, type: 'arc', c: cId, s: sId, e: eId, color, layer: ui.activeLayer };
        madeIds.push(id);
      }
      return true;
    };
    const addCurveRun = (run, runsWholeSubpath) => {
      const nodes = [];
      for (const seg of run) {
        const st = seg[1], k = seg[0];
        if (!nodes.length) nodes.push({ x: st[0], y: st[1], o: null, i: null });
        const last = nodes[nodes.length - 1];
        let en;
        if (k === 'C') {
          en = seg[4];
          if (Math.hypot(en[0] - last.x, en[1] - last.y) < 1e-12) continue;
          last.o = { x: seg[2][0], y: seg[2][1] };
          nodes.push({ x: en[0], y: en[1], o: null, i: { x: seg[3][0], y: seg[3][1] } });
        } else if (k === 'Q') {
          // elevate the quadratic to a cubic so splines stay uniform
          en = seg[3];
          const cp = seg[2];
          const c1x = last.x + (cp[0] - last.x) * 2 / 3, c1y = last.y + (cp[1] - last.y) * 2 / 3;
          const c2x = en[0] + (cp[0] - en[0]) * 2 / 3, c2y = en[1] + (cp[1] - en[1]) * 2 / 3;
          last.o = { x: c1x, y: c1y };
          nodes.push({ x: en[0], y: en[1], o: null, i: { x: c2x, y: c2y } });
        } else {
          en = seg[2];
          if (Math.hypot(en[0] - last.x, en[1] - last.y) < 1e-12) continue;
          nodes.push({ x: en[0], y: en[1], o: null, i: null });   // a corner
        }
      }
      if (nodes.length < 2) return false;
      let closed = false;
      const first = nodes[0], lastNode = nodes[nodes.length - 1];
      if (runsWholeSubpath && nodes.length > 2 &&
          Math.hypot(first.x - lastNode.x, first.y - lastNode.y) < BOOL_EPS) {
        // a closed chain: drop the duplicate closing node, its incoming
        // handle becomes the wrap handle of the first node
        first.i = lastNode.i || first.i;
        nodes.pop();
        closed = true;
      }
      const pids = nodes.map(n => pidAt(n.x, n.y));
      for (let i = 1; i < pids.length; i++) if (pids[i] === pids[i - 1]) return false;
      const id = newId();
      const ent = {
        id, type: 'spline', pts: pids,
        hs: {
          o: nodes.map(n => (n.o ? { x: n.o.x, y: n.o.y } : null)),
          i: nodes.map(n => (n.i ? { x: n.i.x, y: n.i.y } : null))
        },
        color, layer: ui.activeLayer
      };
      if (closed) ent.closed = true;
      _H.state.entities[id] = ent;
      madeIds.push(id);
      return true;
    };
    for (const path of resultPaths) {
      // split into subpaths: a new one starts wherever a segment does not
      // continue the previous one
      const subs = [];
      let cur = null;
      for (const seg of path) {
        const st = seg[1];
        if (!cur || Math.hypot(cur.end[0] - st[0], cur.end[1] - st[1]) > BOOL_EPS) {
          cur = { segs: [], end: st };
          subs.push(cur);
        }
        cur.segs.push(seg);
        cur.end = endPointOf(seg);
      }
      for (const sub of subs) {
        if (sub.segs.length < 2) continue;
        if (Math.hypot(sub.end[0] - sub.segs[0][1][0], sub.end[1] - sub.segs[0][1][1]) > BOOL_EPS) continue;
        // group into runs: consecutive A segments vs the rest
        const runs = [];
        for (const seg of sub.segs) {
          const k = seg[0] === 'A' ? 'A' : 'C';
          if (!runs.length || runs[runs.length - 1].k !== k) runs.push({ k, segs: [] });
          runs[runs.length - 1].segs.push(seg);
        }
        let ok = true;
        for (const run of runs) {
          const whole = runs.length === 1;
          ok = run.k === 'A' ? addArcRun(run.segs) : addCurveRun(run.segs, whole);
          if (!ok) break;
        }
        if (!ok) {
          const pts = [];
          for (const seg of sub.segs) {
            const st = seg[1];
            if (!pts.length) pts.push({ x: st[0], y: st[1] });
            const n = seg[0] === 'L' ? 1 : 24;
            for (let i = 1; i <= n; i++) {
              const p = PB.samplePathSegmentAt(seg, i / n);
              pts.push({ x: p[0], y: p[1] });
            }
          }
          const id = pts.length >= 3 ? addPanelEntity(pts, color) : null;
          if (id) madeIds.push(id);
        }
      }
    }
    return madeIds;
  }

  // Exact boolean result paths -> curve loops ({nodes:[{x,y,o,i}], closed}),
  // WITHOUT creating entities. Cubic/line/quadratic runs keep their true
  // handles (curves preserved, no tessellation); arc runs become exact cubic
  // nodes via arcCubicNodes. This is what a tool needs to emit a boolean result
  // as smooth splines instead of a faceted polygon.
  function boolPathsToCurveLoops(resultPaths) {
    const loops = [];
    const endOf = (seg) => seg[0] === 'L' ? seg[2] : seg[0] === 'C' ? seg[4] : seg[0] === 'Q' ? seg[3] : seg[7];
    // flatten PathBool regions -> contours (same detection as boolPathsToEntities)
    const flatPaths = [];
    for (const p of resultPaths || []) {
      if (Array.isArray(p) && p.length && Array.isArray(p[0]) &&
          (typeof p[0][0] === 'string' || (Array.isArray(p[0][0]) && p[0][0].length && typeof p[0][0][0] !== 'number'))) {
        for (const pp of p) flatPaths.push(pp);
      } else if (Array.isArray(p)) {
        flatPaths.push(p);
      }
    }
    const toSegs = (path) => {
      const out = [];
      let prev = null;
      for (const item of path) {
        if (item && typeof item === 'object' && typeof item[0] === 'string') {
          out.push(item);
        } else if (Array.isArray(item) && item.length >= 2 &&
                   typeof item[0] === 'number' && typeof item[1] === 'number') {
          const p = [item[0], item[1]];
          if (prev) out.push(['L', prev, p]);
          prev = p;
        }
      }
      return out;
    };
    for (const path of resultPaths) {
      const subs = [];
      let cur = null;
      for (const seg of path) {
        const st = seg[1];
        if (!cur || Math.hypot(cur.end[0] - st[0], cur.end[1] - st[1]) > BOOL_EPS) {
          cur = { segs: [], end: st };
          subs.push(cur);
        }
        cur.segs.push(seg);
        cur.end = endOf(seg);
      }
      for (const sub of subs) {
        if (sub.segs.length < 2) continue;
        const closed = Math.hypot(sub.end[0] - sub.segs[0][1][0], sub.end[1] - sub.segs[0][1][1]) <= BOOL_EPS;
        const nodes = [];
        const push = (x, y, o, i) => nodes.push({ x, y, o: o || null, i: i || null });
        for (const seg of sub.segs) {
          const st = seg[1], k = seg[0];
          if (!nodes.length) push(st[0], st[1], null, null);
          const last = nodes[nodes.length - 1];
          if (k === 'C') {
            const en = seg[4];
            if (Math.hypot(en[0] - last.x, en[1] - last.y) < 1e-12) continue;
            last.o = { x: seg[2][0], y: seg[2][1] };
            push(en[0], en[1], null, { x: seg[3][0], y: seg[3][1] });
          } else if (k === 'Q') {
            const en = seg[3], cp = seg[2];
            last.o = { x: last.x + (cp[0] - last.x) * 2 / 3, y: last.y + (cp[1] - last.y) * 2 / 3 };
            push(en[0], en[1], null, { x: en[0] + (cp[0] - en[0]) * 2 / 3, y: en[1] + (cp[1] - en[1]) * 2 / 3 });
          } else if (k === 'L') {
            const en = seg[2];
            if (Math.hypot(en[0] - last.x, en[1] - last.y) < 1e-12) continue;
            push(en[0], en[1], null, null);
          } else {
            const en = seg[7];
            const cc = boolArcCenter(st[0], st[1], en[0], en[1], seg[2], seg[5], seg[6]);
            if (!cc) { push(en[0], en[1], null, null); continue; }
            const arc = arcCubicNodes({ x: cc.cx, y: cc.cy }, cc.r, cc.a0, cc.da, false);
            for (let ni = 0; ni < arc.nodes.length; ni++) {
              const nd = arc.nodes[ni];
              if (ni === 0) { last.o = nd.o; continue; }   // first node == last, take its out handle
              push(nd.x, nd.y, nd.o, nd.i);
            }
          }
        }
        if (nodes.length < 2) continue;
        if (closed && nodes.length > 2) {
          const f = nodes[0], l = nodes[nodes.length - 1];
          if (Math.hypot(f.x - l.x, f.y - l.y) <= BOOL_EPS) { f.i = l.i || f.i; nodes.pop(); }
        }
        loops.push({ nodes, closed });
      }
    }
    return loops;
  }

  // Exact bezier boolean on LOOPS (the Object Tree's loops), returning curve
  // loops. Unlike api.polyBoolOp — which tessellates to polygons and is slow /
  // fragile on dense spline outlines — this runs PathBool on the real cubic
  // commands (loopToBoolCommands), so it is fast and keeps curves exact.
  //   union:       fuse all subjectLoops
  //   intersection: fuse(subjectLoops) ∩ fuse(clipLoops)
  //   cut:         fuse(subjectLoops) − fuse(clipLoops)
  // Returns null when the exact engine is unavailable or a loop cannot be read.
  function boolLoopsExact(op, subjectLoops, clipLoops) {
    const PB = pathBoolLib();
    if (!PB) return null;
    const inputsOf = (loops) => {
      const out = [];
      for (const loop of loops || []) {
        const c = loopToBoolCommands(loop);
        if (!c) return null;
        out.push({ path: [...PB.pathFromCommands(c)], fillRule: PB.FillRule.NonZero });
      }
      return out;
    };
    const fuse = (inputs) => inputs && inputs.length
      ? new PB.PathBoolean(inputs).get(PB.PathBooleanOperation.Union).flat() : [];
    const subj = inputsOf(subjectLoops);
    if (!subj) return null;
    let resultPaths;
    try {
      if (op === 'union') {
        resultPaths = new PB.PathBoolean(subj).get(PB.PathBooleanOperation.Union);
      } else {
        const clip = inputsOf(clipLoops);
        if (!clip) return null;
        const sU = fuse(subj), cU = fuse(clip);
        if (!sU.length) return [];
        if (!cU.length) return op === 'cut' ? boolPathsToCurveLoops([sU]) : [];
        const pair = [
          { path: sU, fillRule: PB.FillRule.NonZero },
          { path: cU, fillRule: PB.FillRule.NonZero }
        ];
        resultPaths = new PB.PathBoolean(pair).get(op === 'cut'
          ? PB.PathBooleanOperation.Difference : PB.PathBooleanOperation.Intersection);
      }
    } catch (err) {
      console.warn('boolLoopsExact failed:', err);
      return null;
    }
    return boolPathsToCurveLoops(resultPaths);
  }

  // The exact engine: PathBoolean on the picked loops, result rebuilt as real
  // entities. Constraint triage follows the trim precedent: point-anchored
  // constraints survive through reused point ids; H/V follows a single-piece
  // result; everything that would be meaningless on the new geometry (radius
  // on a spline, parallel between two eaten lines) is dropped and counted in
  // the toast instead of vanishing silently.
  function cmdBooleanExact(PB, mode, picked, removedLoops, keepTool, keptLoops, toolLoopsIn, targetsIn) {
    const isUnion = mode === 'union';
    const toolLoops = toolLoopsIn || (isUnion ? [] : [picked[0]]);
    const targets = targetsIn || (isUnion ? picked : picked.slice(1));
    // Hierarchical selections (loop inside another loop → hole) are handled by
    // the Clipper+PolyTree fallback — the flat PathBool cannot express a hole.
    // Union must NOT treat contained loops as holes (they are solids to merge).
    if (!isUnion) {
      const hasNested = (() => {
        for (let i = 0; i < picked.length; i++) {
          const A = picked[i];
          if (!A || !A.poly || A.poly.length < 3) continue;
          const probe = (typeof interiorProbe === 'function') ? interiorProbe(A.poly) : null;
          if (!probe) continue;
          for (let j = 0; j < picked.length; j++) {
            if (i === j) continue;
            const B = picked[j];
            if (B && B.poly && B.poly.length >= 3 && pointInPoly(probe, B.poly)) return true;
          }
        }
        return false;
      })();
      if (hasNested) return false;
    }
    // PolyBool's operations are N-ary LEFT-FOLDS: Difference(A,B,C) means
    // A−B−C. So cut with several targets must union the targets first
    // (Union IS the multi-target operation we want), then subtract the tool
    // in a second pass. Packing several rings into ONE path is not an option:
    // PathBool chains M…Z groups into a single contour with L connectors
    // (a figure-eight), which corrupts the operation.
    // make each picked loop counter-clockwise before the exact engine sees it.
    // ui.selection holds {kind, id} objects, so indexing state.entities with
    // the selection entry itself always gave undefined — the normalise never
    // ran. Use .id.
    for (const sel of ui.selection) {
      normalizeSplineWinding(_H.state.entities[sel.id]);
      invalidateLoops();
      render();
    }

    const inputsOf = (loops) => {
      const out = [];
      for (const loop of loops) {
        const c = loopToBoolCommands(loop);
        if (!c) {
          toast('That loop holds geometry the exact boolean cannot read — falling back to Clipper');
          return null;
        }
        out.push({ path: [...PB.pathFromCommands(c)], fillRule: PB.FillRule.NonZero });
      }
      return out;
    };
    const targetInputs = inputsOf(targets);
    if (!targetInputs) return false;
    // Stage 1 fuses the targets into ONE region the tool then acts on. For
    // CUT the targets fuse by Union (subtract one tool from all of them); for
    // INTERSECT they must ALSO fuse by Union, not Intersection: intersecting
    // the targets first would need them to overlap each other, which disjoint
    // targets (two separate circles) never do — that returned nothing even
    // when both clearly overlapped the tool. Union grows the target region to
    // everything selected, so the final intersection with the tool keeps
    // exactly the tool area covered by the targets (2-circle + box case).
    // A single target fuses to itself either way, so keep Intersection there.
    const stageOp = isUnion ? PB.PathBooleanOperation.Union
      : mode === 'cut' ? PB.PathBooleanOperation.Union       // targets fuse first
      : targets.length > 1 ? PB.PathBooleanOperation.Union    // disjoint targets union first
      : PB.PathBooleanOperation.Intersection;                 // single target as before
    let resultPaths;
    try {
      resultPaths = new PB.PathBoolean(targetInputs).get(stageOp);
      if (!isUnion) {
        // stage 2: combine the tool with the fused targets. For CUT the fused
        // targets are the subject and the tool is subtracted (Difference);
        // for INTERSECT the tool must be INTERSECTED with the fused result —
        // using Difference here silently turned every intersect into a cut.
        let toolInputs = inputsOf(toolLoops);
        if (!toolInputs) return false;
        // A compound tool (several selected tool loops) must act as ONE region:
        // union its loops first, then subtract / intersect the fused result with
        // that single tool. Without the union, multi-input Difference/Intersection
        // left-folds (A−B−C = subtract each, but A∩B∩C = intersect all tools with
        // each other, which empties a disjoint compound tool).
        if (toolInputs.length > 1) {
          toolInputs = [{
            path: new PB.PathBoolean(toolInputs).get(PB.PathBooleanOperation.Union).flat(),
            fillRule: PB.FillRule.NonZero
          }];
        }
        resultPaths = new PB.PathBoolean([
          ...(mode === 'cut'
            ? [{ path: resultPaths.flat(), fillRule: PB.FillRule.NonZero }, ...toolInputs]
            : [...toolInputs, { path: resultPaths.flat(), fillRule: PB.FillRule.NonZero }])
        ]).get(mode === 'cut'
          ? PB.PathBooleanOperation.Difference
          : PB.PathBooleanOperation.Intersection);
      }
    } catch (err) {
      console.warn('PathBool failed, falling back to Clipper:', err);
      toast('Exact boolean failed — falling back to Clipper');
      return false;
    }
    const refLoop = isUnion ? picked[0] : targets[0];
    const color = colorOf(_H.state.entities[loopEntities(refLoop)[0]]) || ui.color;
    // triage BEFORE any removal: which constraints touch the eaten loops?
    // `removedLoops` already skips the tool when it is kept (Ctrl+Shift+-).
    const eatIds = new Set();
    for (const loop of removedLoops) {
      for (const eid of loopEntities(loop)) eatIds.add(+eid);
    }
    // Points that belong to a KEPT loop: the result must not weld onto them,
    // or dragging a kept original would drag the result (and vice versa). A
    // point shared with an eaten loop disappears with the eat, so it is fine
    // to land on — collect only the kept loops' own points.
    const keepPointIds = new Set();
    if (keepTool) {
      for (const loop of (keptLoops || [])) {
        for (const eid of loopEntities(loop)) {
          const e = _H.state.entities[eid];
          if (!e) continue;
          for (const pid of entityPointIds(e)) {
            if (!eatIds.has(+pid)) keepPointIds.add(+pid);
          }
        }
      }
    }
    const oldCons = [];
    for (const cid in _H.state.constraints) {
      const c = _H.state.constraints[cid];
      if (eatIds.has(+c.entity) || eatIds.has(+c.line) ||
          eatIds.has(+c.line1) || eatIds.has(+c.line2)) oldCons.push(c);
    }
    pushHistory();
    const madeIds = boolPathsToEntities(PB, resultPaths, color, keepPointIds);
    if (!madeIds.length) {
      commit();
      // Exact engine produced nothing (face-fragment flattening can yield zero);
      // hand off to the Clipper+PolyTree fallback instead of declaring "nothing".
      return false;
    }
    removeEntities([...eatIds]);
    // re-attach what survives meaningfully
    let kept = 0, dropped = 0;
    const single = madeIds.length === 1 ? madeIds[0] : null;
    for (const c of oldCons) {
      if ((c.type === 'horizontal' || c.type === 'vertical') && single) {
        const ck = newId();
        _H.state.constraints[ck] = { id: ck, type: c.type, entity: single };
        kept++;
      } else if (c.type === 'pointDim' && _H.state.points[c.p]) {
        const host = madeIds.find(eid => {
          const e = _H.state.entities[eid];
          return e && e.pts && e.pts.some(pid => +pid === +c.p);
        });
        if (host) {
          const ck = newId();
          _H.state.constraints[ck] = { ...c, id: ck, entity: host };
          kept++;
        } else dropped++;
      } else dropped++;
    }
    // A boolean RESULT is a new solid: the engine can hand it back wound
    // clockwise (its output orientation is not guaranteed). Left as-is, the
    // very next operation reads it inside-out and returns garbage — the
    // 'union of a union' bug. Normalise every produced spline HERE, before the
    // state is committed and before anything can cache a loop from it.
    ui.selection = madeIds.map(id => ({ kind: 'entity', id }));
    // the cache was filled from the geometry that just got replaced; drop it
    // so the next getLoops() describes the result, not the inputs
    const what = isUnion ? 'Union' : mode === 'cut' ? 'Cut' : 'Intersection';
    let msg = what + ': ' + picked.length + ' loops \u2192 ' + madeIds.length +
      ' result' + (madeIds.length === 1 ? '' : 's') + ' \u00b7 exact curves';
    if (keepTool) msg += ' \u00b7 originals kept';
    if (kept) msg += ' \u00b7 ' + kept + ' constraint' + (kept === 1 ? '' : 's') + ' kept';
    if (dropped) msg += ' \u00b7 ' + dropped + ' dropped';
    toast(msg);
    // Re-enable the normalise pass the comment above describes. It was
    // commented out AND written wrong: ui.selection[id] is the selection
    // object ({kind, id}), not an entity, so state.entities[obj] was always
    // undefined and normalizeSplineWinding() returned early — a no-op either
    // way. Without it the next boolean reads a clockwise result inside-out.
    for (const s of madeIds) normalizeSplineWinding(_H.state.entities[s]);
    // the cache was filled from the geometry that just got replaced; drop it
    // so the next getLoops() describes the result, not the inputs
    invalidateLoops();
    commit();
    console.info('[boolean] loops mode=' + mode + ' engine=PathBool (exact)', { out: madeIds.length });
    return true;
  }

  // Pure polygon boolean for the tools (Hinge combine, Hinge/Wall subtract).
  // Rings are arrays of {x, y}; op is 'union' | 'difference' | 'intersection'
  // (clipRings only used by difference/intersection). Runs on the exact engine
  // — full float precision instead of Clipper's 0.001 mm integer grid — with
  // the legacy Clipper path kept as the fallback. Returns result rings, or
  // null when neither library is available.
  function polyBoolOp(op, subjectRings, clipRings) {
    if (op && typeof op === 'object' && !Array.isArray(op) && typeof op.op === 'string') {
      const cfg = op;
      op = cfg.op;
      subjectRings = cfg.subjectRings !== undefined ? cfg.subjectRings : (cfg.subject !== undefined ? cfg.subject : cfg.subj);
      clipRings = cfg.clipRings !== undefined ? cfg.clipRings : (cfg.clip !== undefined ? cfg.clip : cfg.clips);
    }
    const normOp = (v) => {
      if (typeof v !== 'string') return '';
      const s = v.trim().toLowerCase();
      if (s === 'union' || s === 'add' || s === 'merge' || s === 'combine' || s === 'or') return 'union';
      if (s === 'difference' || s === 'diff' || s === 'cut' || s === 'sub' || s === 'subtract') return 'difference';
      if (s === 'intersection' || s === 'intersect' || s === 'and') return 'intersection';
      return '';
    };
    if (!normOp(op)) {
      if (normOp(subjectRings)) {
        const realOp = subjectRings;
        subjectRings = op;
        op = realOp;
      } else if (normOp(clipRings)) {
        const realOp = clipRings;
        clipRings = subjectRings;
        subjectRings = op;
        op = realOp;
      }
    }
    op = normOp(op);

    const asPt = (p) => {
      if (p && typeof p.x === 'number' && typeof p.y === 'number' && isFinite(p.x) && isFinite(p.y)) {
        return { x: p.x, y: p.y };
      }
      if (Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && isFinite(p[0]) && isFinite(p[1])) {
        return { x: p[0], y: p[1] };
      }
      return null;
    };
    const isPtLike = (p) => !!asPt(p);
    const toRings = (input) => {
      if (!input) return [];
      if (input instanceof Set) return toRings(Array.from(input));
      if (!Array.isArray(input)) {
        if (typeof input === 'object') {
          if (typeof input.type === 'string' && typeof entityWorldPolylines === 'function') {
            try { return toRings(entityWorldPolylines(input)); } catch (e) { /* ignore */ }
          }
          for (const k of ['pts', 'points', 'vertices', 'path', 'poly', 'ring', 'contours', 'rings', 'paths']) {
            if (Array.isArray(input[k])) return toRings(input[k]);
          }
          if (Array.isArray(input.outer)) {
            const list = [input.outer];
            if (Array.isArray(input.holes)) list.push(...input.holes);
            return toRings(list);
          }
        }
        return [];
      }
      if (input.length >= 3 && isPtLike(input[0])) {
        const clean = input.map(asPt).filter(Boolean);
        return clean.length >= 3 ? [clean] : [];
      }
      const out = [];
      for (const r of input) {
        if (Array.isArray(r)) {
          if (r.length >= 3 && isPtLike(r[0])) {
            const clean = r.map(asPt).filter(Boolean);
            if (clean.length >= 3) out.push(clean);
          }
        } else if (r && typeof r === 'object') {
          const arr = Array.isArray(r.pts) ? r.pts
            : Array.isArray(r.points) ? r.points
            : Array.isArray(r.vertices) ? r.vertices
            : null;
          if (arr && arr.length >= 3) {
            const clean = arr.map(asPt).filter(Boolean);
            if (clean.length >= 3) out.push(clean);
          }
        }
      }
      return out;
    };

    let subject = toRings(subjectRings);
    const clips = toRings(clipRings);
    if (op === 'union' && clips.length) subject = subject.concat(clips);
    if (!subject.length) return [];
    if (op !== 'union' && op !== 'difference' && op !== 'intersection') return null;
    const fromRings = (rings) => {
      const out = [];
      for (const pts of rings) {
        const dedup = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
          const last = dedup[dedup.length - 1];
          if (Math.hypot(pts[i].x - last.x, pts[i].y - last.y) > 1e-9) dedup.push(pts[i]);
        }
        if (dedup.length >= 3 && Math.abs(signedAreaPts(dedup)) > 1e-6) out.push(dedup);
      }
      // Clipper convention the callers rely on: outer boundaries positive,
      // holes negative. PathBool hands rings back in its own orientation, so
      // a ring contained in a bigger one is flipped to read as a hole.
      for (const r of out) {
        const area = signedAreaPts(r);
        const holes = out.filter(o => o !== r && Math.abs(signedAreaPts(o)) > Math.abs(area) &&
          pointInPoly(r[0], o)).length;
        if ((holes % 2 === 0) !== area > 0) r.reverse();
      }
      return out;
    };
    const PB = pathBoolLib();
    if (PB) {
      try {
        const toPath = (rings) => {
          const cmds = [];
          for (const r of rings) {
            cmds.push(['M', [r[0].x, r[0].y]]);
            for (let i = 1; i < r.length; i++) cmds.push(['L', [r[i].x, r[i].y]]);
            cmds.push(['Z']);
          }
          return [...PB.pathFromCommands(cmds)];
        };
        const opMap = {
          union: PB.PathBooleanOperation.Union,
          difference: PB.PathBooleanOperation.Difference,
          intersection: PB.PathBooleanOperation.Intersection
        };
        const inputs = [{ path: toPath(subject), fillRule: PB.FillRule.NonZero }];
        if (op !== 'union' && clips.length) {
          inputs.push({ path: toPath(clips), fillRule: PB.FillRule.NonZero });
        }
        const res = new PB.PathBoolean(inputs).get(opMap[op]);
        const rings = [];
        for (const path of res) {
          let cur = null;
          for (const seg of path) {
            const st = seg[1];
            const en = seg[0] === 'L' ? seg[2]
              : seg[0] === 'C' ? seg[4]
              : seg[0] === 'Q' ? seg[3] : seg[7];
            if (!cur || Math.hypot(cur[cur.length - 1].x - st[0], cur[cur.length - 1].y - st[1]) > 1e-6) {
              if (cur) rings.push(cur);
              cur = [{ x: st[0], y: st[1] }];
            }
            cur.push({ x: en[0], y: en[1] });
          }
          if (cur) rings.push(cur);
        }
        return fromRings(rings);
      } catch (err) {
        console.warn('PathBool polygon boolean failed, falling back to Clipper:', err);
      }
    }
    const Lib = clipperLib();
    if (!Lib) return null;
    const S = OFFSET_SCALE;
    const toClip = (pts) => pts.map(p => ({ X: Math.round(p.x * S), Y: Math.round(p.y * S) }));
    const cl = new Lib.Clipper();
    cl.AddPaths(subject.map(toClip), Lib.PolyType.ptSubject, true);
    if (op !== 'union' && clips.length) {
      cl.AddPaths(clips.map(toClip), Lib.PolyType.ptClip, true);
    }
    const raw = new Lib.Paths();
    const clipType = op === 'union' ? Lib.ClipType.ctUnion
      : op === 'intersection' ? Lib.ClipType.ctIntersection : Lib.ClipType.ctDifference;
    cl.Execute(clipType, raw, Lib.PolyFillType.pftNonZero, Lib.PolyFillType.pftNonZero);
    const rings = [];
    for (const path of raw) {
      if (!path || path.length < 3) continue;
      rings.push(path.map(pt => ({ x: pt.X / S, y: pt.Y / S })));
    }
    return fromRings(rings);
  }

  // Container-aware boolean: used when the selection contains array/group/art,
  // text or image entities. It flattens every selected entity to world curve
  // contours (entityWorldPolylines), treats the LAST picked entity as the tool
  // and unions ALL of its contours into ONE region (so a multi-contour text or
  // group cuts as a single unit), then runs Clipper (union / cut / intersect).
  // Every consumed entity is replaced by the result, exactly like the loop path.
  function runContainerBooleanExact(PB, mode, ents, targets, toolEnts, keep, keepTool) {
    const sampleNodes = (nodes) => {
      const pts = [];
      const n = nodes.length;
      for (let i = 0; i < n; i++) {
        const a = nodes[i], b = nodes[(i + 1) % n];
        if (a.o || b.i) {
          const c1 = a.o || a, c2 = b.i || b;
          for (let s = 0; s < 4; s++) {
            const t = s / 4, u = 1 - t;
            pts.push({
              x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
              y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y
            });
          }
        } else {
          pts.push({ x: a.x, y: a.y });
        }
      }
      return pts;
    };
    const reverseNodes = (nodes) => nodes.slice().reverse().map(nd => ({
      x: nd.x, y: nd.y, o: nd.i ? { x: nd.i.x, y: nd.i.y } : null, i: nd.o ? { x: nd.o.x, y: nd.o.y } : null
    }));
    const nodesToCommands = (nodes) => {
      const cmds = [['M', [nodes[0].x, nodes[0].y]]];
      const n = nodes.length;
      for (let s = 0; s < n; s++) {
        const a = nodes[s], b = nodes[(s + 1) % n];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-7 && !a.o && !b.i) continue;
        if (a.o || b.i) {
          const c1 = a.o || a, c2 = b.i || b;
          cmds.push(['C', [c1.x, c1.y], [c2.x, c2.y], [b.x, b.y]]);
        } else {
          cmds.push(['L', [b.x, b.y]]);
        }
      }
      cmds.push(['Z']);
      return cmds;
    };
    const loopsToPBInput = (nodeLoops) => {
      if (!nodeLoops || !nodeLoops.length) return null;
      const polys = nodeLoops.map(l => sampleNodes(l.nodes));
      const n = nodeLoops.length;
      const levels = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        if (polys[i].length < 3) continue;
        const probe = (typeof interiorProbe === 'function') ? interiorProbe(polys[i]) : polys[i][0];
        if (!probe) continue;
        for (let j = 0; j < n; j++) {
          if (i !== j && polys[j].length >= 3 && pointInPoly(probe, polys[j])) {
            levels[i] = Math.max(levels[i], levels[j] + 1);
          }
        }
      }
      const path = [];
      for (let i = 0; i < n; i++) {
        if (polys[i].length < 3) continue;
        const wantCCW = (levels[i] % 2 === 0);
        const area = signedAreaPts(polys[i]);
        if (Math.abs(area) < 1e-9) continue;
        const nodes = ((area > 0) === wantCCW) ? nodeLoops[i].nodes : reverseNodes(nodeLoops[i].nodes);
        const cmds = nodesToCommands(nodes);
        for (const seg of PB.pathFromCommands(cmds)) path.push(seg);
      }
      if (!path.length) {
        console.info('[boolean] loopsToPBInput: empty path from', n, 'loops', {
          polyLens: polys.map(p => p.length),
          areas: polys.map(p => p.length >= 3 ? Math.round(signedAreaPts(p) * 100) / 100 : 0)
        });
      }
      return path.length ? { path, fillRule: PB.FillRule.NonZero } : null;
    };
    const chainOpenEntsToLoops = (openEnts) => {
      if (!openEnts || !openEnts.length) return [];
      const keyPt = (p) => String(Math.round(p.x * 1e4)) + ',' + String(Math.round(p.y * 1e4));
      const spans = [];
      for (const te of openEnts) {
        if (te.type === 'line') {
          const a = P(te.a), b = P(te.b);
          if (a && b) spans.push({ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, o: null, i: null });
        } else if (te.type === 'arc') {
          const ad = arcData(te);
          if (!ad || !(ad.r > 1e-9)) return null;
          const arc = arcCubicNodes(ad.c, ad.r, ad.a0, ad.sweep, false);
          for (let k = 0; k + 1 < arc.nodes.length; k++) {
            const n0 = arc.nodes[k], n1 = arc.nodes[k + 1];
            spans.push({ a: { x: n0.x, y: n0.y }, b: { x: n1.x, y: n1.y }, o: n0.o, i: n1.i });
          }
        } else if (te.type === 'spline') {
          ensureSplineHandles(te);
          const cps = entityPointIds(te).map(id => P(id)).filter(Boolean);
          if (cps.length < 2) continue;
          const hs = te.hs || autoHandles(cps, false);
          for (let k = 0; k + 1 < cps.length; k++) {
            spans.push({ a: { x: cps[k].x, y: cps[k].y }, b: { x: cps[k + 1].x, y: cps[k + 1].y }, o: hs.o[k], i: hs.i[k + 1] });
          }
        }
      }
      const byPt = new Map();
      const addPt = (k, idx) => { if (!byPt.has(k)) byPt.set(k, []); byPt.get(k).push(idx); };
      for (let i = 0; i < spans.length; i++) { addPt(keyPt(spans[i].a), i); addPt(keyPt(spans[i].b), i); }
      const used = new Uint8Array(spans.length);
      const chainedLoops = [];
      for (let i = 0; i < spans.length; i++) {
        if (used[i]) continue;
        used[i] = 1;
        const nodes = [{ x: spans[i].a.x, y: spans[i].a.y, o: spans[i].o, i: null }];
        let curEnd = spans[i].b, prevIn = spans[i].i;
        let guard = spans.length + 8;
        while (guard-- > 0) {
          const k = keyPt(curEnd);
          if (k === keyPt(nodes[0])) { nodes[0].i = prevIn; break; }
          const cand = byPt.get(k);
          let ni = -1;
          if (cand) for (const ci of cand) if (!used[ci]) { ni = ci; break; }
          if (ni < 0) break;
          used[ni] = 1;
          const sp = spans[ni];
          const fwd = keyPt(sp.a) === k;
          nodes.push({ x: curEnd.x, y: curEnd.y, o: fwd ? sp.o : sp.i, i: prevIn });
          curEnd = fwd ? sp.b : sp.a;
          prevIn = fwd ? sp.i : sp.o;
        }
        const hasCurves = nodes.some(nd => nd.o || nd.i);
        if ((nodes.length >= 3 || (hasCurves && nodes.length >= 2)) && keyPt(curEnd) === keyPt(nodes[0])) {
          chainedLoops.push({ closed: true, nodes });
        } else {
          return null;
        }
      }
      return chainedLoops;
    };
    const exactLoopsOfEnt = (e) => {
      if (!e) return null;
      if (e.type === 'text') {
        const ex = textExactLoopsWorld ? textExactLoopsWorld(e) : null;
        if (!ex || !ex.length) {
          console.info('[boolean] text exact loops missing:', {
            hasFn: !!textExactLoopsWorld,
            font: e.font,
            registered: !!(window.MiniKaryaFonts && window.MiniKaryaFonts.registered && window.MiniKaryaFonts.registered(e.font, e.weight || 400, e.italic ? 'italic' : 'normal')),
            hasOutlines: !!(window.MiniKaryaFonts && window.MiniKaryaFonts.outlines && window.MiniKaryaFonts.outlines(e.font, e.weight || 400, e.italic ? 'italic' : 'normal'))
          });
        }
        return (ex && ex.length) ? ex : null;
      }
      if (e.type === 'art') {
        const src = artCurveSource ? artCurveSource(e) : null;
        if (src && src.length && src.every(s => s.closed && s.nodes && s.nodes.length >= 2)) {
          return src;
        }
        const cts = artContoursWorld ? artContoursWorld(e) : null;
        if (cts && cts.length && cts.every(c => c.closed && c.pts && c.pts.length >= 3)) {
          return cts.map(c => ({ closed: true, nodes: c.pts.map(p => ({ x: p.x, y: p.y, o: null, i: null })) }));
        }
        return null;
      }
      if (e.type === 'array') {
        const insts = arrayInstanceOffsets ? arrayInstanceOffsets(e) : [];
        if (!insts || !insts.length) return null;
        let srcLoops = null;
        if (Array.isArray(e.curveSrc) && e.curveSrc.length &&
          e.curveSrc.every(s => s && s.closed && Array.isArray(s.nodes) && s.nodes.length >= 2)) {
          srcLoops = e.curveSrc;
        } else if (Array.isArray(e.masters) && e.masters.length) {
          const collected = [];
          const openMasters = [];
          for (const mid of e.masters) {
            const me = _H.state.entities[mid];
            if (!me) continue;
            const ml = exactLoopsOfEnt(me);
            if (ml) collected.push(...ml);
            else if (me.type === 'line' || me.type === 'arc' || (me.type === 'spline' && !me.closed)) {
              openMasters.push(me);
            } else {
              return null;
            }
          }
          if (openMasters.length) {
            const chained = chainOpenEntsToLoops(openMasters);
            if (!chained || !chained.length) return null;
            collected.push(...chained);
          }
          if (collected.length) srcLoops = collected;
        } else if (Array.isArray(e.shapes) && e.shapes.length &&
          e.shapes.every(s => s && s.closed && Array.isArray(s.pts) && s.pts.length >= 3)) {
          srcLoops = e.shapes.map(s => ({
            closed: true,
            nodes: s.pts.map(p => ({ x: Array.isArray(p) ? p[0] : p.x, y: Array.isArray(p) ? p[1] : p.y, o: null, i: null }))
          }));
        }
        if (!srcLoops || !srcLoops.length) return null;
        const out = [];
        for (const t of insts) {
          for (const sub of srcLoops) {
            out.push({
              closed: true,
              nodes: sub.nodes.map(nd => {
                const p = arrayXformPoint(t, nd.x, nd.y);
                return {
                  x: p.x, y: p.y,
                  o: nd.o ? arrayXformPoint(t, nd.o.x, nd.o.y) : null,
                  i: nd.i ? arrayXformPoint(t, nd.i.x, nd.i.y) : null
                };
              })
            });
          }
        }
        return out.length ? out : null;
      }
      if (e.type === 'circle') {
        const cd = circleData(e);
        if (!cd || !(cd.r > 1e-9)) return null;
        return [arcCubicNodes(cd.c, cd.r, 0, Math.PI * 2, true)];
      }
      if (e.type === 'spline' && e.closed) {
        ensureSplineHandles(e);
        let cps = entityPointIds(e).map(id => P(id)).filter(Boolean);
        if (cps.length < 2) return null;
        if (cps.length > 2 && Math.hypot(cps[0].x - cps[cps.length - 1].x, cps[0].y - cps[cps.length - 1].y) < 1e-7) {
          cps = cps.slice(0, -1);
        }
        const hs = e.hs || autoHandles(cps, true);
        return [{
          closed: true,
          nodes: cps.map((p, idx) => ({
            x: p.x, y: p.y,
            o: hs.o[idx] ? { x: hs.o[idx].x, y: hs.o[idx].y } : null,
            i: hs.i[idx] ? { x: hs.i[idx].x, y: hs.i[idx].y } : null
          }))
        }];
      }
      return null;
    };
    const exactInputsForEnts = (entList) => {
      const inputs = [];
      const openEnts = [];
      for (const e of entList) {
        const loops = exactLoopsOfEnt(e);
        if (loops) {
          const inp = loopsToPBInput(loops);
          if (!inp) return null;
          inputs.push(inp);
        } else if (e && (e.type === 'line' || e.type === 'arc' || (e.type === 'spline' && !e.closed))) {
          openEnts.push(e);
        } else {
          return null;
        }
      }
      if (openEnts.length) {
        const chainedLoops = chainOpenEntsToLoops(openEnts);
        if (!chainedLoops || !chainedLoops.length) return null;
        const inp = loopsToPBInput(chainedLoops);
        if (!inp) return null;
        inputs.push(inp);
      }
      return inputs.length ? inputs : null;
    };

    const subjectEnts = (mode === 'union') ? ents : targets;
    const subjInputs = exactInputsForEnts(subjectEnts);
    if (!subjInputs) {
      console.info('[boolean] container PathBool skipped: no exact curve source for subject', subjectEnts.map(e => e && e.type));
      return false;
    }
    let resultPaths;
    try {
      if (mode === 'union') {
        resultPaths = new PB.PathBoolean(subjInputs).get(PB.PathBooleanOperation.Union);
      } else {
        const clipInputs = exactInputsForEnts(toolEnts);
        if (!clipInputs) {
          console.info('[boolean] container PathBool skipped: no exact curve source for tool', toolEnts.map(e => e && e.type));
          return false;
        }
        const subjFused = subjInputs.length === 1
          ? subjInputs[0].path
          : new PB.PathBoolean(subjInputs).get(PB.PathBooleanOperation.Union).flat();
        const clipFused = clipInputs.length === 1
          ? clipInputs[0].path
          : new PB.PathBoolean(clipInputs).get(PB.PathBooleanOperation.Union).flat();
        if (!subjFused.length || !clipFused.length) {
          console.info('[boolean] container PathBool skipped: empty fused path', { subj: subjFused.length, clip: clipFused.length });
          return false;
        }
        resultPaths = new PB.PathBoolean([
          { path: subjFused, fillRule: PB.FillRule.NonZero },
          { path: clipFused, fillRule: PB.FillRule.NonZero }
        ]).get(mode === 'cut' ? PB.PathBooleanOperation.Difference : PB.PathBooleanOperation.Intersection);
      }
    } catch (err) {
      console.warn('[boolean] container PathBool failed, falling back to Clipper:', err);
      return false;
    }
    if (!resultPaths || !resultPaths.length) {
      console.info('[boolean] container PathBool returned 0 paths, falling back to Clipper');
      return false;
    }
    const refEnt = targets[0];
    const color = (refEnt && colorOf(refEnt)) || ui.color;
    pushHistory();
    const madeIds = boolPathsToEntities(PB, resultPaths, color, new Set());
    if (!madeIds.length) {
      console.info('[boolean] container PathBool produced 0 entities, falling back to Clipper');
      commit();
      return false;
    }
    console.info('[boolean] container mode=' + mode + ' engine=PathBool (exact)', {
      targets: targets.map(e => e && e.type),
      tools: toolEnts.map(e => e && e.type),
      out: madeIds.length
    });
    const removed = new Set();
    if (!keep) {
      for (const t of targets) removed.add(+t.id);
      if (!keepTool) for (const te of toolEnts) removed.add(+te.id);
    } else if (mode === 'cut') {
      for (const t of targets) removed.add(+t.id);
    }
    removeEntities([...removed]);
    ui.selection = madeIds.map(id => ({ kind: 'entity', id }));
    invalidateLoops();
    commit();
    const what = mode === 'union' ? 'Union' : mode === 'cut' ? 'Cut' : 'Intersection';
    toast(what + ' (exact) · ' + madeIds.length + ' result loop' + (madeIds.length === 1 ? '' : 's'));
    return true;
  }

  function runContainerBoolean(mode, ents, keep, keepTool) {
    const Lib = clipperLib();
    if (!Lib) {
      toast('Boolean operations need tools/clipper.js');
      return;
    }
    if (ents.length < 2) {
      toast(mode === 'union'
        ? 'Select two or more objects, then press Ctrl++'
        : 'Select the target object first, then the tool object last');
      return;
    }
    const isContainerType = (e) => e && (e.type === 'art' || e.type === 'array' || e.type === 'text' || e.type === 'image');
    // Mixed selection of containers + plain curves/lines: the containers are the
    // target and EVERY selected non-container is the tool (one fused unit). This
    // matches the common workflow "pick the art first, then the curves" — a
    // single-line tool would otherwise leave the polyline curves unusable.
    const containers = ents.filter(isContainerType);
    const curves = ents.filter(e => !isContainerType(e));
    let toolEnts;
    let targets;
    if (containers.length && curves.length && !isContainerType(ents[ents.length - 1])) {
      targets = containers;
      toolEnts = curves;
    } else {
      toolEnts = [ents[ents.length - 1]];
      targets = ents.slice(0, -1);
    }
    const PB = pathBoolLib();
    if (PB && settings.booleanFit !== 'clipper') {
      if (runContainerBooleanExact(PB, mode, ents, targets, toolEnts, keep, keepTool)) return;
    } else {
      console.info('[boolean] container PathBool bypassed:', { hasPB: !!PB, booleanFit: settings.booleanFit });
    }
    console.info('[boolean] container mode=' + mode + ' engine=Clipper (fallback)', {
      targets: targets.map(e => e && e.type),
      tools: toolEnts.map(e => e && e.type)
    });
    const toPath = (pts) => pts.map(p => ({
      X: Math.round(p.x * OFFSET_SCALE), Y: Math.round(p.y * OFFSET_SCALE)
    }));
    const fixPts = (pts) => {
      const c = (pts || []).slice();
      if (c.length >= 3 && signedAreaPts(c) < 0) c.reverse();
      return c;
    };
    const polysOf = (e) => {
      const out = [];
      let got = false;
      try {
        for (const pl of entityWorldPolylines(e)) {
          if (pl && Array.isArray(pl.pts) && pl.pts.length >= 3) { out.push(pl.pts); got = true; }
        }
      } catch (err) { /* fall through to the point-id fallback */ }
      if (!got && e && Array.isArray(e.pts) && _H && _H.state && _H.state.points) {
        // Fallback: resolve a point-id list directly (covers splines/polylines
        // whose world-contour sampler returned nothing).
        const ps = e.pts.map(pid => _H.state.points[+pid]).filter(Boolean);
        if (ps.length >= 3) out.push(ps.map(p => ({ x: p.x, y: p.y })));
      }
      return out;
    };

    // Assign NonZero-correct winding to a set of closed loops by their
    // containment hierarchy: a loop nested inside an odd number of other loops
    // is a HOLE and winds opposite (reversed) to the solids. This mirrors the
    // ring convention used by the exact engine (outer positive, holes negative)
    // and is what keeps an Art's inner shapes behaving as holes instead of
    // being unioned into a solid blob.
    const assignWindingByHierarchy = (loops) => {
      const n = loops.length;
      const levels = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        const probe = (typeof interiorProbe === 'function') ? interiorProbe(loops[i]) : null;
        if (!probe) continue;
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          if (pointInPoly(probe, loops[j])) levels[i] = Math.max(levels[i], levels[j] + 1);
        }
      }
      return loops.map((pts, i) => {
        const fixed = fixPts(pts);
        if (levels[i] % 2 === 1) fixed.reverse();
        return fixed;
      });
    };

    const cl = new Lib.Clipper();
    // subject = every target contour, each with its hierarchy-correct winding
    // (targets are NOT unioned with each other, matching the loop-based pipeline).
    // For a UNION every picked entity takes part — there is no separate tool.
    const subjectEnts = (mode === 'union') ? ents : targets;
    for (const t of subjectEnts) {
      for (const pts of assignWindingByHierarchy(polysOf(t))) {
        cl.AddPaths([toPath(pts)], Lib.PolyType.ptSubject, true);
      }
    }
    if (mode !== 'union') {
      // tool = ONE unit made of every tool entity (usually the selected curves).
      // First try each entity's explicit world polylines (art/array/spline/
      // circles). If none yields a contour, chain the segment entities into
      // closed loops — polyline "curves" built from many line entities.
      let tpaths = [];
      for (const te of toolEnts) tpaths = tpaths.concat(polysOf(te));
      if (!tpaths.length) {
        const keyPt = (p) => String(Math.round(p.x * 1e4)) + ',' + String(Math.round(p.y * 1e4));
        const segs = [];
        const pushSeg = (a, b) => { if (a && b) segs.push([a, b]); };
        for (const te of toolEnts) {
          let polys = [];
          try { polys = entityWorldPolylines(te) || []; } catch (err) {}
          if (!polys.length && Array.isArray(te.pts) && _H && _H.state && _H.state.points) {
            const ps = te.pts.map(pid => _H.state.points[+pid]).filter(Boolean);
            if (ps.length >= 3) polys = [{ pts: ps.map(p => ({ x: p.x, y: p.y })), closed: !!te.closed }];
          }
          for (const pl of polys) {
            const a = pl && pl.pts;
            if (!Array.isArray(a) || a.length < 2) continue;
            if (a.length === 2) pushSeg(a[0], a[1]);
            else if (pl.closed) { for (let i = 0; i < a.length; i++) pushSeg(a[i], a[(i + 1) % a.length]); }
            else { for (let i = 0; i < a.length - 1; i++) pushSeg(a[i], a[i + 1]); }
          }
        }
        const byPoint = new Map();
        const addTo = (k, i) => { if (!byPoint.has(k)) byPoint.set(k, []); byPoint.get(k).push(i); };
        for (let i = 0; i < segs.length; i++) { addTo(keyPt(segs[i][0]), i); addTo(keyPt(segs[i][1]), i); }
        const used = new Uint8Array(segs.length);
        for (let i = 0; i < segs.length; i++) {
          if (used[i]) continue;
          used[i] = 1;
          const loop = [segs[i][0], segs[i][1]];
          let tip = segs[i][1];
          let guard = segs.length + 8;
          while (guard-- > 0) {
            const k = keyPt(tip);
            if (k === keyPt(loop[0])) break;
            const cand = byPoint.get(k);
            let ni = -1;
            if (cand) for (const ci of cand) { if (!used[ci]) { ni = ci; break; } }
            if (ni < 0) break;
            used[ni] = 1;
            const s = segs[ni];
            const other = keyPt(s[0]) === k ? s[1] : s[0];
            loop.push(other);
            tip = other;
          }
          if (loop.length >= 3 && keyPt(loop[0]) === keyPt(loop[loop.length - 1])) {
            loop.pop();
            if (loop.length >= 3) tpaths.push(loop);
          }
        }
      }
      if (!tpaths.length) {
        if (typeof console !== 'undefined') {
          console.warn('[boolean] tool produced no usable geometry', {
            toolTypes: toolEnts.map(te => te && te.type),
            keys: toolEnts[0] ? Object.keys(toolEnts[0]) : [],
            polyCount: tpaths.length
          });
        }
        toast('Tool has no usable geometry');
        return;
      }
      const wound = assignWindingByHierarchy(tpaths);
      let clipPaths;
      if (wound.length === 1) {
        clipPaths = [toPath(wound[0])];
      } else {
        const tc = new Lib.Clipper();
        tc.AddPaths(wound.map(toPath), Lib.PolyType.ptSubject, true);
        const fused = new Lib.Paths();
        tc.Execute(Lib.ClipType.ctUnion, fused, Lib.PolyFillType.pftNonZero, Lib.PolyFillType.pftNonZero);
        clipPaths = [];
        for (const path of fused) if (path && path.length >= 3) clipPaths.push(path);
      }
      cl.AddPaths(clipPaths, Lib.PolyType.ptClip, true);
    }

    const raw = new Lib.Paths();
    const op = mode === 'union' ? Lib.ClipType.ctUnion
      : mode === 'intersect' ? Lib.ClipType.ctIntersection
      : Lib.ClipType.ctDifference;
    cl.Execute(op, raw, Lib.PolyFillType.pftNonZero, Lib.PolyFillType.pftNonZero);

    const result = [];
    for (const path of raw) {
      if (!path || path.length < 3) continue;
      const pts = [];
      for (const pt of path) {
        const x = pt.X / OFFSET_SCALE, y = pt.Y / OFFSET_SCALE;
        const last = pts[pts.length - 1];
        if (last && Math.hypot(x - last.x, y - last.y) < OFFSET_PRECISION * 0.5) continue;
        pts.push({ x, y });
      }
      if (pts.length >= 3 && Math.abs(signedAreaPts(pts)) > 1e-6) result.push(pts);
    }
    if (!result.length) {
      if (typeof console !== 'undefined') {
        console.warn('[boolean] container op left nothing', {
          mode,
          rawPaths: raw ? raw.length : -1,
          subjectEnts: subjectEnts.length,
          targetTypes: targets.map(t => t && t.type),
          toolEnts: toolEnts.length
        });
      }
      toast('That operation leaves nothing');
      return;
    }
    const refEnt = targets[0];
    const color = (refEnt && colorOf(refEnt)) || ui.color;

    pushHistory();
    const removed = new Set();
    if (!keep) {
      for (const t of targets) removed.add(+t.id);
      if (!keepTool) for (const te of toolEnts) removed.add(+te.id);
    } else if (mode === 'cut') {
      // cut-keep: only the tool stays; targets are consumed
      for (const t of targets) removed.add(+t.id);
    }
    removeEntities([...removed]);

    const fitResult = settings.booleanFit !== 'poly';
    const fitTol = isFinite(+settings.curveFitTol) && +settings.curveFitTol > 0 ? +settings.curveFitTol : 0.2;
    const fitSharp = isFinite(+settings.curveSharpAngle) ? +settings.curveSharpAngle : 25;
    const madeIds = [];
    for (const pts of result) {
      let id = null;
      if (fitResult) {
        id = addFittedSpline(pts, color, { tol: fitTol, sharpAngle: fitSharp, closed: true });
      }
      if (!id) id = addPanelEntity(pts, color);
      if (id) madeIds.push(id);
    }
    ui.selection = madeIds.map(id => ({ kind: 'entity', id }));
    invalidateLoops();
    commit();
    const what = mode === 'union' ? 'Union' : mode === 'cut' ? 'Cut' : 'Intersection';
    toast(what + ' (container) · ' + madeIds.length + ' result loop' + (madeIds.length === 1 ? '' : 's'));
  }

  function cmdBoolean(mode) {
    // "keep" modes (Shift+click, or Ctrl+Shift+- for cut) run the operation
    // but leave every ORIGINAL loop in the drawing; the result is added on
    // top of them. cut-keep keeps only the tool, since the targets are what
    // the cut removes.
    const keep = mode === 'cut-keep' || mode === 'union-keep' || mode === 'intersect-keep';
    const effMode = mode === 'cut-keep' ? 'cut'
      : mode === 'union-keep' ? 'union'
      : mode === 'intersect-keep' ? 'intersect' : mode;
    const keepTool = keep;
    const isUnion = effMode === 'union';

    // If the selection contains container entities (array/group/art, text,
    // image) the boolean must flatten them to curves and treat the LAST picked
    // entity as ONE unit (its contours are unioned internally) — see
    // runContainerBoolean below. Plain non-container selections keep the
    // existing loop-based exact/Clipper pipeline.
    const selEnts = [];
    {
      const guides = (typeof ownedGuideIds === 'function') ? ownedGuideIds() : new Set();
      for (const s of ui.selection) {
        if (!s || s.kind !== 'entity') continue;
        const e = _H.state.entities[s.id];
        if (!e || !entityEditable(e) || guides.has(+e.id) || e.type === 'note' || e.type === 'image') continue;
        selEnts.push(e);
      }
    // If a live clone (`array` / `kind: 'clone'`) is used as a target (or in
    // union / non-keep operations), explode it into independent curves first so
    // its link to the master is severed and it participates cleanly in PathBool.
    if (typeof explodeArrayToCurves === 'function') {
      const hasClone = selEnts.some(e => e.type === 'array' && e.kind === 'clone');
      if (hasClone) {
        const lastEnt = selEnts[selEnts.length - 1];
        const explodedAny = [];
        for (let i = 0; i < selEnts.length; i++) {
          const e = selEnts[i];
          if (!(e.type === 'array' && e.kind === 'clone')) continue;
          const isTool = !isUnion && e === lastEnt;
          if (keepTool && isTool) continue; // cut-keep keeps the tool clone intact
          if (keep && !isTool) continue;    // union-keep / intersect-keep keeps originals
          if (!explodedAny.length) pushHistory();
          const ids = explodeArrayToCurves(e);
          if (ids && ids.length) {
            explodedAny.push({ oldId: +e.id, newIds: ids });
          }
        }
        if (explodedAny.length) {
          const repMap = new Map(explodedAny.map(x => [x.oldId, x.newIds]));
          removeEntities(explodedAny.map(x => x.oldId));
          const nextSel = [];
          for (const s of ui.selection) {
            if (s && s.kind === 'entity' && repMap.has(+s.id)) {
              for (const nid of repMap.get(+s.id)) nextSel.push({ kind: 'entity', id: nid });
            } else {
              nextSel.push(s);
            }
          }
          ui.selection = nextSel;
          invalidateLoops();
          selEnts.length = 0;
          for (const s of ui.selection) {
            if (!s || s.kind !== 'entity') continue;
            const e = _H.state.entities[s.id];
            if (!e || !entityEditable(e) || guides.has(+e.id) || e.type === 'note' || e.type === 'image') continue;
            selEnts.push(e);
          }
        }
      }
    }
    const hasContainer = selEnts.some(e => e.type === 'art' || e.type === 'array' || e.type === 'text');
      if (hasContainer) {
        runContainerBoolean(effMode, selEnts, keep, keepTool);
        return;
      }
    }
    // Cut / intersect take their tool from the LAST selected loop; reorder so
    // that loop becomes the first (tool) unit. Union has no tool. When the
    // "Tool loops (compound)" setting is > 1, the N most-recently-selected
    // loops are fused into ONE tool region (e.g. two concentric circles form a
    // ring tool), so the target/tool split follows selection recency.
    const allPicked = orderLoopsBySelection(pickedLoops(), !isUnion);
    // Duplicate loops over the same region (a box as lines + as a fitted
    // spline) must count once for the OPERATION — but every selected loop is
    // still eaten, so the twin never litters the result plane.
    const picked = dedupeLoops(allPicked);
    const nTools = isUnion ? 1 : Math.round(clamp(+settings.boolToolLoops || 1, 1, 4));
    if (picked.length < (isUnion ? 2 : nTools + 1)) {
      toast(isUnion ? 'Select two or more loops, then press Ctrl++'
        : (nTools > 1
            ? 'Select the target loop(s) first, then ' + nTools + ' tool loop(s) last'
            : 'Select the target loop first, then the tool loop last'));
      return;
    }
    let targets, toolLoops;
    if (isUnion) {
      targets = picked;
      toolLoops = [];
    } else {
      // most-recently-selected first; the first nTools loops are the tool
      const rec = loopsByRecency(picked);
      toolLoops = rec.slice(0, nTools);
      const toolSet = new Set(toolLoops);
      targets = picked.filter(L => !toolSet.has(L));
    }
    // Which of the selected loops survive the operation? In keep mode the
    // kept set differs per operation:
    //   cut-keep       -> only the TOOL stays (the user asked "toolnya tidak
    //                     dihapus"); the targets are what a cut eats
    //   union-keep     -> every original stays (union adds one merged outline)
    //   intersect-keep -> every original stays (intersect adds the overlap)
    // Without keep everything selected is consumed and replaced by the result.
    const keptLoops = keep
      ? (effMode === 'cut'
          ? allPicked.filter(L => toolLoops.some(T => loopsSameRegion(L, T)))   // keep the tool(s)
          : allPicked)                                                          // keep every original
      : [];
    // loops to remove: every selected loop except the ones kept above.
    const removedLoops = allPicked.filter(L => !keptLoops.includes(L));
    // exact engine first: no flatten, no re-fit, corners stay constraint-safe
    const PB = pathBoolLib();
    if (!PB) {
      // settings ask for the exact engine but the library never loaded — a
      // stale cached index.html is the usual cause. Falling back silently to
      // Clipper+fit here is what produced distorted results, so refuse loudly
      // instead.
      if (settings.booleanFit !== 'clipper') {
        toast('Exact boolean needs tools/path-bool.js — hard reload (Ctrl+Shift+R)');
        console.warn('booleanFit=exact but window.PathBool is missing — index.html or tools/path-bool.js is stale');
        return;
      }
    } else if (cmdBooleanExact(PB, effMode, picked, removedLoops, keepTool, keptLoops, toolLoops, targets)) {
      return;
    }
    console.info('[boolean] loops mode=' + effMode + ' engine=Clipper (fallback)');
    const Lib = clipperLib();
    if (!Lib) {
      toast('Boolean operations need tools/path-bool.js or tools/clipper.js');
      return;
    }
    // winding must not decide the boolean: under NonZero, loops wound in
    // opposite directions cancel inside their overlap (union grows holes, cut
    // keeps the overlap). Every picked loop is a solid, so each one is made
    // positive on its own — normalizeWinding() would be wrong here: for merely
    // overlapping (not nested) loops its containment probe lands in the
    // overlap and flips one loop, cancelling exactly the area to merge.
    const fix = (loop) => {
      const pts = (loop.poly || []).slice();
      if (signedAreaPts(pts) < 0) pts.reverse();
      return pts;
    };
    const toPath = (pts) => pts.map(p => ({
      X: Math.round(p.x * OFFSET_SCALE), Y: Math.round(p.y * OFFSET_SCALE)
    }));
    const cl = new Lib.Clipper();
    // Hierarchy-aware subject assembly: loops contained inside another selected
    // loop are HOLES (opposite winding), not solids to union. This keeps e.g.
    // an outer+inner rectangle pair as a real ring when a crossing tool cuts it.
    const levels = new Array(picked.length).fill(0);
    for (let i = 0; i < picked.length; i++) {
      const A = picked[i];
      if (!A || !A.poly || A.poly.length < 3) continue;
      const probe = (typeof interiorProbe === 'function') ? interiorProbe(A.poly) : null;
      if (!probe) continue;
      for (let j = 0; j < picked.length; j++) {
        if (i === j) continue;
        const B = picked[j];
        if (B && B.poly && B.poly.length >= 3 && pointInPoly(probe, B.poly)) {
          levels[i] = Math.max(levels[i], levels[j] + 1);
        }
      }
    }
    const subjectSolids = [];
    const subjectHoles = [];
    const subjectLoops = isUnion ? picked : targets;
    subjectLoops.forEach((L) => {
      if (!isUnion) {
        const idx = picked.indexOf(L);
        if (idx >= 0 && (levels[idx] % 2 === 1)) { subjectHoles.push(L); return; }
      }
      subjectSolids.push(L);
    });
    const addSubjectLoop = (L) => cl.AddPaths([toPath(fix(L))], Lib.PolyType.ptSubject, true);
    for (const L of subjectSolids) addSubjectLoop(L);
    for (const L of subjectHoles) {
      const pts = fix(L).slice().reverse();   // holes wind opposite to solids
      cl.AddPaths([toPath(pts)], Lib.PolyType.ptSubject, true);
    }
    // The tool is the compound of the selected tool loops (usually one). Its
    // loops follow the same hierarchy rule as the subject: a tool loop inside
    // another tool loop is a HOLE (opposite winding), so e.g. two concentric
    // circles act as a ring-shaped tool.
    if (toolLoops.length) {
      const tLevels = new Array(toolLoops.length).fill(0);
      for (let i = 0; i < toolLoops.length; i++) {
        const A = toolLoops[i];
        if (!A || !A.poly || A.poly.length < 3) continue;
        const probe = (typeof interiorProbe === 'function') ? interiorProbe(A.poly) : null;
        if (!probe) continue;
        for (let j = 0; j < toolLoops.length; j++) {
          if (i === j) continue;
          const B = toolLoops[j];
          if (B && B.poly && B.poly.length >= 3 && pointInPoly(probe, B.poly)) {
            tLevels[i] = Math.max(tLevels[i], tLevels[j] + 1);
          }
        }
      }
      for (let i = 0; i < toolLoops.length; i++) {
        const L = toolLoops[i];
        const pts = fix(L).slice();
        if (tLevels[i] % 2 === 1) pts.reverse();   // nested tool loop = hole
        cl.AddPaths([toPath(pts)], Lib.PolyType.ptClip, true);
      }
    }
    const clipOp = effMode === 'cut' ? Lib.ClipType.ctDifference
      : effMode === 'intersect' ? Lib.ClipType.ctIntersection : Lib.ClipType.ctUnion;
    // PolyTree keeps nested holes — read every contour node (outer AND holes).
    const tree = new Lib.PolyTree();
    cl.Execute(clipOp, tree, Lib.PolyFillType.pftNonZero, Lib.PolyFillType.pftNonZero);
    const result = [];
    const nodePolys = (Array.isArray(tree.m_AllPolys) ? tree.m_AllPolys : [])
      .concat((Array.isArray(tree.Childs) ? tree.Childs : []) || []);
    for (const node of nodePolys) {
      const path = (node && (node.m_polygon || node.Contour)) || null;
      if (!path || path.length < 3) continue;
      const pts = [];
      for (const pt of path) {
        const x = pt.X / OFFSET_SCALE, y = pt.Y / OFFSET_SCALE;
        const last = pts[pts.length - 1];
        if (last && Math.hypot(x - last.x, y - last.y) < OFFSET_PRECISION * 0.5) continue;
        pts.push({ x, y });
      }
      if (pts.length >= 3 && Math.abs(signedAreaPts(pts)) > 1e-6) result.push(pts);
    }
    if (!result.length) {
      toast('That operation leaves nothing');
      return;
    }
    // colour of the target loop(s), or the first loop for a union
    const refLoop = isUnion ? picked[0] : targets[0];
    const firstEnt = _H.state.entities[loopEntities(refLoop)[0]];
    const color = (firstEnt && colorOf(firstEnt)) || ui.color;
    pushHistory();
    const removed = new Set();
    // keepTool (Ctrl+Shift+-): the tool stays in the drawing — only the
    // targets are consumed and replaced by the result.
    for (const loop of removedLoops) {
      for (const eid of loopEntities(loop)) removed.add(+eid);
    }
    removeEntities([...removed]);
    // The result is rebuilt as real curves unless the user asked for the exact
    // outline: Clipper returns a dense polyline (one vertex per tessellated arc
    // sample plus one per crossing), which stays segmented forever otherwise —
    // making them go round via Ctrl+K by hand. The crossings come out as sharp
    // corners because the fitter splits a run wherever it turns more than the
    // curve sharp corner setting.
    const fitResult = settings.booleanFit !== 'poly';
    const fitTol = isFinite(+settings.curveFitTol) && +settings.curveFitTol > 0 ? +settings.curveFitTol : 0.2;
    const fitSharp = isFinite(+settings.curveSharpAngle) ? +settings.curveSharpAngle : 25;
    const madeIds = [];
    let fittedN = 0;
    for (const pts of result) {
      let id = null;
      if (fitResult) {
        id = addFittedSpline(pts, color, { tol: fitTol, sharpAngle: fitSharp, closed: true });
        if (id) fittedN++;
      }
      // a fit that refuses (a degenerate or tiny loop) falls back to the outline
      if (!id) id = addPanelEntity(pts, color);
      if (id) madeIds.push(id);
    }
    ui.selection = madeIds.map(id => ({ kind: 'entity', id }));
    commit();
    const what = isUnion ? 'Union' : effMode === 'cut' ? 'Cut' : 'Intersection';
    const nodes = madeIds.reduce((n, id) => {
      const ent = _H.state.entities[id];
      return n + (ent && ent.pts ? ent.pts.length : 0);
    }, 0);
    toast(what + ': ' + picked.length + ' loops \u2192 ' + madeIds.length +
      ' result' + (madeIds.length === 1 ? '' : 's') +
      (keepTool ? ' \u00b7 originals kept' : '') +
      (fittedN
        ? ' \u00b7 ' + nodes + ' node' + (nodes === 1 ? '' : 's') + ' \u00b7 ' + fmt(fitTol) + ' mm'
        : ' \u00b7 polyline kept'));
  }

  // CDR vector import: parse first, then the options dialog decides how text
  // arrives (comment / text object / skip) and whether colours are kept.

  return {
    pathBoolLib,
    normalizeSplineWinding,
    boolLoopsExact,
    polyBoolOp,
    runContainerBoolean,
    cmdBoolean
  };
};

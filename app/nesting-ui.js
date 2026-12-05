// MiniKarya lazy feature module: nesting
window.MiniKaryaModules = window.MiniKaryaModules || Object.create(null);
window.MiniKaryaModules["nesting"] = function init_nesting(_H) {
  'use strict';
  const {
    getLoops, ownedGuideIds, loopShapeSelected, loopEntities, isConstructionColor, colorOf, entityEditable, selected, entityFullySelectedByPoints, textOutlineWorld, signedAreaPts, pointInPoly, P, xfBlock, toast, pushHistory, removeEntities, ui, newId, invalidateLoops, commit, NestIO, SCRIPT_BASE, entityPointIds
  } = _H;

  const NEST_OUT_GAP = 50; // mm between the sheet and the result block
  const NEST_PREFS_KEY = 'minikarya.v1.nestPrefs';
  // Debug logging gate: set false (or strip the nestLog calls) once nesting is
  // verified end to end — the logs exist to diagnose layout bugs fast.
  const NEST_DEBUG = true;
  function nestLog(...args) { if (NEST_DEBUG) console.log('[nest]', ...args); }
  let nestJob = null; // { stateAtStart, cancelled, done, total, running, infinite, best, seed }
  let nestJobSeq = 0;
  let nestLastSpec = null; // last run's entity ids + params, for Re-nest / ∞

  const NEST_PRESETS = {
    fast:     { pop: 4,  gen: 2,  mut: 0.12, ls: 3,  grid: 6, maxVerts: 40 },
    balanced: { pop: 8,  gen: 6,  mut: 0.12, ls: 8,  grid: 4, maxVerts: 56 },
    max:      { pop: 14, gen: 12, mut: 0.15, ls: 16, grid: 2, maxVerts: 72 }
  };

  function nestApplyPreset(presetName) {
    const p = NEST_PRESETS[presetName];
    if (!p) return;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
    set('nest-pop', p.pop);
    set('nest-gen', p.gen);
    set('nest-mut', p.mut);
    set('nest-ls', p.ls);
    set('nest-grid', p.grid);
  }

  function nestPrefsLoad() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(NEST_PREFS_KEY) || '{}') || {}; } catch (err) { saved = {}; }
    const set = (id, v) => { const el = document.getElementById(id); if (el && v != null) el.value = v; };
    set('nest-preset', saved.preset);
    set('nest-spacing', saved.spacing);
    set('nest-grid', saved.grid);
    set('nest-rotation', saved.rotation);
    set('nest-pop', saved.pop);
    set('nest-gen', saved.gen);
    set('nest-mut', saved.mut);
    set('nest-ls', saved.ls);
    // multiSheet removed from the UI: auto-added sheets are always allowed.
    if (typeof saved.flip === 'boolean') {
      const el = document.getElementById('nest-flip');
      if (el) el.checked = saved.flip;
    }
    if (typeof saved.infinite === 'boolean') {
      const el = document.getElementById('nest-infinite');
      if (el) el.checked = saved.infinite;
    }
  }

  function nestPrefsSave() {
    const val = (id) => { const el = document.getElementById(id); return el ? el.value : null; };
    const flip = document.getElementById('nest-flip');
    const inf = document.getElementById('nest-infinite');
    try {
      localStorage.setItem(NEST_PREFS_KEY, JSON.stringify({
        preset: val('nest-preset'),
        spacing: val('nest-spacing'), grid: val('nest-grid'),
        rotation: val('nest-rotation'),
        pop: val('nest-pop'), gen: val('nest-gen'), mut: val('nest-mut'),
        ls: val('nest-ls'),
        flip: flip ? flip.checked : false,
        infinite: inf ? inf.checked : false
      }));
    } catch (err) { /* private mode: settings just do not persist */ }
  }

  // The loops worth nesting: fully selected, not owned guide lines. Returns
  // { sheetLoops, partLoops } — green loops (all entities #00ff00) are sheet
  // candidates, everything else is a part. A TEXT object is a part too: it is
  // atomic (one object = the whole string), so it is added here as a synthetic
  // "loop" whose polygon is the convex hull of its glyph outlines.
  function nestCollectLoops() {
    const loops = getLoops();
    const guides = ownedGuideIds();
    const sheetLoops = [];
    const partLoops = [];
    for (const loop of loops) {
      if (!loopShapeSelected(loop)) continue;
      const eids = loopEntities(loop).filter(eid => !guides.has(+eid));
      if (!eids.length) continue;
      const allGreen = eids.every(eid => {
        const e = _H.state.entities[eid];
        return e && isConstructionColor(colorOf(e));
      });
      (allGreen ? sheetLoops : partLoops).push({ loop, entityIds: eids });
    }
    // Text never comes out of getLoops() (it owns no points), but it IS real
    // cut geometry. A text is one rigid part — the hull keeps the letters
    // together — and the clone that lands in the layout draws the real glyphs
    // (arrayShapesOf traces them, exactly like a cloned group).
    for (const id in _H.state.entities) {
      const e = _H.state.entities[id];
      if (!e || e.type !== 'text') continue;
      if (guides.has(+id) || !entityEditable(e)) continue;
      if (!selected('entity', +id) && !entityFullySelectedByPoints(+id)) continue;
      const rec = nestTextRec(e);
      if (rec) partLoops.push(rec);
    }
    // Detached clones/arrays (e.g. Ctrl+Shift+L) own their own shapes and are
    // valid rigid parts for nesting, using their convex hull like text.
    for (const id in _H.state.entities) {
      const e = _H.state.entities[id];
      if (!e || e.type !== 'array') continue;
      if (Array.isArray(e.masters) && e.masters.length) continue;
      if (guides.has(+id) || !entityEditable(e)) continue;
      if (!selected('entity', +id) && !entityFullySelectedByPoints(+id)) continue;
      const pts = [];
      for (const pl of (_H.entityWorldPolylines ? _H.entityWorldPolylines(e) : [])) {
        for (const p of (pl.pts || [])) pts.push(p);
      }
      const hull = nestHull(pts);
      if (hull) partLoops.push({ loop: { poly: hull, entityIds: [+id] }, entityIds: [+id], isText: true });
    }
    return { sheetLoops, partLoops };
  }

  // Convex hull (monotone chain) of a point cloud, world mm. Used for text:
  // the glyph outlines are many rings (letters plus counters), while the engine
  // packs ONE outer ring per part — the hull is that ring.
  function nestHull(points) {
    const pts = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
    if (pts.length < 3) return null;
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop(); upper.pop();
    const hull = lower.concat(upper);
    return hull.length >= 3 ? hull : null;
  }

  // A text as a nestable part: { loop, entityIds, isText }. The polygon is the
  // hull of every glyph outline point; the clone later draws the true glyphs.
  function nestTextRec(e) {
    if (!e || e.type !== 'text') return null;
    const out = textOutlineWorld(e);
    if (!out || !Array.isArray(out.loops) || !out.loops.length) return null;
    const pts = [];
    for (const loop of out.loops) {
      if (!loop) continue;
      for (const p of loop) {
        if (p && isFinite(p.x) && isFinite(p.y)) pts.push({ x: p.x, y: p.y });
      }
    }
    const hull = nestHull(pts);
    if (!hull) return null;
    return {
      loop: { poly: hull, area: Math.abs(signedAreaPts(hull)), circle: null },
      entityIds: [+e.id],
      isText: true
    };
  }

  // Group part loops into objects: a loop fully inside another loop becomes
  // that loop's hole (compound part = one object). Uses the sampled loop
  // polygon and pointInPoly from core.js.
  //
  // A TEXT follows exactly the same rule: a string engraved inside a plate is
  // part of THAT part (one compound object), not a piece of its own — the
  // clone that lands carries the text master and the two move together.
  function nestGroupParts(partLoops) {
    const items = partLoops.map(rec => ({ rec, area: rec.loop.area }));
    items.sort((a, b) => b.area - a.area); // outer candidates first
    const objects = [];
    for (const it of items) {
      let parent = null;
      for (const obj of objects) {
        const poly = obj.outer.loop.poly;
        if (poly && poly.length > 2 && pointInPoly(it.rec.loop.poly[0], poly)) { parent = obj; break; }
      }
      if (parent) parent.holeRecs.push(it.rec);
      else objects.push({ outer: it.rec, holeRecs: [] });
    }
    return objects;
  }

  // Build the engine part entries from the selection: one entry per object
  // (outer + holes as extra paths), variants per rotation/flip, plus the green
  // sheet entry. Everything is a copy — the engine never touches the document.
  // Engine input simplification: the search's collision test is O(n * m) in
  // vertex counts, so the display polygons (72 points per circle, 12 per curve
  // span, and every sample of an imported outline) make it crawl — a 400-point
  // part costs ~7x the time of the same part at ~120 points, with the layout
  // unchanged. Only the COPY handed to the engine is reduced; the clones draw
  // the master's real geometry, and the placement matrix is rebuilt from it.
  const NEST_SIMPLIFY_MM = 0.02;
  function nestEnginePoly(poly, GEOM) {
    const buf = poly.map(p => ({ x: p.x * GEOM, y: p.y * GEOM }));
    const simp = MiniKaryaNest.GeometryUtil.rdpClosed(buf, NEST_SIMPLIFY_MM * GEOM);
    if (simp.length < 3) return buf.map(p => new MiniKaryaNest.Point(p.x, p.y));
    const a0 = Math.abs(MiniKaryaNest.Path.getSignedArea(buf));
    const a1 = Math.abs(MiniKaryaNest.Path.getSignedArea(simp));
    // A shape small enough to collapse under the tolerance keeps its points.
    if (a0 > 0 && Math.abs(a1 - a0) / a0 > 0.01) {
      return buf.map(p => new MiniKaryaNest.Point(p.x, p.y));
    }
    return simp.map(p => new MiniKaryaNest.Point(p.x, p.y));
  }

  // Read a "how many pieces" comment placed inside an object: any note entity
  // whose anchor sits inside the object's outer polygon contributes a count from
  // its text (leading integer). The largest such count wins; a part with no
  // comment / no number is made once. Counts are clamped to a sane ceiling.
  const NEST_MAX_COPIES = 500;
  function nestCommentCount(rec) {
    let count = 1;
    if (!rec || !rec.loop || !rec.loop.poly || rec.loop.poly.length < 3) return count;
    for (const id in _H.state.entities) {
      const e = _H.state.entities[id];
      if (!e || e.type !== 'note') continue;
      if (e.p == null) continue;
      const anchor = P(e.p);
      if (!anchor || !isFinite(anchor.x) || !isFinite(anchor.y)) continue;
      if (!pointInPoly(anchor, rec.loop.poly)) continue;
      const m = String(e.text || '').match(/\d+/);
      if (m) {
        const n = parseInt(m[0], 10);
        if (n >= 1 && n <= NEST_MAX_COPIES && n > count) count = n;
      }
    }
    return count;
  }

  function nestBuildEntries(sheetLoops, objects, spacingMm, rotation, flip) {
    const GEOM = MiniKaryaNest.GEOM_SCALE;
    const angles = nestRotationAngles(rotation);
    // variant list: for each angle one base variant, plus a flipped twin when
    // flip is on (so rotList order is angle0, angle0-flip, angle1, ...)
    const rotList = [];
    for (const a of angles) {
      rotList.push({ a, f: false });
      if (flip) rotList.push({ a, f: true });
    }
    const entries = [];
    let nextOrigin = 1; // unique originIndex per placed copy (0 is the sheet)
    // parts: poly (mm -> engine units); offset() grows by distance/2 on every
    // side, so offset(spacingMm) reserves spacingMm/2 per part — the packing
    // gap between two ORIGINAL outlines ends up exactly spacingMm (reference
    // behaviour: packing uses the grown shape, the result draws the original).
    for (let oi = 0; oi < objects.length; oi++) {
      const obj = objects[oi];
      // Engine space == WORLD mm, Y-up, NO flip: what the engine packs is
      // what the clone draws (upright). The engine packs small-y first, so
      // the block grows from the sheet's y=0; nestApplyResult centers the
      // finished block inside the sheet frame vertically.
      // ClipperOffset only keeps a hole when its winding opposes the outer
      // path, so the hole poly is reversed when needed before building the
      // engine Path.
      const mkPath = (rec, holes) => {
        const paths = [nestEnginePoly(rec.loop.poly, GEOM)];
        const outerArea = MiniKaryaNest.Path.getSignedArea(paths[0]);
        for (const h of holes) {
          // A text carried by a part is ENGRAVING, not a void: it stays out of
          // the packed ring (the clone draws it from the text master anyway),
          // so the plate is still offset/packed as a solid plate.
          if (h.isText) continue;
          const hp = nestEnginePoly(h.loop.poly, GEOM);
          if (Math.sign(MiniKaryaNest.Path.getSignedArea(hp)) === Math.sign(outerArea)) hp.reverse();
          paths.push(hp);
        }
        return new MiniKaryaNest.Path(paths, oi + 1, null, null);
      };
      const base = mkPath(obj.outer, obj.holeRecs);
      base.align();
      // Spacing is a pure PREPROCESSOR (exactly like nestjs2): offset the part
      // outward by spacing/2 per side once, before nesting. It never plays a
      // role during the search itself. Sp = 0 means no offset at all.
      const opart = base.clone().offset(spacingMm);
      const variants = [];
      for (const { a: rot, f: useFlip } of rotList) {
        const v = opart.clone();
        if (useFlip) v.flip();
        if (rot !== 0) v.rotate(rot);
        else v.align();
        variants.push(v);
      }
      // One entry per requested copy: a comment inside the part sets how many
      // pieces to cut; all copies share the same master geometry (_rec) so the
      // finished layout holds that many clones of the same object.
      const copies = nestCommentCount(obj.outer);
      for (let c = 0; c < copies; c++) {
        const idx = nextOrigin++;
        // Every copy's variants must carry THIS entry's originIndex: the engine
        // tags each placed part with its variant's originIndex. Sharing the
        // object-level Path originIndex (oi+1) across all copies drift the
        // numbering when an earlier object has multiple copies, so a later
        // object's placements looked up the WRONG master -> e.g. F drew as A.
        const cvariants = variants.map(v => {
          const cl = v.clone();
          cl.originIndex = idx;
          return cl;
        });
        entries.push({
          originIndex: idx,
          lcolor: null,
          childIndex: [],
          variants: cvariants,
          _rec: { outer: obj.outer, holes: obj.holeRecs, nPerAngle: flip ? 2 : 1 }
        });
      }
    }
    // Sheets: one or more green loops, same space as the parts (world mm).
    // Ordered left-to-right (minX), then bottom-to-top (minY), so Sheet 1
    // matches the leftmost green box on canvas.
    // A numeric note placed inside a green sheet loop (and NOT inside any part
    // polygon) sets how many copies of that sheet are available. Sheet origin
    // indices are 0, -1, -2, ... so sheet 0 keeps 0 and parts stay 1..N.
    if (sheetLoops && sheetLoops.length >= 1) {
      const sheetBox = (rec) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of rec.loop.poly) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
        return { minX, minY, maxX, maxY };
      };
      const sortedSheets = sheetLoops.slice().sort((a, b) => {
        const ba = sheetBox(a), bb = sheetBox(b);
        if (Math.abs(ba.minX - bb.minX) > 1e-3) return ba.minX - bb.minX;
        return ba.minY - bb.minY;
      });
      const sheetCounts = new Map();
      const sheetExplicit = new Map();
      const maxSheetCopies = 50;
      for (const id in _H.state.entities) {
        const e = _H.state.entities[id];
        if (!e || e.type !== 'note' || e.p == null) continue;
        const anchor = P(e.p);
        if (!anchor || !isFinite(anchor.x) || !isFinite(anchor.y)) continue;
        const m = String(e.text || '').match(/\d+/);
        if (!m) continue;
        const n = parseInt(m[0], 10);
        if (!(n >= 1 && n <= NEST_MAX_COPIES)) continue;
        // Notes inside a part outer polygon belong to that part, not to an enclosing sheet.
        let insidePart = false;
        for (let oi = 0; oi < objects.length; oi++) {
          const op = objects[oi].outer && objects[oi].outer.loop && objects[oi].outer.loop.poly;
          if (op && op.length > 2 && pointInPoly(anchor, op)) { insidePart = true; break; }
        }
        if (insidePart) continue;
        // Assign to the smallest-area green sheet containing this note.
        let owner = null, ownerArea = Infinity;
        for (const srec of sortedSheets) {
          const sp = srec.loop && srec.loop.poly;
          if (!sp || sp.length < 3) continue;
          if (pointInPoly(anchor, sp)) {
            const area = Math.abs(srec.loop.area || 0);
            if (area < ownerArea) { owner = srec; ownerArea = area; }
          }
        }
        if (owner) {
          const clamped = Math.min(maxSheetCopies, n);
          const prev = sheetCounts.get(owner) || 0;
          if (clamped > prev) sheetCounts.set(owner, clamped);
          sheetExplicit.set(owner, true);
        }
      }
      let nextSheetOrigin = 0;
      let totalEmitted = 0;
      for (const rec of sortedSheets) {
        const copies = sheetCounts.get(rec) || 1;
        const explicitNote = !!sheetExplicit.get(rec);
        const baseRing = nestEnginePoly(rec.loop.poly, GEOM);
        for (let c = 0; c < copies && totalEmitted < maxSheetCopies; c++) {
          const sOrigin = nextSheetOrigin--;
          const ringCopy = baseRing.map(pt => pt.clone());
          const sheetPath = new MiniKaryaNest.Path([ringCopy], sOrigin, null, '#00ff00');
          sheetPath.align();
          entries.push({
            originIndex: sOrigin,
            lcolor: '#00ff00',
            childIndex: [],
            variants: [sheetPath],
            _rec: { outer: rec, holes: [] },
            _sheetExplicitNote: explicitNote
          });
          totalEmitted++;
        }
      }
    }
    return entries;
  }

  // Rotation angles from a string — full nestjs2 syntax (ported from
  // main.js._getRotationAngles):
  //   "0" / "90"            single angle
  //   "1" / "2" / "3" / "4" / "8"   presets (0 / 0,180 / 0,90 / 0,90,180,270 / 8 x 45)
  //   "0,90,180"            comma-separated angles
  //   "0-360:90"            range with step ("0-90:15,180,270" mixes both)
  function nestRotationAngles(rotationString) {
    if (!rotationString) return [0];
    const rotation = String(rotationString);
    // old integer presets (only when the string is a bare number)
    const rotationInt = parseInt(rotation);
    if (!rotation.includes(',') && !rotation.includes('-') && !isNaN(rotationInt)) {
      switch (rotationInt) {
        case 1: return [0];
        case 2: return [0, 180];
        case 3: return [0, 90];
        case 4: return [0, 90, 180, 270];
        case 8: return [0, 45, 90, 135, 180, 225, 270, 315];
      }
    }
    // comma-separated items, each a number or a "start-end:step" range
    const items = rotation.split(',').map(s => s.trim());
    const angleSet = new Set();
    for (const item of items) {
      const rangeMatch = item.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
      if (rangeMatch) {
        const start = parseFloat(rangeMatch[1]);
        const end = parseFloat(rangeMatch[2]);
        const step = parseFloat(rangeMatch[3]);
        if (step > 0) {
          for (let angle = start; angle <= end; angle += step) {
            const normalized = ((angle % 360) + 360) % 360;
            angleSet.add(Math.round(normalized * 100) / 100);
          }
        }
      } else {
        const angle = parseFloat(item);
        if (!isNaN(angle)) {
          const normalized = ((angle % 360) + 360) % 360;
          angleSet.add(Math.round(normalized * 100) / 100);
        }
      }
    }
    const angles = Array.from(angleSet).sort((a, b) => a - b);
    return angles.length > 0 ? angles : [0];
  }

  // Validate the current selection and build the whole job input. Returns
  // null (with a toast) when the selection is not usable.
  function nestPrepare() {
    if (xfBlock()) return null;
    if (typeof MiniKaryaNest === 'undefined') {
      toast('Engine nesting belum dimuat (tools/nest.js)');
      return null;
    }
    const sel = nestCollectLoops();
    if (sel.sheetLoops.length === 0 && sel.partLoops.length === 0) {
      toast('Pilih loop yang mau dinesting + minimal satu loop hijau sebagai lembar');
      return null;
    }
    if (sel.sheetLoops.length === 0) {
      toast('Pilih minimal satu loop garis hijau sebagai lembar (sheet)');
      return null;
    }
    if (sel.partLoops.length === 0) {
      toast('Tidak ada loop part di seleksi — pilih loop yang mau dinesting');
      return null;
    }
    const objects = nestGroupParts(sel.partLoops);
    const params = nestReadParams();
    // The spec shape nestRun() takes: sheetLoops/objects plus the params.
    return {
      sheetLoops: sel.sheetLoops, objects,
      spacing: params.spacing, gridMm: params.gridMm,
      rotation: params.rotation, flip: params.flip,
      popSize: params.popSize, generations: params.generations,
      mutation: params.mutation, localSearch: params.localSearch,
      multiSheet: params.multiSheet, preset: params.preset,
      maxVerts: params.maxVerts, infinite: params.infinite,
      partLoops: sel.partLoops
    };
  }

  // Read the nest control-panel parameters straight from the live inputs. Kept
  // separate from nestPrepare() so Re-nest can pick up the CURRENT values (Sp/
  // Grid/Rot/flip/GA/multiSheet/infinite) while still resolving the geometry
  // from the last run's entity ids.
  function nestReadParams() {
    const spacing = Math.max(0, parseFloat(document.getElementById('nest-spacing').value) || 0);
    const gridMm = Math.max(1, parseFloat(document.getElementById('nest-grid').value) || 4);
    const rotation = document.getElementById('nest-rotation').value;
    const flip = document.getElementById('nest-flip').checked;
    const popSize = Math.max(2, parseInt(document.getElementById('nest-pop').value, 10) || 8);
    const generations = Math.max(1, parseInt(document.getElementById('nest-gen').value, 10) || 6);
    const mutEl = document.getElementById('nest-mut');
    let mutation = mutEl ? parseFloat(mutEl.value) : 0.12;
    if (!isFinite(mutation)) mutation = 0.12;
    mutation = Math.min(1, Math.max(0, mutation));
    const lsEl = document.getElementById('nest-ls');
    let localSearch = lsEl ? parseInt(lsEl.value, 10) : 8;
    if (!isFinite(localSearch)) localSearch = 8;
    localSearch = Math.max(0, Math.min(60, localSearch));
    // multiSheet is no longer user-toggled (the checkbox was removed). Sheets
    // now follow the user's selection only: the green boxes (or green boxes
    // with a sheet-count note) define the fixed stock. Parts that do not fit
    // are left OUTSIDE the sheet instead of spawning an auto-added sheet.
    const multiSheet = false;
    const presetEl = document.getElementById('nest-preset');
    const preset = presetEl ? presetEl.value : 'balanced';
    const maxVerts = preset === 'fast' ? 40 : (preset === 'max' ? 72 : 56);
    const infEl = document.getElementById('nest-infinite');
    return {
      spacing, gridMm, rotation, flip, popSize, generations, mutation,
      localSearch, multiSheet, preset, maxVerts,
      infinite: infEl ? infEl.checked : false
    };
  }

  // The spec of the last run is kept as ENTITY IDS only (nestLastSpec, declared
  // with nestJob): Re-nest and the infinite loop must work without re-selecting.
  // Applying a result replaces the selection with the clones, and ids survive
  // the loop-cache invalidation that every apply triggers.
  function nestSpecIds(spec) {
    return {
      sheetIds: (spec.sheetLoops[0].entityIds || []).slice(),
      sheetIdsList: spec.sheetLoops.map(s => (s.entityIds || []).slice()),
      objects: spec.objects.map(o => ({
        outerIds: (o.outer.entityIds || []).slice(),
        holeIds: o.holeRecs.map(h => (h.entityIds || []).slice()),
        // a text part is resolved through its entity id, not through getLoops()
        ...(o.outer.isText ? { text: true } : {})
      })),
      params: {
        spacing: spec.spacing, gridMm: spec.gridMm, rotation: spec.rotation,
        flip: spec.flip, popSize: spec.popSize, generations: spec.generations,
        mutation: spec.mutation, localSearch: spec.localSearch,
        multiSheet: !!spec.multiSheet, preset: spec.preset || 'balanced',
        maxVerts: spec.maxVerts || 56, infinite: spec.infinite
      }
    };
  }

  function nestFindLoop(ids) {
    if (!ids || !ids.length) return null;
    const keyOf = (arr) => arr.map(Number).sort((a, b) => a - b).join(',');
    const want = keyOf(ids);
    const guides = ownedGuideIds();
    for (const loop of getLoops()) {
      const eids = loopEntities(loop).map(Number).filter(id => !guides.has(id));
      if (eids.length && keyOf(eids) === want) return { loop, entityIds: eids };
    }
    return null;
  }

  // Text part by entity id: the hull is rebuilt from the CURRENT glyph
  // outlines, so a re-nest follows an edited string (Re-nest keeps the id).
  function nestTextRecById(id) {
    const e = _H.state.entities[id];
    if (!e || e.type !== 'text') return null;
    return nestTextRec(e);
  }

  // Resolve one remembered rec: a text id rebuilds its hull from the CURRENT
  // glyphs, anything else is looked up in the loop graph. Both the outer and
  // the holes go through here — a text is a normal compound member (engraving
  // on the part), and resolving holes through nestFindLoop() alone silently
  // DROPPED it on every Re-nest (the layout lost the lettering).
  function nestEntityRec(ids) {
    if (!ids || !ids.length) return null;
    const e = _H.state.entities[+ids[0]];
    if (e && e.type === 'text') return nestTextRecById(+ids[0]);
    return nestFindLoop(ids);
  }

  // Rebuild a runnable spec from the remembered ids. null means the geometry it
  // referred to is gone (deleted, merged or redrawn).
  function nestResolveSpec() {
    const mem = nestLastSpec;
    if (!mem) return null;
    const sheetLists = (Array.isArray(mem.sheetIdsList) && mem.sheetIdsList.length)
      ? mem.sheetIdsList
      : (mem.sheetIds ? [mem.sheetIds] : []);
    const sheetLoops = [];
    for (const sids of sheetLists) {
      const sh = nestFindLoop(sids);
      if (!sh) return null;
      sheetLoops.push(sh);
    }
    if (!sheetLoops.length) return null;
    const objects = [];
    for (const o of mem.objects) {
      const outer = o.text ? nestTextRecById(o.outerIds[0]) : nestEntityRec(o.outerIds);
      if (!outer) return null;
      const holeRecs = [];
      for (const h of o.holeIds) {
        const hr = nestEntityRec(h);
        if (hr) holeRecs.push(hr);
      }
      objects.push({ outer, holeRecs });
    }
    if (!objects.length) return null;
    const p = mem.params;
    return {
      sheetLoops, objects,
      spacing: p.spacing, gridMm: p.gridMm, rotation: p.rotation, flip: p.flip,
      popSize: p.popSize, generations: p.generations, mutation: p.mutation,
      localSearch: p.localSearch, multiSheet: !!p.multiSheet,
      preset: p.preset || 'balanced', maxVerts: p.maxVerts || 56,
      infinite: p.infinite
    };
  }

  function nestStart() {
    if (nestJob && nestJob.running) return;
    const prep = nestPrepare();
    if (!prep) return;
    nestLastSpec = nestSpecIds(prep);
    nestRun(prep);
  }

  function nestAgain() {
    if (nestJob && nestJob.running) return;
    const spec = nestResolveSpec();
    if (!spec) {
      toast('Re-nest: geometri dari hasil sebelumnya sudah berubah — pilih loop lagi');
      return;
    }
    const params = nestReadParams();
    spec.spacing = params.spacing;
    spec.gridMm = params.gridMm;
    spec.rotation = params.rotation;
    spec.flip = params.flip;
    spec.popSize = params.popSize;
    spec.generations = params.generations;
    spec.mutation = params.mutation;
    spec.localSearch = params.localSearch;
    spec.multiSheet = params.multiSheet;
    spec.preset = params.preset;
    spec.maxVerts = params.maxVerts;
    spec.infinite = params.infinite;
    nestRun(spec);
  }

  function nestRun(spec) {
    if (nestJob && nestJob.running) return;
    const stateAtStart = _H.state;
    const entries = nestBuildEntries(spec.sheetLoops, spec.objects, spec.spacing, spec.rotation, spec.flip);
    const sheetLoop = spec.sheetLoops[0].loop;
    // Union bounds across ALL selected green sheets so output starts cleanly to
    // the right of every original green frame.
    let sxMin = Infinity, syMin = Infinity, sxMax = -Infinity, syMax = -Infinity;
    for (const srec of spec.sheetLoops) {
      for (const p of srec.loop.poly) {
        sxMin = Math.min(sxMin, p.x); syMin = Math.min(syMin, p.y);
        sxMax = Math.max(sxMax, p.x); syMax = Math.max(syMax, p.y);
      }
    }
    const ga = new MiniKaryaNest.NFPGA();
    ga.setSpacing(spec.spacing);
    ga.setAllowFlip(spec.flip);
    ga.setGAParams(spec.popSize, spec.generations, spec.mutation);
    if (spec.localSearch != null) ga.localSearchBudget = spec.localSearch;
    if (spec.maxVerts != null) ga.maxVerts = spec.maxVerts;

    const sheetEntries = entries.filter(e => e.lcolor === '#00ff00');
    const finiteSheets = sheetEntries.length > 1 || sheetEntries.some(e => e._sheetExplicitNote);
    const nParts = entries.filter(e => e.lcolor !== '#00ff00').length;
    nestJob = {
      stateAtStart, entries, sheetLoop,
      sheetBounds: { minX: sxMin, minY: syMin, maxX: sxMax, maxY: syMax },
      spacing: spec.spacing,
      gridMm: spec.gridMm,
      variantAngles: nestRotationAngles(spec.rotation),
      flip: spec.flip,
      multiSheet: !!spec.multiSheet,
      finiteSheets,
      sheetStockCount: sheetEntries.length,
      preset: spec.preset || 'balanced',
      maxVerts: spec.maxVerts || 56,
      cancelled: false, running: true, done: 0, total: 1,
      partsPerEval: nParts,
      evals: spec.popSize * (spec.generations + 1) + 1,
      infinite: !!spec.infinite, stopRequested: false,
      iteration: 1, best: null, seed: null,
      popSize: spec.popSize, generations: spec.generations, mutation: spec.mutation,
      localSearch: spec.localSearch != null ? spec.localSearch : 8,
      ga, gridSize: spec.gridMm * MiniKaryaNest.GEOM_SCALE,
      t0: performance.now(), steps: 0, stepMsTotal: 0, stepMsMax: 0,
      id: ++nestJobSeq
    };
    nestLog('start: ' + nParts + ' parts (' +
      spec.objects.reduce((n, o) => n + o.holeRecs.length, 0) + ' holes), ' +
      (finiteSheets ? (sheetEntries.length + ' sheet stock') : ('sheet ' + Math.round(sxMax - sxMin) + '×' + Math.round(syMax - syMin) + ' mm')) +
      ', Sp=' + spec.spacing +
      ' Rot=' + spec.rotation + (spec.flip ? ' +flip' : '') +
      (finiteSheets ? ' finite-sheets' : (spec.multiSheet ? ' auto-multi-sheet' : '')) +
      ', GA ' + spec.popSize + 'x' + spec.generations + ' M=' + spec.mutation +
      ' LS=' + (spec.localSearch != null ? spec.localSearch : ga.localSearchBudget) +
      (spec.infinite ? ' infinite' : ''));

    // UI: Start/Re-nest off, Stop on
    const startBtn = document.getElementById('nest-start');
    const againBtn = document.getElementById('nest-again');
    const stopBtn = document.getElementById('nest-stop');
    const prog = document.getElementById('nest-progress');
    if (startBtn) startBtn.disabled = true;
    if (againBtn) againBtn.disabled = true;
    if (stopBtn) stopBtn.hidden = false;
    if (prog) prog.hidden = false;
    nestSetStatus('Nesting…');
    // Both normal and Infinite mode now run in Web Workers (with warm NFP cache).
    // Main-thread generator stays as fallback if Workers are unavailable.
    if (!nestCanUseWorkers()) {
      nestRunIteration(nestJob);
    } else {
      nestStartWorkers(nestJob);
    }
  }

  // Synchronous main-thread fallback (used only when Web Workers are blocked).
  function nestRunIteration(job) {
    const ga = job.ga;
    ga._lastPlaceMs = 0;
    ga._lastPlaceCount = 0;
    job.done = 0;
    job.total = 1;
    job.t0 = performance.now();
    job.steps = 0;
    job.stepMsTotal = 0;
    job.stepMsMax = 0;
    const stateAtStart = job.stateAtStart;
    const opts = {
      shouldCancel: () => job.cancelled || _H.state !== stateAtStart,
      seedOrder: job.seed,
      multiSheet: !!job.multiSheet,
      finiteSheets: !!job.finiteSheets,
      nfpCache: ga.nfpCache
    };
    const useMulti = (job.multiSheet || job.finiteSheets) && typeof ga.findBestMultiSheetGen === 'function';
    const gen = useMulti
      ? ga.findBestMultiSheetGen(job.entries, { width: 1, height: 1 }, job.gridSize, opts)
      : ga.findBestPositionGen(job.entries, { width: 1, height: 1 }, job.gridSize, opts);

    const step = () => {
      if (!nestJob || nestJob !== job) return;
      if (_H.state !== stateAtStart) { nestAbort(); return; }
      if (job.cancelled) { nestFinishGen(gen); return; }
      const t0 = performance.now();
      let n;
      try {
        while (performance.now() - t0 < 12) {
          const stepStart = performance.now();
          n = gen.next();
          const stepMs = performance.now() - stepStart;
          job.steps++;
          job.stepMsTotal += stepMs;
          job.stepMsMax = Math.max(job.stepMsMax, stepMs);
          if (n.done) {
            const s = n.value && n.value.stats;
            nestLog('done in ' + Math.round(performance.now() - job.t0) + ' ms' +
              (s ? ' (' + s.collisionChecks + ' collision checks, ' + s.evaluations + ' evals)' : ''));
            if (job.total > 0) {
              job.done = job.total;
              nestPaintProgress();
            }
            nestFinishGen(gen, n.value);
            return;
          }
          job.done = n.value.done;
          job.total = n.value.total;
        }
      } catch (err) {
        console.error('[nest] crash', err);
        toast('Nesting gagal: ' + err.message);
        nestAbort();
        return;
      }
      nestPaintProgress();
      setTimeout(step, 0);
    };
    setTimeout(step, 0);
  }

  function nestFinishGen(gen, value) {
    if (!nestJob) return;
    const job = nestJob;
    let res = value;
    if (!res) {
      let n;
      try {
        do { n = gen.next(); } while (!n.done);
        res = n.value;
      } catch (err) {
        console.warn('[nest] gen drain failed', err);
      }
    }
    const sheets = (res && Array.isArray(res.sheets) && res.sheets.length > 0) ? res.sheets : null;
    const totalPlaced = sheets
      ? sheets.reduce((s, sh) => s + (sh.placedCount || 0), 0)
      : (res && Array.isArray(res.placements) ? res.placements.filter(p => p.lcolor !== '#00ff00').length : 0);
    const hasPlacements = totalPlaced > 0;
    if (!hasPlacements && !job.best) {
      job.running = false;
      nestJob = null;
      nestUIIdle();
      nestSetStatus('Tidak ada yang muat di lembar');
      toast('Nesting: tidak ada part yang muat di lembar');
      return;
    }

    let entry = null;
    if (hasPlacements) {
      const G = MiniKaryaNest.GEOM_SCALE;
      const totalParts = job.entries.filter(e => e.lcolor !== '#00ff00').length;
      const unplacedCount = Math.max(0, totalParts - totalPlaced);
      const bb = job.ga.calculateTotalBounds(res.placements);
      const blockW = bb.width / G;
      const blockH = bb.height / G;
      const sheetCount = sheets ? sheets.length : 1;
      entry = {
        placements: res.placements,
        sheets,
        placedCount: totalPlaced,
        unplacedCount,
        sheetCount,
        utilization: res.utilization || 0,
        fitness: isFinite(res.fitness) ? res.fitness : (blockW * blockH),
        cancelled: !!res.cancelled,
        blockW, blockH,
        area: blockW * blockH,
        seed: res.bestOrder || null
      };
      const better = !job.best ||
        entry.placedCount > job.best.placedCount ||
        (entry.placedCount === job.best.placedCount && entry.sheetCount < job.best.sheetCount) ||
        (entry.placedCount === job.best.placedCount && entry.sheetCount === job.best.sheetCount && entry.fitness < job.best.fitness - 1e-6);
      if (better) job.best = entry;
    }

    if (job.infinite && !job.stopRequested && _H.state === job.stateAtStart) {
      const best = job.best || entry;
      if (best) {
        try {
          nestApplyResult(job, best.placements, best.placedCount, best.unplacedCount, best.cancelled, true, best.sheets);
        } catch (err) {
          console.error('[nest] apply failed', err);
          toast('Nesting gagal diterapkan: ' + err.message);
        }
      }
      job.iteration++;
      job.seed = job.best ? job.best.seed : (entry ? entry.seed : null);
      const bestSh = job.best.sheetCount > 1 ? job.best.sheetCount + ' lembar · ' : '';
      const utilTxt = job.best.utilization > 0 ? ' · util ' + Math.round(job.best.utilization) + '%' : '';
      nestSetStatus('∞ iter ' + job.iteration + ' · ' + bestSh +
        job.best.placedCount + '/' + (job.best.placedCount + job.best.unplacedCount) + utilTxt);
      nestRunIteration(job);
      return;
    }

    const best = job.best || entry;
    job.running = false;
    nestJob = null;
    nestUIIdle();
    if (best) {
      try {
        nestApplyResult(job, best.placements, best.placedCount, best.unplacedCount, best.cancelled, false, best.sheets);
      } catch (err) {
        console.error('[nest] apply failed', err);
        toast('Nesting gagal diterapkan: ' + err.message);
      }
    }
  }

  // Discard, not stop: the geometry changed under the job, so applying the best
  // result would drop clones into a document they no longer match.
  function nestAbort() {
    if (nestJob) {
      nestJob.cancelled = true;
      nestJob.stopRequested = true;
      if (nestJob._stopTimer) { clearTimeout(nestJob._stopTimer); nestJob._stopTimer = null; }
      for (const w of (nestJob.workers || [])) { try { w.terminate(); } catch (e) {} }
      nestJob.workers = [];
    }
    nestJob = null;
    nestUIIdle();
    nestSetStatus('Dibatalkan');
  }

  function nestUIIdle() {
    const startBtn = document.getElementById('nest-start');
    const againBtn = document.getElementById('nest-again');
    const stopBtn = document.getElementById('nest-stop');
    const prog = document.getElementById('nest-progress');
    if (startBtn) startBtn.disabled = false;
    if (againBtn && nestLastSpec) againBtn.disabled = false;
    if (stopBtn) stopBtn.hidden = true;
    if (prog) prog.hidden = true;
  }

  function nestPaintProgress() {
    if (!nestJob) return;
    const fill = document.getElementById('nest-progress-fill');
    if (fill && nestJob.total > 0) {
      fill.style.width = Math.min(100, Math.round(100 * nestJob.done / nestJob.total)) + '%';
    }
    if (nestJob.workers && nestJob.workers.length) {
      if (nestJob.infinite) {
        const b = nestJob.bestWorkerResult;
        const iter = nestJob.workerIter || 1;
        if (b) {
          const nSh = (b.sheets && b.sheets.length) || 1;
          const shTxt = nSh > 1 ? nSh + ' lembar · ' : '';
          const utilTxt = b.utilization > 0 ? ' · util ' + Math.round(b.utilization) + '%' : '';
          nestSetStatus('∞ ' + nestJob.workers.length + 'W iter ' + iter + ' · ' + shTxt +
            (b.totalPlaced || 0) + '/' + ((b.totalPlaced || 0) + (b.unplaced || 0)) + utilTxt);
        } else {
          nestSetStatus('∞ ' + nestJob.workers.length + ' worker · iter ' + iter + '…');
        }
        return;
      }
      nestSetStatus('Nesting… ' + nestJob.workers.length + ' worker');
      return;
    }
    const evalNum = Math.floor(nestJob.done / Math.max(1, nestJob.partsPerEval || 1)) + 1;
    const partNum = ((nestJob.done - 1) % Math.max(1, nestJob.partsPerEval || 1)) + 1;
    const head = nestJob.infinite
      ? '∞ iter ' + nestJob.iteration + (nestJob.best ? ' (best ' + Math.round(nestJob.best.blockW) + '×' + Math.round(nestJob.best.blockH) + ' mm)' : '') + ' · '
      : 'Nesting… ';
    nestSetStatus(head + 'eval ' + evalNum + '/' + nestJob.evals + ' · part ' +
      partNum + '/' + (nestJob.partsPerEval || 1));
  }

  function nestSetStatus(text) {
    const el = document.getElementById('nest-status');
    if (el) el.textContent = text;
  }

  function nestApplyResult(job, placements, placedCount, unplacedCount, wasCancelled, isIntermediate = false, sheets = null) {
    const GEOM = MiniKaryaNest.GEOM_SCALE;
    const baseOutX = job.sheetBounds.maxX + NEST_OUT_GAP;
    const outY = job.sheetBounds.minY;

    // Normalize single-sheet and multi-sheet inputs into a uniform sheet list.
    const sheetList = (Array.isArray(sheets) && sheets.length > 0)
      ? sheets
      : [{
          sheetIndex: 0,
          sheetOriginIndex: 0,
          placements: placements || [],
          blockBounds: job.ga.calculateTotalBounds(placements || []),
          utilization: job._lastUtilization || 0
        }];

    const recsByOrigin = new Map();
    for (const e of job.entries) recsByOrigin.set(e.originIndex, e._rec);

    if (!job._hasPushedHistory) {
      pushHistory();
      job._hasPushedHistory = true;
    }
    // Idempotent re-runs: drop previous nest clones in the SAME undo step.
    const stale = [];
    for (const id in _H.state.entities) {
      const e = _H.state.entities[id];
      if (e && e.type === 'array' && e.kind === 'clone' && e.params && e.params.origin === 'nest') stale.push(id);
    }
    if (stale.length) {
      removeEntities(stale);
      const gone = new Set(stale.map(String));
      ui.selection = (ui.selection || []).filter(s => !(s.kind === 'entity' && gone.has(String(s.id))));
    }

    const newIds = [];
    const fallbackSheetRec = recsByOrigin.get(0);
    const inset = job.spacing / 2;
    const placedOrigins = new Set();
    let firstBlockW = 0, firstBlockH = 0;
    let maxBlockBottom = job.sheetBounds.maxY;
    let cursorOutX = baseOutX;

    for (let si = 0; si < sheetList.length; si++) {
      const sh = sheetList[si];
      const shPlacements = sh.placements || [];
      const bounds = sh.blockBounds || job.ga.calculateTotalBounds(shPlacements);
      const bW = bounds.width / GEOM;
      const bH = bounds.height / GEOM;
      if (si === 0) { firstBlockW = bW; firstBlockH = bH; }

      const sOrig = sh.sheetOriginIndex != null ? sh.sheetOriginIndex : 0;
      const sheetRec = recsByOrigin.get(sOrig) || fallbackSheetRec;
      let sMinX = job.sheetBounds.minX, sMinY = job.sheetBounds.minY;
      let sMaxX = job.sheetBounds.maxX, sMaxY = job.sheetBounds.maxY;
      if (sheetRec && sheetRec.outer && sheetRec.outer.loop && sheetRec.outer.loop.poly && sheetRec.outer.loop.poly.length) {
        sMinX = Infinity; sMinY = Infinity; sMaxX = -Infinity; sMaxY = -Infinity;
        for (const pt of sheetRec.outer.loop.poly) {
          if (pt.x < sMinX) sMinX = pt.x;
          if (pt.y < sMinY) sMinY = pt.y;
          if (pt.x > sMaxX) sMaxX = pt.x;
          if (pt.y > sMaxY) sMaxY = pt.y;
        }
      }
      const curSheetW = Math.max(0, sMaxX - sMinX);
      const curSheetH = Math.max(0, sMaxY - sMinY);
      if (outY + curSheetH > maxBlockBottom) maxBlockBottom = outY + curSheetH;
      if (outY + bH > maxBlockBottom) maxBlockBottom = outY + bH;

      const outX = cursorOutX;
      cursorOutX += (curSheetW > 0 ? curSheetW : Math.max(bW, 50)) + NEST_OUT_GAP;

      // 1. Sheet frame clone for this sheet (each sheet clones its own green master)
      if (sheetRec) {
        const frameM = [1, 0, 0, 1, outX - sMinX, outY - sMinY];
        const frameMasters = sheetRec.outer.entityIds.filter(id => _H.state.entities[id]);
        if (frameMasters.length) {
          const anchor = nestAnchorOf(frameMasters);
          const inst = { m: frameM };
          if (anchor) inst.a = anchor;
          const id = newId();
          _H.state.entities[id] = {
            id, type: 'array', kind: 'clone',
            params: { origin: 'nest', role: 'frame', sheet: si },
            color: colorOf(_H.state.entities[frameMasters[0]]),
            layer: ui.activeLayer,
            masters: frameMasters, instances: [inst]
          };
          delete _H.state.entities[id].shapes;
          newIds.push(id);
        }
      }

      // 2. Placed parts on this sheet
      for (const p of shPlacements) {
        if (p.lcolor === '#00ff00') continue;
        const rec = recsByOrigin.get(p.originIndex);
        if (!rec) continue;
        placedOrigins.add(p.originIndex);
        const masters = rec.outer.entityIds.concat(...(rec.holes || []).map(h => h.entityIds))
          .filter(id => _H.state.entities[id]);
        if (!masters.length) continue;
        const pb = p.getBounds();
        const px = outX + (pb.x - bounds.x) / GEOM + inset;
        const py = outY + (pb.y - bounds.y) / GEOM + inset;
        const variantIdx = p._variantIdx != null ? p._variantIdx : 0;
        const M = nestPlacementMatrixAt(job, rec, variantIdx, px, py);
        const anchor = nestAnchorOf(masters);
        const inst = { m: M };
        if (anchor) inst.a = anchor;
        const id = newId();
        _H.state.entities[id] = {
          id, type: 'array', kind: 'clone',
          params: { origin: 'nest', sheet: si },
          color: colorOf(_H.state.entities[masters[0]]),
          layer: ui.activeLayer,
          masters, instances: [inst]
        };
        delete _H.state.entities[id].shapes;
        newIds.push(id);
      }
    }

    // 3. Unplaced (e.g. oversized or single-sheet overflow) parts stacked below Sheet 1
    if (unplacedCount > 0) {
      let cursorY = maxBlockBottom + NEST_OUT_GAP;
      const stackX = baseOutX;
      for (const e of job.entries) {
        if (e.lcolor === '#00ff00' || placedOrigins.has(e.originIndex)) continue;
        const rec = e._rec;
        const masters = rec.outer.entityIds.concat(...(rec.holes || []).map(h => h.entityIds))
          .filter(id => _H.state.entities[id]);
        if (!masters.length) continue;
        let minX = Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of rec.outer.loop.poly) {
          minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
        const h = maxY - minY;
        const M = [1, 0, 0, 1, stackX - minX, cursorY - minY];
        const anchor = nestAnchorOf(masters);
        const inst = { m: M };
        if (anchor) inst.a = anchor;
        const id = newId();
        _H.state.entities[id] = {
          id, type: 'array', kind: 'clone',
          params: { origin: 'nest' },
          color: colorOf(_H.state.entities[masters[0]]),
          layer: ui.activeLayer,
          masters, instances: [inst]
        };
        delete _H.state.entities[id].shapes;
        newIds.push(id);
        cursorY += h + Math.max(2, job.spacing);
      }
    }

    if (newIds.length) {
      ui.selection = newIds.map(id => ({ kind: 'entity', id }));
    }
    invalidateLoops();
    commit();
    if (!isIntermediate) {
      const sheetCount = sheetList.length;
      const avgUtil = sheetList.reduce((s, sh) => s + (sh.utilization || 0), 0) / Math.max(1, sheetCount);
      const utilStr = avgUtil > 0 ? ' · util ' + Math.round(avgUtil) + '%' : '';
      const shLabel = sheetCount > 1 ? sheetCount + ' lembar · ' : '';
      const msg = 'Nesting selesai: ' + shLabel + placedCount + ' diletakkan' +
        (unplacedCount ? ', ' + unplacedCount + ' tidak muat (di bawah hasil)' : '') +
        (wasCancelled ? ' (dihentikan — best so far)' : '') +
        (sheetCount === 1 ? ' — blok ' + Math.round(firstBlockW) + '×' + Math.round(firstBlockH) + ' mm' : '') +
        utilStr;
      toast(msg);
      nestSetStatus(shLabel + 'Placed ' + placedCount + '/' + (placedCount + unplacedCount) +
        (sheetCount === 1 ? ' · blok ' + Math.round(firstBlockW) + '×' + Math.round(firstBlockH) + ' mm' : '') +
        utilStr +
        (wasCancelled ? ' · stopped' : ''));
    }
  }

  // ---- Worker-based nesting (multi-core + warm-cache infinite mode) ----
  const NEST_WORKERS_MAX = 4;
  function nestCanUseWorkers() {
    return typeof Worker !== 'undefined' && typeof NestIO !== 'undefined';
  }

  // Wrap a worker result placement into the shape nestApplyResult expects.
  function nestWorkerPlacement(p) {
    const o = { originIndex: p.originIndex, lcolor: p.lcolor, _variantIdx: p._variantIdx, bounds: p.bounds };
    o.getBounds = function () { return this.bounds; };
    return o;
  }

  function nestWrapWorkerSheets(res) {
    if (!res || !Array.isArray(res.sheets) || !res.sheets.length) return null;
    return res.sheets.map(sh => ({
      sheetIndex: sh.sheetIndex,
      sheetOriginIndex: sh.sheetOriginIndex != null ? sh.sheetOriginIndex : 0,
      placements: (sh.placements || []).map(nestWorkerPlacement),
      blockBounds: sh.blockBounds,
      placedCount: sh.placedCount,
      utilization: sh.utilization || 0
    }));
  }

  function nestIsBetterWorkerResult(cand, best) {
    if (!cand) return false;
    if (!best) return true;
    const cPlaced = cand.totalPlaced != null
      ? cand.totalPlaced
      : (cand.placements || []).filter(p => p.lcolor !== '#00ff00').length;
    const bPlaced = best.totalPlaced != null
      ? best.totalPlaced
      : (best.placements || []).filter(p => p.lcolor !== '#00ff00').length;
    if (cPlaced !== bPlaced) return cPlaced > bPlaced;
    const cSheets = (cand.sheets && cand.sheets.length) || 1;
    const bSheets = (best.sheets && best.sheets.length) || 1;
    if (cSheets !== bSheets) return cSheets < bSheets;
    if (isFinite(cand.fitness) && isFinite(best.fitness)) {
      return cand.fitness < best.fitness - 1e-6;
    }
    return ((cand.blockW || 0) * (cand.blockH || 0)) < ((best.blockW || 0) * (best.blockH || 0));
  }

  function nestStartWorkers(job) {
    const nw = Math.min(NEST_WORKERS_MAX, Math.max(1, navigator.hardwareConcurrency || 2));
    const entriesData = NestIO.serializeEntries(job.entries);
    const input = {
      entriesData,
      spacing: job.spacing,
      flip: job.flip,
      multiSheet: !!job.multiSheet,
      finiteSheets: !!job.finiteSheets,
      maxVerts: job.maxVerts || 56,
      infinite: !!job.infinite,
      popSize: job.popSize,
      generations: job.generations,
      mutation: job.mutation,
      ls: job.localSearch,
      grid: job.gridSize,
      seed: null
    };
    job.workers = [];
    job.workerResults = [];
    job.bestWorkerResult = null;
    job.workerDone = 0;
    job.workerIter = 1;
    job._prog = {};
    for (let i = 0; i < nw; i++) {
      let w;
      try { w = new Worker(SCRIPT_BASE + 'tools/nest_worker.js'); } catch (err) { break; }
      job.workers.push(w);
      const wid = String(i);
      w.postMessage({ cmd: 'start', jobId: wid, input });
      w.onmessage = (e) => nestWorkerOnMessage(job, wid, e.data);
      w.onerror = (e) => {
        console.error('[nest][worker] error', e);
        try { w.terminate(); } catch (err) { /* ignore */ }
        const at = job.workers.indexOf(w);
        if (at >= 0) job.workers.splice(at, 1);
        if (!job.workers.length && !job.workerDone && !job._syncFallback) {
          job._syncFallback = true;
          nestRunIteration(job);
        }
      };
    }
    if (!job.workers.length) { nestRunIteration(job); return; }
    job.running = true;
    nestSetStatus((job.infinite ? '∞ ' : 'Nesting… ') + job.workers.length + ' worker');
  }

  function nestWorkerOnMessage(job, wid, msg) {
    if (!nestJob || nestJob !== job) return;
    if (_H.state !== job.stateAtStart) { nestAbort(); return; }
    if (msg.type === 'progress') {
      job._prog[wid] = { done: msg.done, total: msg.total };
      if (msg.iter && msg.iter > (job.workerIter || 1)) job.workerIter = msg.iter;
      let d = 0, t = 0;
      for (const k in job._prog) { d += job._prog[k].done; t += job._prog[k].total; }
      job.done = d; job.total = t;
      nestPaintProgress();
    } else if (msg.type === 'best') {
      if (msg.iter && msg.iter > (job.workerIter || 1)) job.workerIter = msg.iter;
      const cand = msg.result;
      if (cand && nestIsBetterWorkerResult(cand, job.bestWorkerResult)) {
        job.bestWorkerResult = cand;
        job.workerResults.push(cand);
        // Live-preview the improved layout on canvas
        const placements = (cand.placements || []).map(nestWorkerPlacement);
        const sheets = nestWrapWorkerSheets(cand);
        job._lastUtilization = cand.utilization || 0;
        job.ga = { calculateTotalBounds: function () { return cand.blockBounds; } };
        const placedCount = cand.totalPlaced != null
          ? cand.totalPlaced
          : placements.filter(p => p.lcolor !== '#00ff00').length;
        try {
          nestApplyResult(job, placements, placedCount, cand.unplaced || 0, false, true, sheets);
        } catch (err) {
          console.error('[nest] live apply failed', err);
        }
        // Island migration: share winning seed with sibling workers
        if (cand.bestOrder) {
          for (let i = 0; i < job.workers.length; i++) {
            if (String(i) === wid) continue;
            try { job.workers[i].postMessage({ cmd: 'seed', jobId: String(i), seed: cand.bestOrder }); } catch (e) {}
          }
        }
        nestPaintProgress();
      }
    } else if (msg.type === 'result') {
      if (msg.result) {
        job.workerResults.push(msg.result);
        if (nestIsBetterWorkerResult(msg.result, job.bestWorkerResult)) {
          job.bestWorkerResult = msg.result;
        }
      }
      job.workerDone++;
      if (job.workerDone >= job.workers.length) nestFinishWorkers(job);
    } else if (msg.type === 'error') {
      console.error('[nest][worker]', msg.error);
      job.workerDone++;
      if (job.workerDone >= job.workers.length) nestFinishWorkers(job);
    }
  }

  function nestBestWorkerResult(results) {
    let best = null;
    for (const r of results) {
      if (nestIsBetterWorkerResult(r, best)) best = r;
    }
    return best;
  }

  function nestFinishWorkers(job) {
    if (job._stopTimer) { clearTimeout(job._stopTimer); job._stopTimer = null; }
    job.running = false;
    for (const w of (job.workers || [])) { try { w.terminate(); } catch (e) {} }
    job.workers = [];
    const best = job.bestWorkerResult || nestBestWorkerResult(job.workerResults);
    const wasStop = job.cancelled;
    nestJob = null;
    nestUIIdle();
    if (!best) {
      nestSetStatus(wasStop ? 'Dihentikan — belum ada hasil worker' : 'Tidak ada hasil worker');
      toast('Nesting: belum ada hasil selesai');
      return;
    }
    const placements = (best.placements || []).map(nestWorkerPlacement);
    const sheets = nestWrapWorkerSheets(best);
    job._lastUtilization = best.utilization || 0;
    job.ga = { calculateTotalBounds: function () { return best.blockBounds; } };
    const placedCount = best.totalPlaced != null
      ? best.totalPlaced
      : placements.filter(p => p.lcolor !== '#00ff00').length;
    nestApplyResult(job, placements, placedCount, best.unplaced || 0, wasStop || !!best.cancelled, false, sheets);
  }

  // Rebuild the placement matrix for one variant. Engine space == world mm
  // (Y-up, no flips anywhere — see nestBuildEntries / nestApplyResult), so
  // the chain is a pure rotation (align -> [flip] -> rotate/align, no
  // mirror). The rotation is solved from one vertex pair of the 1:1
  // correspondence (no offset ran on this chain); the translation puts the
  // TRANSFORMED shape's bbox min corner exactly on the target. The engine's
  // own transformMatrix is NOT trustworthy (translate() mutates cached state).
  function nestPlacementMatrixAt(job, rec, variantIdx, px, py) {
    const GEOM = MiniKaryaNest.GEOM_SCALE;
    // job.flip, not the live checkbox: toggling Flip during a run (or on a
    // Re-nest that kept the old setting) must not reinterpret the variant
    // indices the engine actually placed.
    const flip = job.flip != null ? job.flip : document.getElementById('nest-flip').checked;
    const nPerAngle = flip ? 2 : 1;
    const vIdx = variantIdx != null && variantIdx >= 0 ? variantIdx : 0;
    const angle = job.variantAngles[vIdx % job.variantAngles.length] || 0;
    const useFlip = flip && (vIdx % nPerAngle === 1);

    const srcPts = rec.outer.loop.poly.map(p => new MiniKaryaNest.Point(p.x * GEOM, p.y * GEOM));
    // fresh Point objects: Path ops mutate points; srcPts stays world mm
    const chain = new MiniKaryaNest.Path([srcPts.map(p => p.clone())], 0, null, null);
    chain.align();
    if (useFlip) chain.flip();
    if (angle) chain.rotate(angle);
    else chain.align();
    // chain.paths[0][k] corresponds 1:1 to srcPts[k]
    const fin = chain.paths[0];
    const toMm = (p) => ({ x: p.x / GEOM, y: p.y / GEOM });
    const a1 = toMm(srcPts[0]), a2 = toMm(srcPts[1]);
    const b1 = toMm(fin[0]), b2 = toMm(fin[1]);
    const dvx = a2.x - a1.x, dvy = a2.y - a1.y;
    const dwx = b2.x - b1.x, dwy = b2.y - b1.y;
    const det = dvx * dvx + dvy * dvy;
    if (det < 1e-12) return [1, 0, 0, 1, 0, 0]; // degenerate
    const c0 = (dvx * dwx + dvy * dwy) / det;
    const s0 = (dvx * dwy - dvy * dwx) / det;
    // Translate so the TRANSFORMED shape's world bbox min corner lands on the
    // target: M(p) = R0(p) + t with R0 = [c0,-s0; s0,c0].
    let rMinX = Infinity, rMinY = Infinity;
    for (const p of srcPts) {
      const a = toMm(p);
      const qx = c0 * a.x - s0 * a.y;
      const qy = s0 * a.x + c0 * a.y;
      rMinX = Math.min(rMinX, qx);
      rMinY = Math.min(rMinY, qy);
    }
    const e = px - rMinX;
    const f = py - rMinY;
    return [c0, s0, -s0, c0, e, f];
  }

  function nestAnchorOf(masterIds) {
    for (const id of masterIds) {
      const m = _H.state.entities[id];
      if (!m) continue;
      const ids = entityPointIds(m);
      if (ids.length) {
        const p = P(ids[0]);
        if (p) return [p.x, p.y];
      }
    }
    return null;
  }

  // Badge + disabled state; cheap because it only reads cached values.
  function updateNestPanel() {
    const badge = document.getElementById('nest-count');
    if (!badge) return;
    const startBtn = document.getElementById('nest-start');
    if (nestJob && nestJob.running) return; // buttons are managed by the job
    const sel = nestCollectLoops();
    const parts = sel.partLoops.length;
    badge.textContent = String(parts);
    if (startBtn) {
      startBtn.disabled = !(parts > 0 && sel.sheetLoops.length >= 1);
    }
    const againBtn = document.getElementById('nest-again');
    if (againBtn) againBtn.disabled = !nestLastSpec;
  }
  function nestStop() {
    if (!nestJob) return;
    nestJob.cancelled = true;
    nestJob.stopRequested = true;
    if (nestJob.workers && nestJob.workers.length) {
      if (nestJob.bestWorkerResult || (nestJob.workerResults && nestJob.workerResults.length)) {
        nestFinishWorkers(nestJob);
        return;
      }
      const j = nestJob;
      for (let i = 0; i < j.workers.length; i++) {
        try { j.workers[i].postMessage({ cmd: 'stop', jobId: String(i) }); } catch (e) {}
      }
      nestSetStatus('Stop — mengambil hasil terbaik…');
      j._stopTimer = setTimeout(() => {
        if (nestJob === j) nestFinishWorkers(j);
      }, 450);
      return;
    }
    nestSetStatus(nestJob.infinite ? 'Stop — memakai hasil terbaik…' : 'Stop — memakai best so far…');
  }

  return {
    getJob: () => nestJob,
    nestApplyPreset,
    nestPrefsLoad,
    nestPrefsSave,
    nestCollectLoops,
    nestGroupParts,
    nestStart,
    nestAgain,
    nestStop,
    nestSetStatus,
    nestFinishWorkers,
    updateNestPanel
  };
};

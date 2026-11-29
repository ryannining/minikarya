// MiniSketch lazy feature module: cnc-cost
window.MiniSketchModules = window.MiniSketchModules || Object.create(null);
window.MiniSketchModules["cnc-cost"] = function init_cnc_cost(_H) {
  'use strict';
  const {
    cnc, settings, clampSetting, settingSpec, saveSettings, CNC_KEY, selectedEntitiesForExport, cost, costNum, toast, COST_KEY, costPresetsText, fmt, costLoadPresets, clamp, P, circleData, arcCubicNodes, TAU, flattenSpline, arcData, ensureSplineHandles, entityPointIds, artContoursWorld, colorOf, textOutlineWorld, artCurveSource, ownedGuideIds, svgEntityAllowed, cncColorStroke, arrayInstanceOffsets, arrayXformPoint, textGeom, cncFillCode, COLORS, ui, cncLoadSettings, CNC_CHUNK
  } = _H;

  function updateCncTolField() {
    const el = document.getElementById('cnc-tol');
    if (el && cnc) el.value = String(cnc.tol);
  }

  function cncSaveSettings() {
    // the number belongs to the settings record; this record never stores it.
    // Two-way contract: cnc.tol is derived FROM settings.cncFlatten on load
    // (cncLoadSettings) and written back INTO it here, so both windows always
    // show one number.
    if (settings && cnc) {
      settings.cncFlatten = clampSetting(settingSpec('cncFlatten') || { def: 0.05, min: 0.005, max: 1 }, cnc.tol);
      saveSettings();
    }
    try {
      localStorage.setItem(CNC_KEY, JSON.stringify({
        host: cnc.host, port: cnc.port, scope: cnc.scope, chain: cnc.chain, route: cnc.route
      }));
      if (window.MiniSketchCloud && window.MiniSketchCloud.scheduleSync) window.MiniSketchCloud.scheduleSync('prefs');
    } catch (err) { /* ignore */ }
  }

  // ---- Cost estimate ------------------------------------------------------
  //
  // The quote is computed from the SAME baked data that would be sent to
  // KaryaCNC (cncCollectItems + cncChains): a grouped circle is measured as its
  // flattened polyline, a clone array contributes every instance, text is
  // traced. That way the price and the machine can never disagree, and nothing
  // extra is transmitted — this is a read-only pass over the payload.
  //
  //   cut time (min) = cutLength(mm) / speed(mm/s) * repeats / 60
  //   material       = price per cm² * bbox area (cm²)
  //   labour         = cut time * rate per minute
  //   total          = material + labour
  //
  // cost.txt holds the presets: one per line,

  const COST_GREEN = '#00ff00';
  const COST_RED = '#ff0000';
  const COST_BLUE = '#0000ff';
  const COST_ENGRAVE_SPEED = 250;      // mm/s, the raster head speed

  function costItemColor(it) {
    return String((it && it.color) || '#000000').toLowerCase();
  }

  function costMeasure() {
    // The quote is a whole-job figure, so it falls back to visible layers when
    // nothing is selected — pricing an empty selection would just say "zero".
    const scope = (cnc.scope === 'selected' && !selectedEntitiesForExport().length)
      ? 'visible'
      : cnc.scope;
    const items = cncChains(cncCollectItems(scope, { dedupe: true }));
    const p = cost.presets[cost.presetIdx] || null;
    const cutSpeed = p && p.speed > 0 ? p.speed : 10;
    let cut = 0;          // mm at the cut speed
    let fast = 0;         // mm at 2x cut speed (red mark / score)
    let travel = 0;
    let engravePaths = 0; // blue path length, informational
    let last = null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    // Engrave is billed per blue SHAPE: each chain rasters its own bounding
    // box, and the areas are SUMMED. One merged box of all blue geometry
    // over-billed badly — two small logos far apart priced the whole empty
    // span between them. Overlapping boxes do double-count; that errs on the
    // safe (quoted) side.
    const engraveBoxes = [];
    let hasEngrave = false;
    for (const it of items) {
      const pts = it.pts || [];
      if (pts.length < 2) continue;
      const col = costItemColor(it);
      // green is construction/material guide: it is never machined, so it is also not
      // part of the billable bounding box
      if (col === COST_GREEN) continue;
      let len = 0;
      for (let i = 0; i < pts.length; i++) {
        const q = pts[i];
        if (q[0] < minX) minX = q[0];
        if (q[0] > maxX) maxX = q[0];
        if (q[1] < minY) minY = q[1];
        if (q[1] > maxY) maxY = q[1];
        if (i > 0) len += Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]);
      }
      if (col === COST_BLUE) {
        hasEngrave = true;
        engravePaths += len;
        let bMinX = Infinity, bMinY = Infinity, bMaxX = -Infinity, bMaxY = -Infinity;
        for (const q of pts) {
          if (q[0] < bMinX) bMinX = q[0];
          if (q[0] > bMaxX) bMaxX = q[0];
          if (q[1] < bMinY) bMinY = q[1];
          if (q[1] > bMaxY) bMaxY = q[1];
        }
        engraveBoxes.push([bMinX, bMinY, bMaxX, bMaxY]);
      } else if (col === COST_RED) {
        fast += len;
      } else {
        cut += len;
      }
      if (last) travel += Math.hypot(pts[0][0] - last[0], pts[0][1] - last[1]);
      last = pts[pts.length - 1];
    }
    cost.cutMm = cut;
    cost.fastMm = fast;
    cost.travelMm = travel;
    cost.engraveMm = engravePaths;
    cost.hasEngrave = hasEngrave;
    cost.cutSpeed = cutSpeed;
    cost.areaCm2 = (isFinite(minX) && maxX > minX && maxY > minY)
      ? ((maxX - minX) / 10) * ((maxY - minY) / 10)
      : 0;
    // An area in cm² means nothing to most people; the actual width x height
    // does. Stored in mm so both the panel and any future export agree.
    cost.boxW = isFinite(minX) ? Math.max(0, maxX - minX) : 0;
    cost.boxH = isFinite(minY) ? Math.max(0, maxY - minY) : 0;
    // Each blue shape prices its own raster box; the boxes are summed, never
    // merged, so empty space between shapes is never billed.
    cost.engrave = hasEngrave ? costEngraveBoxes(engraveBoxes) : null;
  }

  // Raster estimate, per blue box: the head sweeps the box one line per
  // 1/DPI inch.
  //   lines  = height_mm / (25.4 / dpi)
  //   length = lines * width_mm
  //   time   = length / 250 mm/s
  // The quote is the SUM over every blue box — empty space between separate
  // engrave shapes is never billed, overlapping boxes double-count (safe side).
  function costEngraveBox(minX, minY, maxX, maxY) {
    const wMm = Math.max(0, maxX - minX);
    const hMm = Math.max(0, maxY - minY);
    const dpi = isFinite(+cost.dpi) && +cost.dpi > 0 ? +cost.dpi : 200;
    const lineMm = 25.4 / dpi;
    const lines = lineMm > 0 ? hMm / lineMm : 0;
    const lengthMm = lines * wMm;
    const minutes = lengthMm / COST_ENGRAVE_SPEED / 60;
    return { wMm, hMm, dpi, lineMm, lines, lengthMm, minutes };
  }

  function costEngraveBoxes(boxes) {
    const dpi = isFinite(+cost.dpi) && +cost.dpi > 0 ? +cost.dpi : 200;
    const per = boxes.map(b => costEngraveBox(b[0], b[1], b[2], b[3]));
    const sum = (pick) => per.reduce((a, g) => a + g[pick], 0);
    return {
      boxes: per,
      dpi,
      lineMm: 25.4 / dpi,
      lines: sum('lines'),
      lengthMm: sum('lengthMm'),
      minutes: sum('minutes'),
      areaMm2: per.reduce((a, g) => a + g.wMm * g.hMm, 0)
    };
  }

  function costMoney(v) {
    const n = Math.round(v);
    return 'Rp ' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  function costTotals() {
    const p = cost.presets[cost.presetIdx] || null;
    if (!p) return null;
    const speed = p.speed > 0 ? p.speed : 10;
    // Cut and gores are separate path sets on the same job: black at the preset
    // speed, red gores at twice that (a scratch pass is quick). Engrave is not
    // a path at all — it is a raster sweep priced from the summed blue boxes.
    const cutMin = (cost.cutMm / speed) * p.repeats / 60;
    const drillMin = (cost.fastMm / (speed * 2)) * p.repeats / 60;
    const engraveMin = cost.engrave ? cost.engrave.minutes * p.repeats : 0;
    const minutes = cutMin + drillMin + engraveMin;
    const material = cost.areaCm2 * p.matPerCm2;
    // Engrave is priced on its own so the panel can show what the raster sweep
    // actually costs, instead of hiding it inside one labour figure.
    const engraveCost = engraveMin * p.ratePerMin;
    const cutCost = (cutMin + drillMin) * p.ratePerMin;
    const labour = minutes * p.ratePerMin;
    return {
      preset: p, cutMin, drillMin, engraveMin, minutes, material, labour,
      engraveCost, cutCost, total: material + labour
    };
  }

  function costFillPresets() {
    const sel = document.getElementById('cost-preset');
    if (!sel) return;
    sel.innerHTML = '';
    cost.presets.forEach((p, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = p.name;
      sel.appendChild(o);
    });
    sel.value = String(cost.presetIdx);
  }

  // ---- adjustable preset inputs: pick a preset to fill them, edit freely,
  // ---- then "Save ke preset" writes the edits back into the list and storage

  function costRenderInputs() {
    const p = cost.presets[cost.presetIdx] || { name: '', speed: 10, repeats: 1, matPerCm2: 0, ratePerMin: 0 };
    cost.inputIdx = cost.presetIdx;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    set('cost-name', p.name);
    set('cost-mat', String(p.matPerCm2));
    set('cost-rate', String(p.ratePerMin));
    set('cost-speed', String(p.speed));
    set('cost-repeats', String(p.repeats));
  }

  // Copy whatever the inputs hold onto the selected preset (in memory only —
  // saving to storage is an explicit Save click, so a stray keystroke never
  // rewrites the saved list). Returns false when there is no preset to edit.
  function costApplyInputs() {
    const p = cost.presets[cost.presetIdx];
    if (!p) return false;
    const num = (id, dflt) => costNum((document.getElementById(id) || {}).value, dflt);
    p.name = String((document.getElementById('cost-name') || {}).value || '').trim() || p.name;
    p.matPerCm2 = Math.max(0, num('cost-mat', p.matPerCm2));
    p.ratePerMin = Math.max(0, num('cost-rate', p.ratePerMin));
    p.speed = Math.max(0.1, num('cost-speed', p.speed));
    p.repeats = Math.max(1, Math.round(num('cost-repeats', p.repeats)));
    return true;
  }


  function costSaveInputs() {
    if (!costApplyInputs()) { toast('No preset selected'); return; }
    try {
      localStorage.setItem(COST_KEY, costPresetsText());
      if (window.MiniSketchCloud && window.MiniSketchCloud.scheduleSync) window.MiniSketchCloud.scheduleSync('prefs');
    } catch (err) { /* no storage */ }
    costFillPresets();   // the edited name may have changed the option label
    costMeasure();
    costRender();
    toast('Preset tersimpan: ' + cost.presets[cost.presetIdx].name);
  }

  function costRender() {
    const box = document.getElementById('cost-result');
    const rows = document.getElementById('cost-params');
    const t = costTotals();
    if (!t) {
      if (box) box.textContent = 'No preset selected';
      if (rows) rows.innerHTML = '';
      return;
    }
    const p = t.preset;
    if (rows) {
      rows.innerHTML = '';
      const add = (label, value) => {
        const d = document.createElement('div');
        d.className = 'cost-line';
        d.innerHTML = '<span></span><b></b>';
        d.firstChild.textContent = label;
        d.lastChild.textContent = value;
        rows.appendChild(d);
      };
      add('Panjang potong', fmt(cost.cutMm) + ' mm @ ' + fmt(p.speed) + ' mm/s');
      if (cost.fastMm > 0) {
        add('Gores (merah)', fmt(cost.fastMm) + ' mm @ ' + fmt(p.speed * 2) + ' mm/s');
      }
      add('Bounding box', fmt(cost.boxW) + ' × ' + fmt(cost.boxH) + ' mm');
      add('Luas bahan', fmt(cost.boxW / 10) + ' × ' + fmt(cost.boxH / 10) +
        ' cm = ' + fmt(cost.areaCm2) + ' cm²');
      if (cost.engrave) {
        const g = cost.engrave;
        add('Engrave area', g.boxes.length + ' area = ' + fmt(g.areaMm2 / 100) + ' cm²');
        add('Engrave garis', fmt(g.lines) + ' baris @ ' + g.dpi + ' dpi');
      }
      add('Pengulangan', String(p.repeats) + '×');
      add('Waktu potong', fmt(t.cutMin) + ' menit');
      if (t.drillMin > 0) add('Waktu gores', fmt(t.drillMin) + ' menit');
      if (t.engraveMin > 0) add('Waktu engrave', fmt(t.engraveMin) + ' menit');
      if (t.minutes !== t.cutMin) add('Total waktu', fmt(t.minutes) + ' menit');
    }
    if (box) {
      box.innerHTML = '';
      const line = (label, value) => {
        const d = document.createElement('div');
        d.className = 'cost-line';
        d.innerHTML = '<span></span><b></b>';
        d.firstChild.textContent = label;
        d.lastChild.textContent = value;
        box.appendChild(d);
      };
      line('Bahan', costMoney(t.material));
      line('Jasa cutting', costMoney(t.cutCost));
      if (cost.engrave) line('Engrave cost', costMoney(t.engraveCost));
      const total = document.createElement('div');
      total.className = 'cost-total';
      total.innerHTML = '<span>Total</span><span></span>';
      total.lastChild.textContent = costMoney(t.total);
      box.appendChild(total);
      if (!cost.cutMm && !cost.fastMm && !cost.engrave) {
        const w = document.createElement('div');
        w.className = 'cost-warn';
        w.textContent = 'Tidak ada geometri terpilih — pilih objek atau ubah scope.';
        box.appendChild(w);
      }
    }
  }

  async function costOpen() {
    const modal = await _H.ensureModal('cost-modal');
    costLoadPresets();
    costFillPresets();
    // only refill the inputs when the preset actually changed since the last
    // fill: an unsaved edit must survive close/open of the panel (one job is
    // often priced several times in a row). The reload above rebuilt the
    // preset objects from storage, so surviving edits must be re-applied to
    // them — otherwise the inputs would show one price and the totals another.
    if (cost.inputIdx !== cost.presetIdx) costRenderInputs();
    else costApplyInputs();
    costMeasure();
    costRender();
    if (modal) modal.classList.remove('hidden');
  }

  function costBind() {
    const close = document.getElementById('cost-close');
    if (close) close.addEventListener('click', () => {
      const m = document.getElementById('cost-modal');
      if (m) m.classList.add('hidden');
    });
    const sel = document.getElementById('cost-preset');
    if (sel) sel.addEventListener('change', () => {
      cost.presetIdx = Math.max(0, Math.round(costNum(sel.value, 0)));
      costRenderInputs();  // the inputs follow the chosen preset
      costMeasure();       // the preset carries the speed the lengths are billed at
      costRender();
    });
    // editable preset values: every keystroke reprices the quote in memory
    for (const id of ['cost-name', 'cost-mat', 'cost-rate', 'cost-speed', 'cost-repeats']) {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', () => {
        if (!costApplyInputs()) return;
        costMeasure();
        costRender();
      });
    }
    const save = document.getElementById('cost-save');
    if (save) save.addEventListener('click', costSaveInputs);
    const dpi = document.getElementById('cost-dpi');
    if (dpi) {
      dpi.value = String(cost.dpi);
      dpi.addEventListener('input', () => {
        const v = Math.round(costNum(dpi.value, 0));
        cost.dpi = v > 0 ? clamp(v, 1, 5000) : 200;
        costMeasure();
        costRender();
      });
      dpi.addEventListener('change', () => {
        dpi.value = String(cost.dpi);
      });
    }
    const modal = document.getElementById('cost-modal');
    if (modal) modal.addEventListener('click', (ev) => {
      if (ev.target === modal) modal.classList.add('hidden');
    });
  }


  // A quarter circle deviates from its arc by ~0.027% of the radius, which is
  // far below any sane flatten tolerance — so a normal circle keeps the SAME
  // four spans a Ctrl+K curve of it has, and the two flatten to the same number
  // of points. Only a large radius (where that percentage exceeds the tolerance)
  // narrows the span, because then the cubic itself would be the limiting error.
  function cncArcSpan(tol, r) {
    const t = isFinite(+tol) && +tol > 0 ? +tol : 0.05;
    const rr = Math.max(1e-6, Math.abs(r));
    const quarterErr = 0.00027 * rr;      // max deviation of a 90° cubic from its arc
    if (quarterErr <= t * 0.5) return Math.PI / 2;
    // scale the span down until the cubic error fits: error grows ~ span^6
    const ratio = (t * 0.5) / quarterErr;
    const span = Math.PI / 2 * Math.pow(Math.max(1e-9, ratio), 1 / 6);
    return Math.max(1e-3, Math.min(Math.PI / 2, span));
  }

  // Flatten one entity into a polyline in sketch (mm, Y-up) coordinates.
  //
  // Every curved kind goes through the same flattener (arcCubicNodes ->
  // flattenSpline at cnc.tol). Circles and arcs used to be sampled by their own
  // angle step with a 24-point floor, so a Ø6 circle came out at 24 points while
  // the same circle converted with Ctrl+K came out at whatever SPLINE_SEG gave
  // and a Ctrl+G group of it came out at the stored contour density. Same shape,
  // three resolutions on the machine.
  function cncPolyline(e) {
    if (e.type === 'line') {
      const a = P(e.a), b = P(e.b);
      return a && b ? { pts: [[a.x, a.y], [b.x, b.y]], closed: false } : null;
    }
    if (e.type === 'circle') {
      const cd = circleData(e);
      if (!cd || !(cd.r > 1e-6)) return null;
      const curve = arcCubicNodes(cd.c, cd.r, 0, TAU, true, { maxSweep: cncArcSpan(cnc.tol, cd.r) });
      const pts = flattenSpline(
        curve.nodes.map(n => ({ x: n.x, y: n.y })),
        { o: curve.nodes.map(n => n.o), i: curve.nodes.map(n => n.i) },
        true, cnc.tol);
      if (pts.length < 4) return null;
      return { pts: pts.map(p => [p.x, p.y]), closed: true };
    }
    if (e.type === 'arc') {
      const ad = arcData(e);
      if (!ad || ad.sweep < 1e-9) return null;
      const curve = arcCubicNodes(ad.c, ad.r, ad.a0, ad.sweep, false, { maxSweep: cncArcSpan(cnc.tol, ad.r) });
      const pts = flattenSpline(
        curve.nodes.map(n => ({ x: n.x, y: n.y })),
        { o: curve.nodes.map(n => n.o), i: curve.nodes.map(n => n.i) },
        false, cnc.tol);
      if (pts.length < 2) return null;
      return { pts: pts.map(p => [p.x, p.y]), closed: false };
    }
    if (e.type === 'spline') {
      // the machine tolerance, not SPLINE_SEG: a Ctrl+K curve of a Ø6 circle
      // must arrive as dense as the circle itself, and a coarse display setting
      // must not make it coarser than everything else on the sheet
      ensureSplineHandles(e);
      const cps = entityPointIds(e).map(id => P(id)).filter(Boolean);
      if (cps.length < 2) return null;
      const pts = flattenSpline(cps, e.hs, !!e.closed, cnc.tol);
      if (pts.length < 2) return null;
      return { pts: pts.map(p => [p.x, p.y]), closed: !!e.closed && pts.length > 2 };
    }
    return null;
  }

  function cncCleanPts(pts) {
    const out = [];
    for (const p of pts) {
      if (!isFinite(p[0]) || !isFinite(p[1])) continue;
      const last = out[out.length - 1];
      if (last && Math.abs(last[0] - p[0]) < 1e-6 && Math.abs(last[1] - p[1]) < 1e-6) continue;
      out.push([p[0], p[1]]);
    }
    return out;
  }

  // Join touching open polylines of the same layer into longer chains; a chain
  // that comes back to its own start becomes a closed contour. Closed entities
  // (circles, closed curves) are passed through untouched.
  function cncChains(list) {
    const out = [];
    const open = [];
    for (const item of list) {
      if (item.closed) out.push(item);
      else open.push(item);
    }
    if (!cnc.chain) return out.concat(open);
    const N = open.length;
    if (!N) return out;
    const used = new Array(N).fill(false);
    const key = (p) => Math.round(p[0] * 1000) + ',' + Math.round(p[1] * 1000);
    const ends = new Map();
    open.forEach((it, i) => {
      const a = key(it.pts[0]);
      const b = key(it.pts[it.pts.length - 1]);
      if (!ends.has(a)) ends.set(a, []);
      if (!ends.has(b)) ends.set(b, []);
      ends.get(a).push({ i, end: 0 });
      ends.get(b).push({ i, end: 1 });
    });
    const findNext = (ptKey, group) => {
      const cands = ends.get(ptKey) || [];
      for (const c of cands) {
        if (used[c.i]) continue;
        if (open[c.i].group !== group) continue;
        return c;
      }
      return null;
    };
    const oriented = (it, end) => (end === 0 ? it.pts.slice() : it.pts.slice().reverse());
    for (let s = 0; s < N; s++) {
      if (used[s]) continue;
      used[s] = true;
      const seed = open[s];
      const group = seed.group;
      let wmax = seed.sortWeight || 0;
      let dmax = seed.depth || 0;
      let pts = seed.pts.slice();
      // grow at the tail
      for (let guard = 0; guard < N + 2; guard++) {
        const tail = pts[pts.length - 1];
        if (key(pts[0]) === key(tail) && pts.length > 2) break;
        const hit = findNext(key(tail), group);
        if (!hit) break;
        used[hit.i] = true;
        wmax = Math.max(wmax, open[hit.i].sortWeight || 0);
        dmax = Math.max(dmax, open[hit.i].depth || 0);
        const add = oriented(open[hit.i], hit.end);
        for (let k = 1; k < add.length; k++) pts.push(add[k]);
      }
      // grow at the head
      for (let guard = 0; guard < N + 2; guard++) {
        const head = pts[0];
        if (key(head) === key(pts[pts.length - 1]) && pts.length > 2) break;
        const hit = findNext(key(head), group);
        if (!hit) break;
        used[hit.i] = true;
        wmax = Math.max(wmax, open[hit.i].sortWeight || 0);
        dmax = Math.max(dmax, open[hit.i].depth || 0);
        // add ends at the matching point; the rest prepends far-end first.
        // (The old .reverse() here flipped the segment and made the chain jump
        // across the shape — raw sends disagreed with the baked contours.)
        const add = oriented(open[hit.i], hit.end === 0 ? 1 : 0);
        const prep = add.slice(0, add.length - 1);
        pts = prep.concat(pts);
      }
      const closed = pts.length > 2 && key(pts[0]) === key(pts[pts.length - 1]);
      out.push({ color: seed.color, fill: seed.fill, pts, closed, sortWeight: wmax, depth: dmax });
    }
    return out;
  }

  // CNC geometry of one entity, whatever kind it is, at the tessellation the
  // machine will actually cut. Used for array masters: a clone has to reach the
  // machine with exactly the geometry its master gets.
  //
  // Reusing the on-screen snapshot here was the bug — that snapshot follows the
  // RENDER chord (a fixed 1.5 mm), while a circle entity follows the CNC flatten
  // tolerance. On a Ø100 circle that is 210 points for the clone against 50 for
  // the original, so the arrayed copies came out visibly smoother.
  function cncShapesOf(e) {
    const out = [];
    const ownFill = (e.fill === 'gray' || e.fill === 'yellow') ? e.fill : 'none';
    if (e.type === 'art') {
      for (const loop of artContoursWorld(e)) {
        if (!loop || !loop.pts || loop.pts.length < 2) continue;
        out.push({
          pts: loop.pts.map(p => [p.x, p.y]),
          closed: loop.closed !== false,
          color: loop.color || colorOf(e),
          fill: (loop.fill === 'gray' || loop.fill === 'yellow') ? loop.fill : ownFill
        });
      }
      return out;
    }
    if (e.type === 'text') {
      const out2 = textOutlineWorld(e);
      const tFill = out2.closed ? ownFill : 'none';
      for (const loop of out2.loops) {
        if (!loop || loop.length < (out2.closed ? 3 : 2)) continue;
        out.push({ pts: loop.map(p => [p.x, p.y]), closed: out2.closed, color: colorOf(e), fill: tFill });
      }
      return out;
    }
    const poly = cncPolyline(e);
    if (poly) out.push({ pts: poly.pts, closed: !!poly.closed, color: colorOf(e), fill: ownFill });
    return out;
  }

  // ---- One flattening rule for the machine -------------------------------
  // A shape's stored representation says nothing about how finely it should be
  // cut: a circle entity, the Ctrl+K curve made from it and the Ctrl+G group
  // made from that are the same Ø6 circle, so they must reach KaryaCNC with the
  // same point count. Everything below flattens at cnc.tol — the single
  // "Flatten tolerance" setting — and nothing else.
  //
  // The group case matters: Ctrl+G keeps the real curve data in `curveSrc`
  // (that is what ungroup rebuilds from), so the machine is fed that, not the
  // already-simplified contours it stores for drawing.
  function cncFlattenCurveSub(sub, tol, fallbackColor, fallbackFill) {
    const nodes = sub.nodes || [];
    if (nodes.length < 2) return null;
    const cps = nodes.map(n => ({ x: n.x, y: n.y }));
    const hs = {
      o: nodes.map(n => (n.o ? { x: n.o.x, y: n.o.y } : null)),
      i: nodes.map(n => (n.i ? { x: n.i.x, y: n.i.y } : null))
    };
    const pts = flattenSpline(cps, hs, !!sub.closed, tol).map(p => [p.x, p.y]);
    if (pts.length < (sub.closed ? 3 : 2)) return null;
    return {
      pts,
      closed: !!sub.closed,
      color: sub.color || fallbackColor,
      fill: sub.fill || fallbackFill
    };
  }

  // Shapes of a framed object (group / pasted picture) at the machine
  // tolerance, or null when it carries no curve data and only has contours.
  function cncFramedCurveShapes(e, tol, fallbackColor, fallbackFill) {
    const src = artCurveSource(e);
    if (!src || !src.length) return null;
    const out = [];
    for (const sub of src) {
      const shape = cncFlattenCurveSub(sub, tol, fallbackColor, fallbackFill);
      if (shape) out.push(shape);
    }
    return out.length ? out : null;
  }

  function cncCollectItems(scopeOverride, mode) {
    const scope = scopeOverride || cnc.scope;
    const dedupe = !!(mode && mode.dedupe);
    const segSeen = dedupe ? new Set() : null;
    const selIds = new Set(selectedEntitiesForExport().map(e => +e.id));
    const opts = {
      onlySelected: scope === 'selected',
      onlyVisible: scope === 'visible',
      onlyActive: scope === 'active',
      selectedIds: selIds
    };
    // Green construction geometry is the guide frame of a text / picture /
    // group / clone-array (travel-only in KaryaCNC): it is not machined, so it
    // must not be in the payload. One ownership rule for every outbound path
    // (CNC, nesting, SVG export): ownedGuideIds() knows BOTH shapes of
    // ownership — the `guide` array on framed objects and the single
    // `guideId` on 'guide'-kind arrays. The colour alone must NOT decide
    // this: '#00ff00' is also the Guide / Material swatch, and a green line the user drew
    // themselves is a real machining path.
    const guides = ownedGuideIds();
    const list = [];
    cnc.skippedText = 0;
    cnc.skippedConstruction = 0;
    cnc.images = [];
    for (const id in _H.state.entities) {
      const e = _H.state.entities[id];
      if (!svgEntityAllowed(e, opts)) continue;
      if (guides.has(+id)) {
        cnc.skippedConstruction++;
        continue;
      }
      // Pasted artwork / a group is stored inside its frame; contours come out
      // in mm. With curve data available it is flattened from that instead, so
      // a grouped circle is as smooth as the circle it came from.
      if (e.type === 'art') {
        const color = cncColorStroke(colorOf(e));
        const fill = (e.fill === 'gray' || e.fill === 'yellow') ? e.fill : 'none';
        let any = false;
        const curved = cncFramedCurveShapes(e, cnc.tol, color, fill);
        if (curved) {
          for (const shape of curved) {
            const pts = cncCleanPts(shape.pts);
            if (pts.length < (shape.closed ? 3 : 2)) continue;
            if (shape.closed && (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1])) {
              pts.push([pts[0][0], pts[0][1]]);
            }
            const col = cncColorStroke(shape.color);
            const fl = (shape.fill === 'gray' || shape.fill === 'yellow') ? shape.fill : fill;
            list.push({ color: col, fill: fl, group: col + '|' + fl, pts, closed: shape.closed, sortWeight: e.sortWeight || 0, depth: e.depth || 0 });
            any = true;
          }
        }
        if (!any) {
          for (const loop of artContoursWorld(e)) {
            const pts = cncCleanPts(loop.pts.map(p => [p.x, p.y]));
            if (pts.length < (loop.closed ? 3 : 2)) continue;
            if (loop.closed) pts.push([pts[0][0], pts[0][1]]);
            const col = cncColorStroke(loop.color || color);
            const fl = (loop.fill === 'gray' || loop.fill === 'yellow') ? loop.fill : fill;
            list.push({ color: col, fill: fl, group: col + '|' + fl, pts, closed: loop.closed, sortWeight: e.sortWeight || 0, depth: e.depth || 0 });
            any = true;
          }
        }
        if (!any) cnc.skippedText++;
        continue;
      }
      // Text is traced on the fly, so it can go straight to the machine while
      // staying editable in the sketch. A single-line font arrives as open
      // paths: the machine engraves along each stem instead of cutting loops.
      if (e.type === 'text') {
        const outline = textOutlineWorld(e);
        const color = cncColorStroke(colorOf(e));
        const fill = outline.closed && (e.fill === 'gray' || e.fill === 'yellow') ? e.fill : 'none';
        let any = false;
        for (const loop of outline.loops) {
          const pts = cncCleanPts(loop.map(p => [p.x, p.y]));
          if (outline.closed) {
            if (pts.length < 3) continue;
            pts.push([pts[0][0], pts[0][1]]);
          } else if (pts.length < 2) {
            continue;
          }
          list.push({ color, fill, group: color + '|' + fill, pts, closed: outline.closed, sortWeight: e.sortWeight || 0, depth: e.depth || 0 });
          any = true;
        }
        if (!any) cnc.skippedText++;
        continue;
      }
      // Clone arrays contribute every virtual instance to the machine.
      //
      // Every instance strictly inherits colour and fill from its master
      // shapes — never overridden by any stale colour/fill on the array entity.
      if (e.type === 'array') {
        const baseShapes = [];
        for (const mid of (e.masters || [])) {
          const m = _H.state.entities[mid];
          if (!m) continue;
          for (const sh of cncShapesOf(m)) baseShapes.push(sh);
        }
        // Detached snapshot clones (no live masters): prefer curveSrc at cnc.tol,
        // falling back to e.shapes when curveSrc is absent.
        if (!baseShapes.length && Array.isArray(e.curveSrc) && e.curveSrc.length) {
          for (const sub of e.curveSrc) {
            const shape = cncFlattenCurveSub(sub, cnc.tol, colorOf(e), 'none');
            if (shape) baseShapes.push(shape);
          }
        }
        if (!baseShapes.length && Array.isArray(e.shapes) && e.shapes.length) {
          for (const sh of e.shapes) {
            if (!sh || !sh.pts || sh.pts.length < 2) continue;
            baseShapes.push({
              pts: sh.pts,
              closed: !!sh.closed,
              color: sh.color || '#000000',
              fill: (sh.fill === 'gray' || sh.fill === 'yellow') ? sh.fill : 'none'
            });
          }
        }
        for (const t of arrayInstanceOffsets(e)) {
          for (const sh of baseShapes) {
            const pts = cncCleanPts(sh.pts.map(p => {
              const q = arrayXformPoint(t, p[0], p[1]);
              return [q.x, q.y];
            }));
            if (pts.length < 2) continue;
            const closed = sh.closed && pts.length > 2;
            if (closed && (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1])) {
              pts.push([pts[0][0], pts[0][1]]);
            }
            const color = cncColorStroke(sh.color || '#000000');
            const fill = (sh.fill === 'gray' || sh.fill === 'yellow') ? sh.fill : 'none';
            list.push({ color, fill, group: color + '|' + fill, pts, closed, sortWeight: e.sortWeight || 0, depth: e.depth || 0 });
          }
        }
        continue;
      }
      // Pictures travel as bitmaps (the KaryaCNC extension does the same:
      // I,x,y,w,h + the base64 payload on the following line).
      if (e.type === 'image') {
        const gg = textGeom(e);
        if (gg && e.src && e.src.indexOf('base64,') >= 0) cnc.images.push({ e, gg });
        continue;
      }
      // Parts are mechanism-testing visualisation: they never machine.
      if (e.type === 'part') continue;
      const poly = cncPolyline(e);
      if (!poly) continue;
      const pts = cncCleanPts(poly.pts);
      if (pts.length < 2) continue;
      const closed = poly.closed && pts.length > 2;
      if (closed && (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1])) {
        pts.push([pts[0][0], pts[0][1]]);
      }
      const color = cncColorStroke(colorOf(e));
      const fill = (e.fill === 'gray' || e.fill === 'yellow') ? e.fill : 'none';
      // Both routes must send clean data: drop duplicate segments (same
      // undirected endpoint pair, same colour/fill). The text route once
      // relied on KaryaCNC's own join to absorb these, but that leaves
      // artefacts (missing/overdrawn lines) — send clean from here.
      if (segSeen && pts.length === 2) {
        const ka = (+pts[0][0].toFixed(4)) + ',' + (+pts[0][1].toFixed(4));
        const kb = (+pts[1][0].toFixed(4)) + ',' + (+pts[1][1].toFixed(4));
        const key = (ka < kb ? ka + '|' + kb : kb + '|' + ka) + '#' + color + '|' + fill;
        if (segSeen.has(key)) continue;
        segSeen.add(key);
      }
      list.push({ color, fill, group: color + '|' + fill, pts, closed, sortWeight: e.sortWeight || 0, depth: e.depth || 0 });
    }
    return cncChains(list);
  }

  // Build the protocol text: origin at the bbox bottom-left, Y mirrored because
  // KaryaCNC/Inkscape coordinates run downwards while the sketch is Y-up.
  function cncBuildPayload(items) {
    const images = cnc.images || [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const it of items) {
      for (const p of it.pts) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    for (const im of images) {
      const gg = im.gg;
      const pts = [gg.p0, gg.pw, gg.ph, { x: gg.p0.x + gg.A.x + gg.B.x, y: gg.p0.y + gg.A.y + gg.B.y }];
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    if (!isFinite(minX)) return null;
    const num = (v) => String(Math.round(v * 10000) / 10000);
    const lines = ['X:1'];
    let paths = 0;
    let points = 0;
    for (const it of items) {
      if (!it.pts || it.pts.length < 2) continue;
      lines.push('P:' + cncFillCode(it.fill) + ':' + cncColorStroke(it.color) + ':0');
      for (const p of it.pts) {
        lines.push(num(p[0] - minX) + ',' + num(p[1] - minY));
        points++;
      }
      lines.push('');
      paths++;
    }
    for (const im of images) {
      const gg = im.gg;
      const src = String(im.e.src || '');
      lines.push('I,' + num(gg.p0.x - minX) + ',' + num(gg.p0.y - minY) + ',' +
        num(gg.w) + ',' + num(gg.h) + ',');
      lines.push(src.slice(src.indexOf('base64,') + 7));
      lines.push('');
    }
    if (!paths && !images.length) return null;
    return {
      text: lines.join('\n') + '\n',
      paths,
      points,
      width: maxX - minX,
      height: maxY - minY
    };
  }

  // Build the wire-contract JSON job frame (v1). One frame per job; mm,
  // Y-up, origin free (KaryaCNC normalises to the bbox). skipJoin=true
  // because MiniSketch data is already cleaned/joined — that is what makes
  // this route fast. Sends the SAME item shapes as cncBuildPayload, so the
  // legacy path stays untouched.
  function cncBuildJsonPayload(items) {
    const images = cnc.images || [];
    const paths = [];
    let points = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const it of items) {
      if (!it.pts || it.pts.length < 2) continue;
      const p = { color: it.color, pts: it.pts, closed: !!it.closed, skipJoin: true };
      if (it.fill === 'gray') p.fill = '#808000';
      else if (it.fill === 'yellow') p.fill = '#ffff00';
      // KaryaCNC adds weight to the sort distance (positive = cut later); the
      // UI stores -100..100, sent scaled by ×100 to match sortadd's scale.
      if (it.sortWeight) p.weight = Math.round(it.sortWeight * 100);
      // Millimetre depth override, straight through: KaryaCNC reads p.depth
      // into sty.strokedeep and honours it for cut / engrave / mark / pocket,
      // whatever colour picked the operation. 0 / absent = machine default.
      if (it.depth && it.depth > 0) p.depth = +it.depth;
      paths.push(p);
      points += it.pts.length;
      for (const q of it.pts) {
        if (q[0] < minX) minX = q[0];
        if (q[0] > maxX) maxX = q[0];
        if (q[1] < minY) minY = q[1];
        if (q[1] > maxY) maxY = q[1];
      }
    }
    const imgs = [];
    for (const im of images) {
      const g = im.gg;
      if (!g) continue;
      imgs.push({ src: String(im.e.src || ''), x: g.p0.x, y: g.p0.y, w: g.w, h: g.h });
      const x2 = g.p0.x + g.w, y2 = g.p0.y + g.h;
      if (g.p0.x < minX) minX = g.p0.x;
      if (x2 > maxX) maxX = x2;
      if (g.p0.y < minY) minY = g.p0.y;
      if (y2 > maxY) maxY = y2;
    }
    if (!paths.length && !imgs.length) return null;
    return {
      type: 'job', version: 1, units: 'mm', source: 'minisketch',
      paths, images: imgs, points,
      width: isFinite(minX) ? maxX - minX : 0,
      height: isFinite(minY) ? maxY - minY : 0
    };
  }

  function cncSetStatus(text, kind) {
    const el = document.getElementById('cnc-status');
    if (!el) return;
    el.textContent = text;
    el.dataset.kind = kind || '';
  }

  function cncResolveHost(text) {
    const raw = (text || '').trim();
    if (!raw) return '127.0.0.1';
    if (raw.indexOf('.') >= 0) return raw;
    if (/^\d{1,3}$/.test(raw)) {
      const parts = (location.hostname || '').split('.');
      if (parts.length === 4) return parts.slice(0, 3).join('.') + '.' + raw;
      return '127.0.0.1';
    }
    return raw;
  }

  function cncCloseSocket() {
    const ws = cnc.ws;
    cnc.ws = null;
    if (!ws) return;
    try {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      ws.close();
    } catch (err) { /* ignore */ }
  }

  function cncRenderLegend() {
    const box = document.getElementById('cnc-legend');
    if (!box) return;
    box.textContent = '';
    for (const c of COLORS) {
      const item = document.createElement('span');
      item.className = 'cnc-legend-item';
      const dot = document.createElement('i');
      dot.style.background = c.value;
      item.appendChild(dot);
      item.appendChild(document.createTextNode(c.name.replace(/ \(.*\)$/, '')));
      box.appendChild(item);
    }
    const note = document.createElement('span');
    note.className = 'cnc-legend-note';
    note.textContent = 'Loop fill (None / Gray / Yellow) is set in the Selection panel.';
    box.appendChild(note);
  }

  function cncSetPortValue(port) {
    const portEl = document.getElementById('cnc-port');
    if (!portEl) return;
    const v = String(port);
    if (!Array.prototype.some.call(portEl.options, o => o.value === v)) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = v;
      portEl.appendChild(o);
    }
    portEl.value = v;
  }

  function syncCncModalAddressMode() {
    const hostEl = document.getElementById('cnc-host');
    const portEl = document.getElementById('cnc-port');
    const hintEl = document.getElementById('cnc-api-hint');
    const isLocalApi = !hostEl || !hostEl.value.trim();
    if (portEl) portEl.disabled = isLocalApi;
    if (hintEl) {
      hintEl.textContent = isLocalApi
        ? 'Empty Server sends JSON directly to the built-in KaryaCNC CAM tab via JS API.'
        : 'External WebSocket target: ws://' + cncResolveHost(hostEl.value.trim()) + ':' + (portEl ? portEl.value : cnc.port) + '/';
    }
  }

  async function openCncModal() {
    if (ui.solveDirty) {
      toast('Sketch is unsolved — press F9 first, or the machine gets the raw geometry');
    }
    cncLoadSettings();
    const modal = await _H.ensureModal('cnc-modal');
    if (!modal) return;
    const hostEl = document.getElementById('cnc-host');
    const scopeEl = document.getElementById('cnc-scope');
    const tolEl = document.getElementById('cnc-tol');
    const chainEl = document.getElementById('cnc-chain');
    const routeEl = document.getElementById('cnc-route');
    if (hostEl) hostEl.value = cnc.host || '';
    cncSetPortValue(cnc.port);
    if (scopeEl) scopeEl.value = cnc.scope;
    if (tolEl) tolEl.value = String(cnc.tol);
    if (chainEl) chainEl.checked = !!cnc.chain;
    if (routeEl) routeEl.value = cnc.route;
    cncRenderLegend();
    syncCncModalAddressMode();
    cncSetStatus('Ready', '');
    modal.classList.remove('hidden');
  }

  function closeCncModal() {
    const modal = document.getElementById('cnc-modal');
    if (modal) modal.classList.add('hidden');
    cncCloseSocket();
    cnc.busy = false;
  }

  function cncReadSettingsFromInputs() {
    const hostEl = document.getElementById('cnc-host');
    const portEl = document.getElementById('cnc-port');
    const scopeEl = document.getElementById('cnc-scope');
    const tolEl = document.getElementById('cnc-tol');
    const chainEl = document.getElementById('cnc-chain');
    const routeEl = document.getElementById('cnc-route');
    // Empty address is intentional: it routes directly to the built-in KaryaCNC CAM tab via JS API.
    if (hostEl) cnc.host = hostEl.value.trim();
    if (portEl) {
      const p = parseFloat(portEl.value);
      cnc.port = isFinite(p) ? clamp(Math.round(p), 1, 65535) : 8887;
    }
    if (scopeEl && (scopeEl.value === 'visible' || scopeEl.value === 'selected' || scopeEl.value === 'active')) {
      cnc.scope = scopeEl.value;
    }
    if (tolEl) {
      const t = parseFloat(tolEl.value);
      cnc.tol = isFinite(t) ? clamp(t, 0.005, 1) : 0.05;
      tolEl.value = String(cnc.tol);
    }
    if (chainEl) cnc.chain = !!chainEl.checked;
    if (routeEl && (routeEl.value === 'classic' || routeEl.value === 'json')) cnc.route = routeEl.value;
    cncSaveSettings();
  }

  function cncExportJsonFrame(scopeOverride) {
    cncLoadSettings();
    let scope = scopeOverride || cnc.scope;
    if (scope === 'selected' && !selectedEntitiesForExport().length) {
      scope = 'visible';
    }
    const items = cncCollectItems(scope, { dedupe: true });
    const payload = cncBuildJsonPayload(items);
    if (!payload || !payload.paths || !payload.paths.length) return null;
    const { width, height, points, ...frame } = payload;
    window.__cncLastFrame = frame;
    return { frame, width, height, points, pathCount: frame.paths.length };
  }

  function cncQuickSend() {
    if (cnc.busy) {
      toast('Still sending…');
      return;
    }
    cncSend({ quick: true });
  }

  async function cncSend(opts) {
    const quick = !!(opts && opts.quick);
    if (cnc.busy) return;
    if (quick) cncLoadSettings();
    else cncReadSettingsFromInputs();
    const say = (text, kind) => {
      cncSetStatus(text, kind);
      if (quick && kind === 'error') toast(text);
    };
    if (cnc.scope === 'selected' && !selectedEntitiesForExport().length) {
      say('Select objects first (or change Scope)', 'error');
      return;
    }

    const useBuiltInApi = !cnc.host || !cnc.host.trim();
    const jsonRoute = useBuiltInApi || cnc.route === 'json';
    const items = cncCollectItems(undefined, { dedupe: true });
    const payload = jsonRoute ? cncBuildJsonPayload(items) : cncBuildPayload(items);
    // Classic counts paths as a number; the JSON frame carries them as an
    // array — derive a count either way for the status/toast lines.
    const pathCount = payload ? (jsonRoute ? payload.paths.length : payload.paths) : 0;
    if (!payload || !pathCount) {
      say('Nothing to send', 'error');
      return;
    }

    // Direct JavaScript API path -> built-in KaryaCNC CAM tab (no WebSocket!)
    if (useBuiltInApi) {
      const { width, height, points, ...frame } = payload;
      window.__cncLastFrame = frame;
      if (!window.MiniSketchCNC || typeof window.MiniSketchCNC.sendJobToCam !== 'function') {
        say('Built-in KaryaCNC CAM module unavailable', 'error');
        return;
      }
      cnc.busy = true;
      say('Processing ' + pathCount + ' paths in KaryaCNC CAM…', 'busy');
      try {
        const fnameEl = document.getElementById('stage-file-name');
        const rawName = fnameEl ? String(fnameEl.textContent || '').trim() : '';
        const jobName = (rawName && rawName !== 'Untitled') ? rawName : undefined;
        closeCncModal();
        await window.MiniSketchCNC.sendJobToCam(frame, { jobName, width, height, points });
        const skipped = cnc.skippedText
          ? ' \u00b7 ' + cnc.skippedText + ' text object(s) could not be traced'
          : '';
        toast('Sent ' + pathCount + ' paths · ' + fmt(width) + ' × ' + fmt(height) + ' mm → KaryaCNC CAM' + skipped);
      } catch (err) {
        cnc.busy = false;
        say('CAM error: ' + (err && err.message ? err.message : String(err)), 'error');
        toast('KaryaCNC CAM error: ' + (err && err.message ? err.message : String(err)));
      }
      return;
    }

    const host = cncResolveHost(cnc.host);
    const url = 'ws://' + host + ':' + cnc.port + '/';
    const isHttps = typeof location !== 'undefined' && location.protocol === 'https:';
    cncCloseSocket();
    cnc.busy = true;
    say('Connecting to ' + host + ':' + cnc.port + ' …', 'busy');
    let ws = null;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      cnc.busy = false;
      say(isHttps
        ? 'Browser memblokir ws:// dari halaman HTTPS — kosongkan Server untuk pakai tab KaryaCNC CAM bawaan, atau buka lewat http://127.0.0.1:8090'
        : 'Bad address: ' + url, 'error');
      return;
    }
    cnc.ws = ws;
    let settled = false;
    const finish = (text, kind, ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cnc.busy = false;
      cncSetStatus(text, kind);
      if (ok || quick) toast(text);
      cncCloseSocket();
    };
    const timer = setTimeout(() => {
      finish('No answer from ' + host + ':' + cnc.port + ' — check the WS port in KaryaCNC', 'error', false);
    }, 8000);

    ws.onopen = () => {
      cncSetStatus('Sending ' + pathCount + ' paths / ' + payload.points + ' points …', 'busy');
      try {
        if (jsonRoute) {
          const { width, height, points, ...frame } = payload;
          window.__cncLastFrame = frame;
          ws.send(JSON.stringify(frame));
        } else {
          for (let i = 0; i < payload.text.length; i += CNC_CHUNK) {
            ws.send(payload.text.slice(i, i + CNC_CHUNK));
          }
          ws.send('>REVECTOR2');
        }
      } catch (err) {
        finish('Send failed: ' + err.message, 'error', false);
      }
    };
    ws.onmessage = (ev) => {
      const msg = String(ev.data == null ? '' : ev.data);
      if (msg.indexOf('ACK') >= 0) {
        const skipped = cnc.skippedText
          ? ' \u00b7 ' + cnc.skippedText + ' text object(s) could not be traced'
          : '';
        finish('Sent ' + pathCount + ' paths · ' + fmt(payload.width) + ' × ' + fmt(payload.height) + ' mm' + skipped, 'ok', true);
      }
    };
    ws.onerror = () => {
      finish(isHttps
        ? 'Koneksi ws:// lokal diblokir di HTTPS — kosongkan Server untuk tab KaryaCNC CAM bawaan, atau buka lewat http://127.0.0.1:8090'
        : 'Cannot reach ' + host + ':' + cnc.port + ' — is KaryaCNC running with that WS port?', 'error', false);
    };
    ws.onclose = () => {
      if (!settled) finish('Connection closed by ' + host + ':' + cnc.port, 'error', false);
    };
  }

  function wireCncModal() {
    const cncCancel = document.getElementById('cnc-cancel');
    if (cncCancel) cncCancel.addEventListener('click', closeCncModal);
    const cncSendBtn = document.getElementById('cnc-send');
    if (cncSendBtn) cncSendBtn.addEventListener('click', () => cncSend());
    const hostEl = document.getElementById('cnc-host');
    if (hostEl) hostEl.addEventListener('input', syncCncModalAddressMode);
    const portEl = document.getElementById('cnc-port');
    if (portEl) portEl.addEventListener('change', syncCncModalAddressMode);
  }
  if (window.MiniSketchModals) {
    window.MiniSketchModals.onMount('cnc-modal', wireCncModal);
    window.MiniSketchModals.onMount('cost-modal', costBind);
  }

  return {
    updateCncTolField,
    cncSaveSettings,
    costFillPresets,
    costRenderInputs,
    costApplyInputs,
    costSaveInputs,
    costMeasure,
    costTotals,
    costRender,
    costOpen,
    costBind,
    cncChains,
    cncCollectItems,
    cncBuildPayload,
    cncBuildJsonPayload,
    cncExportJsonFrame,
    openCncModal,
    closeCncModal,
    cncQuickSend,
    cncSend
  };
};

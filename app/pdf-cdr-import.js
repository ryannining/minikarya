// MiniKarya lazy feature module: pdf-cdr
window.MiniKaryaModules = window.MiniKaryaModules || Object.create(null);
window.MiniKaryaModules["pdf-cdr"] = function init_pdf_cdr(_H) {
  'use strict';
  const {
    parseDxf, toast, pushHistory, importClearanceOffset, newId, importColorNormalized, ui, autoHandles, settings, joinImportedSegments, fitView, commit, TEXT_DEFAULT_FONT, addImportedTextObject, placeImageEntity, fitSelection, fmt, parsePdf, parseCdr
  } = _H;

  let pendingDxf = null;
  async function openDxfImport(text, name) {
    pendingDxf = text;
    const modal = await _H.ensureModal('dxf-import-modal');
    const nameEl = document.getElementById('dxf-imp-file');
    if (nameEl) nameEl.textContent = name || '';
    fillJoinDefaults('dxf');
    if (modal) modal.classList.remove('hidden');
  }

  function importDxfText(text, opts) {
    const o = opts || {};
    const prims = parseDxf(text);
    if (!prims.length) {
      toast('No supported geometry in that DXF (binary DXF must be re-saved as ASCII DXF)');
      return null;
    }
    pushHistory();
    // only frame the view when the sketch was empty — an import into existing
    // work must not move the camera
    const wasEmpty = !Object.keys(_H.state.entities).length;
    // DXF is AutoCAD Y-up: mirror Y (and swap the arc endpoints, since the
    // sketch arc runs the other way) so the drawing arrives upright.
    // The file's coordinates are kept 1:1, but when the workspace already has
    // content the drawing must land clear of it (50 mm gap).
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const hit = (x, y) => {
      if (!isFinite(x) || !isFinite(y)) return;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };
    for (const pr of prims) {
      if (pr.type === 'line') { hit(pr.x1, -pr.y1); hit(pr.x2, -pr.y2); }
      else if (pr.type === 'circle' || pr.type === 'arc') {
        hit(pr.cx - pr.r, -pr.cy); hit(pr.cx + pr.r, -pr.cy);
        hit(pr.cx, -pr.cy - pr.r); hit(pr.cx, -pr.cy + pr.r);
      } else if (pr.type === 'spline') {
        for (const p of pr.pts) hit(p[0], -p[1]);
      }
    }
    const cl = importClearanceOffset(minX, minY, maxX, maxY);
    const addPoint = (x, y) => {
      const id = newId();
      _H.state.points[id] = { id, x: x + cl.dx, y: -y + cl.dy };
      return id;
    };
    const made = [];
    const openLines = [];
    for (const pr of prims) {
      const id = newId();
      const fileColor = importColorNormalized(pr.color);
      if (pr.type === 'line') {
        _H.state.entities[id] = {
          id, type: 'line', color: fileColor || ui.color,
          a: addPoint(pr.x1, pr.y1), b: addPoint(pr.x2, pr.y2)
        };
        // a closed polyline's ring is already one complete loop: lock it out
        // of endpoint joining so a shared vertex/edge between two closed
        // shapes never welds them into one mixed contour
        if (!pr.closed) openLines.push(id);
      } else if (pr.type === 'circle') {
        _H.state.entities[id] = { id, type: 'circle', color: fileColor || ui.color, c: addPoint(pr.cx, pr.cy), r: pr.r };
      } else if (pr.type === 'arc') {
        _H.state.entities[id] = {
          id, type: 'arc', color: fileColor || ui.color,
          c: addPoint(pr.cx, pr.cy),
          s: addPoint(pr.cx + pr.r * Math.cos(pr.a1), pr.cy + pr.r * Math.sin(pr.a1)),
          e: addPoint(pr.cx + pr.r * Math.cos(pr.a0), pr.cy + pr.r * Math.sin(pr.a0))
        };
      } else if (pr.type === 'spline') {
        const pts = pr.pts.map(p => addPoint(p[0], p[1]));
        const ent = { id, type: 'spline', color: fileColor || ui.color, pts, closed: !!pr.closed };
        if (pts.length >= 2) ent.hs = autoHandles(pts.map(p => _H.state.points[p]), !!pr.closed);
        _H.state.entities[id] = ent;
      } else {
        delete _H.state.entities[id];
        continue;
      }
      made.push(id);
    }
    if (!made.length) {
      toast('No supported geometry in that DXF');
      return null;
    }
    // connect same-colour open segments (DXF arrives as loose LINE entities);
    // the import dialog's join switch / distance override the Settings default.
    // Closed polyline rings are already loops and stay locked out.
    const joinOn = o.join != null ? o.join : settings.joinImportAuto !== 'off';
    const joinTol = isFinite(+o.joinTol) && +o.joinTol > 0 ? +o.joinTol : settings.joinImportTol;
    if (joinOn && openLines.length >= 2) joinImportedSegments(openLines, joinTol);
    if (wasEmpty) fitView();
    // commit (not just render): without scheduleSave the import vanishes on a
    // refresh before the next edit triggers an autosave
    commit();
    toast('Imported DXF: ' + made.length + ' objects');
    return made.length;
  }

  // ---- multi-page import selection (PDF/CDR) ---------------------------
  // "1-2,4" -> Set{1,2,4}; blank or "all" -> null (= keep every page).
  // Numbers outside 1..maxPage are ignored, so an empty Set means the user
  // asked for pages the file does not have.
  function parsePageSpec(str, maxPage) {
    const s = (str || '').trim();
    if (!s || /^all$/i.test(s)) return null;
    const set = new Set();
    for (const part of s.split(',')) {
      const t = part.trim();
      const m = t.match(/^(\d+)\s*-\s*(\d+)$/);
      if (m) {
        let a = +m[1], b = +m[2];
        if (a > b) { const tmp = a; a = b; b = tmp; }
        for (let p = a; p <= b; p++) if (p >= 1 && p <= maxPage) set.add(p);
      } else if (/^\d+$/.test(t)) {
        const p = +t;
        if (p >= 1 && p <= maxPage) set.add(p);
      }
    }
    return set;
  }

  function importPageCount(prims) {
    return prims.reduce((m, pr) => Math.max(m, pr.page || 0), 0);
  }

  // Keep only the selected pages and close the horizontal gaps the dropped
  // pages left behind (gap is in the prim's own units: pt for PDF, mm for CDR).
  function filterImportPages(prims, pages, gap) {
    if (!pages) return prims;
    const kept = prims.filter(pr => pages.has(pr.page));
    const byPage = new Map();
    for (const pr of kept) {
      if (!byPage.has(pr.page)) byPage.set(pr.page, []);
      byPage.get(pr.page).push(pr);
    }
    const shiftX = (pr, dx) => {
      if (pr.kind === 'note') { pr.x += dx; return; }
      if (pr.kind === 'image') { pr.x += dx; return; }
      if (pr.kind === 'circle') { pr.cx += dx; return; }
      for (const nd of pr.nodes) {
        nd.p[0] += dx;
        if (nd.o) nd.o[0] += dx;
        if (nd.i) nd.i[0] += dx;
      }
    };
    let cursor = -Infinity;
    for (const n of [...byPage.keys()].sort((a, b) => a - b)) {
      const list = byPage.get(n);
      let minX = Infinity, maxX = -Infinity;
      for (const pr of list) {
        if (pr.kind === 'note') {
          if (Number.isFinite(pr.x)) { minX = Math.min(minX, pr.x); maxX = Math.max(maxX, pr.x); }
          continue;
        }
        if (pr.kind === 'image') {
          const xs = [pr.x, pr.x + pr.u[0], pr.x + pr.v[0], pr.x + pr.u[0] + pr.v[0]];
          for (const x of xs) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
          continue;
        }
        if (pr.kind === 'circle') {
          if (Number.isFinite(pr.cx) && Number.isFinite(pr.r)) {
            minX = Math.min(minX, pr.cx - pr.r); maxX = Math.max(maxX, pr.cx + pr.r);
          }
          continue;
        }
        for (const nd of pr.nodes) {
          if (!Number.isFinite(nd.p[0])) continue;
          if (nd.p[0] < minX) minX = nd.p[0];
          if (nd.p[0] > maxX) maxX = nd.p[0];
        }
      }
      if (!isFinite(minX)) continue;
      if (isFinite(cursor)) {
        const dx = cursor + gap - minX;
        for (const pr of list) shiftX(pr, dx);
        maxX += dx;
      }
      cursor = maxX;
    }
    return kept;
  }

  // Per-import join controls (PDF / CDR / DXF dialogs): the weld that chains
  // same-colour ends is also the step that can swallow short segments when the
  // distance is too big for the file, so it is a choice per import, not only a
  // global setting.
  function fillJoinDefaults(prefix) {
    const cb = document.getElementById(prefix + '-join');
    const tolEl = document.getElementById(prefix + '-join-tol');
    if (cb) cb.checked = settings.joinImportAuto !== 'off';
    if (tolEl) tolEl.value = String(settings.joinImportTol);
  }
  function importJoinOpts(prefix) {
    const cb = document.getElementById(prefix + '-join');
    const tolEl = document.getElementById(prefix + '-join-tol');
    const t = tolEl ? parseFloat(tolEl.value) : NaN;
    return {
      join: cb ? cb.checked : settings.joinImportAuto !== 'off',
      joinTol: isFinite(t) && t > 0 ? t : settings.joinImportTol
    };
  }

  // World-mm bounding box of a raw prim set, then the clearance offset that
  // keeps it outside the existing workspace (50 mm gap). `sy` is the Y mirror
  // the insert is about to apply, so the box is measured in final coordinates.
  function primsClearanceOffset(prims, scale, sy) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const hit = (x, y) => {
      if (!isFinite(x) || !isFinite(y)) return;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };
    for (const pr of prims) {
      if (pr.kind === 'note') { hit(pr.x * scale, pr.y * scale * sy); continue; }
      if (pr.kind === 'image') {
        const ux = pr.u[0] * scale, uy = pr.u[1] * scale * sy;
        const vx = pr.v[0] * scale, vy = pr.v[1] * scale * sy;
        hit(pr.x * scale, pr.y * scale * sy);
        hit(pr.x * scale + ux, pr.y * scale * sy + uy);
        hit(pr.x * scale + vx, pr.y * scale * sy + vy);
        hit(pr.x * scale + ux + vx, pr.y * scale * sy + uy + vy);
        continue;
      }
      if (pr.kind === 'circle') {
        const cx = pr.cx * scale, cy = pr.cy * scale * sy;
        const r = (pr.r || 0) * scale;
        hit(cx - r, cy); hit(cx + r, cy); hit(cx, cy - r); hit(cx, cy + r);
        continue;
      }
      for (const nd of pr.nodes || []) {
        hit(nd.p[0] * scale, nd.p[1] * scale * sy);
        if (nd.o) hit(nd.o[0] * scale, nd.o[1] * scale * sy);
        if (nd.i) hit(nd.i[0] * scale, nd.i[1] * scale * sy);
      }
    }
    if (!isFinite(minX)) return { dx: 0, dy: 0 };
    return importClearanceOffset(minX, minY, maxX, maxY);
  }

  // Shared entity builder for vector imports (PDF, CDR): prims are
  // { color, closed, nodes } with coordinates in `scale` mm per unit. Straight
  // paths become line chains, anything with a curve becomes a spline with
  // handles. The toast carries the measured size as a health check.
  async function importPrimsIntoDocument(prims, scale, label, opts) {
    const o = opts || {};
    // Bundled faces load on demand: a text import into a sketch that never
    // used text would otherwise create frames whose glyphs only appear once
    // the face lands (and only after some later repaint). Wait for the face
    // here, before the first render.
    if (o.textMode === 'text' && window.MiniKaryaFonts) {
      await window.MiniKaryaFonts.load(TEXT_DEFAULT_FONT, 400, 'normal');
    }
    // only frame the view when the sketch was empty — an import into existing
    // work must not move the camera
    const wasEmpty = !Object.keys(_H.state.entities).length;
    // source formats (PDF/CDR) are Y-up; o.flipY mirrors them into the Y-down
    // sketch so vector imports and editable text arrive upright
    const sy = o.flipY ? -1 : 1;
    // When the workspace already has content, the drawing must land clear of it
    // (50 mm gap) instead of overlapping what is already there.
    const cl = o.avoidExisting ? primsClearanceOffset(prims, scale, sy) : { dx: 0, dy: 0 };
    const addPoint = (p) => {
      const id = newId();
      _H.state.points[id] = { id, x: p[0] * scale + cl.dx, y: p[1] * scale * sy + cl.dy };
      return id;
    };
    pushHistory();
    let made = 0;
    const lineIds = [];
    // snapshot of what the document already owned — everything NOT in this
    // set after the loop is import output, and the whole output takes the
    // focus (selected + fit view) when the import lands
    const hadIds = new Set(Object.keys(_H.state.entities));
    const normFontKey = (s) => String(s || '')
      .replace(/^[A-Z]{6}\+/, '')
      .replace(/(?:PSMT|MT|PS|Std|Pro|Regular|Bold|Italic|Oblique|Medium|Light|SemiBold|Black)+$/gi, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    const availableFonts = new Map();
    if (window.MiniKaryaFonts) {
      const regList = []
        .concat(typeof window.MiniKaryaFonts.index === 'function' ? window.MiniKaryaFonts.index() : [])
        .concat(typeof window.MiniKaryaFonts.imported === 'function' ? window.MiniKaryaFonts.imported() : [])
        .concat(typeof window.MiniKaryaFonts.systemList === 'function' ? window.MiniKaryaFonts.systemList() : []);
      for (const item of regList) {
        const fam = typeof item === 'string' ? item : (item && (item.family || item.name));
        if (!fam) continue;
        const k = normFontKey(fam);
        if (k && !availableFonts.has(k)) availableFonts.set(k, fam);
      }
    }
    const resolvePdfFont = (rawName) => {
      if (!rawName) return null;
      const k = normFontKey(rawName);
      return (k && availableFonts.get(k)) || null;
    };

    const prog = window.MiniKaryaProgress;
    const totalPrims = prims.length;
    if (prog && totalPrims > 400) {
      prog.show('Importing ' + label + ' (0 / ' + totalPrims + ')…', 0);
      await prog.yieldFrame();
    }
    try {
    for (let pi = 0; pi < totalPrims; pi++) {
      const pr = prims[pi];
      if (prog && totalPrims > 400 && pi > 0 && (pi % 600) === 0) {
        prog.show('Importing ' + label + ' (' + pi + ' / ' + totalPrims + ')…', Math.round((pi / totalPrims) * 90));
        await prog.yieldFrame();
      }
      if (pr.kind === 'note') {
        // page markers ("=== Page N ===") are importer annotation, not page
        // text: they always arrive as comments, whatever the text mode says
        const pageLabel = pr.pageLabel === true;
        if (o.textMode === 'skip' && !pageLabel) continue;
        const text = String(pr.text || '').slice(0, 500);
        if (o.textMode === 'text' && !pageLabel) {
          // keep it editable text: a framed text object at the anchor, fitted
          // to the PDF font's own size and proportions
          const ux = isFinite(pr.ux) ? pr.ux : 1;
          const uy = isFinite(pr.uy) ? -pr.uy : 0;
          const vx = isFinite(pr.vx) ? pr.vx : 0;
          const vy = isFinite(pr.vy) ? -pr.vy : -1;
          const sizeMm = (isFinite(pr.size) && pr.size > 0 ? pr.size : 10) * scale;
          const tx = pr.x * scale + cl.dx;
          const ty = pr.y * scale * sy + cl.dy;
          const tid = addImportedTextObject(tx, ty, text, sizeMm, { ux, uy, vx, vy });
          const matchedFont = resolvePdfFont(pr.fontName);
          const ent = tid && _H.state.entities[tid];
          if (matchedFont && ent) {
            ent.font = matchedFont;
            if (window.MiniKaryaFonts && window.MiniKaryaFonts.load) {
              window.MiniKaryaFonts.load(matchedFont, ent.weight || 400, ent.italic ? 'italic' : 'normal').catch(() => {});
            }
          } else if (pr.fontName && ent) {
            // Original font missing in MiniKarya: drop a Note at the center of the text
            const pwPt = _H.state.points[ent.pw];
            const phPt = _H.state.points[ent.ph];
            const cx = (pwPt && phPt) ? (pwPt.x + phPt.x) * 0.5 : tx;
            const cy = (pwPt && phPt) ? (pwPt.y + phPt.y) * 0.5 : ty;
            const noteId = newId();
            const notePid = newId();
            _H.state.points[notePid] = { id: notePid, x: cx, y: cy };
            _H.state.entities[noteId] = { id: noteId, type: 'note', p: notePid, text: 'Font: ' + pr.fontName, layer: ui.activeLayer };
          }
          made++;
          continue;
        }
        // default: a comment at the anchor
        const id = newId();
        const pid = newId();
        _H.state.points[pid] = { id: pid, x: pr.x * scale + cl.dx, y: pr.y * scale * sy + cl.dy };
        _H.state.entities[id] = { id, type: 'note', p: pid, text };
        made++;
        continue;
      }
      // embedded bitmap (PDF image XObject): a reference picture at its file
      // position — double-click it to trace, like a pasted picture
      if (pr.kind === 'image') {
        const x = pr.x * scale + cl.dx, y = pr.y * scale * sy + cl.dy;
        const ux = pr.u[0] * scale, uy = pr.u[1] * scale * sy;
        const vx = pr.v[0] * scale, vy = pr.v[1] * scale * sy;
        const imgId = placeImageEntity(pr.src, pr.iw, pr.ih,
          { x, y }, { x: x + ux, y: y + uy }, { x: x + vx, y: y + vy });
        if (imgId) made++;
        continue;
      }
      // Every colour must land on a real KaryaCNC stroke code: palette codes
      // stay as-is, other file colours snap to their nearest operation, a
      // colour with no reasonable match (or white) becomes Cut, and a colour
      // the file never states falls back to the working colour.
      const color = importColorNormalized(pr.color) || ui.color;
      if (pr.kind === 'circle') {
        const id = newId();
        _H.state.entities[id] = { id, type: 'circle', c: addPoint([pr.cx, pr.cy]), r: pr.r * scale, color };
        made++;
        continue;
      }
      const straight = pr.nodes.every(nd => !nd.o && !nd.i);
      const ids = pr.nodes.map(nd => addPoint(nd.p));
      if (straight) {
        // A closed prim (rect, ellipse outline, closed path) is ALREADY one
        // complete loop: it must never take part in endpoint joining, or a
        // vertex/edge shared between two shapes welds them into one mixed
        // contour — two adjacent boxes collapse into a single loop plus
        // leftover centre lines. Only OPEN chains join. Also drop the
        // duplicated closing node some files emit (first === last), so no
        // zero-length closing segment is created.
        let chain = ids;
        if (pr.closed && chain.length > 2) {
          const p0 = _H.state.points[chain[0]], pn = _H.state.points[chain[chain.length - 1]];
          if (p0 && pn && Math.hypot(p0.x - pn.x, p0.y - pn.y) < 1e-9) {
            chain = chain.slice(0, -1);
          }
        }
        const last = pr.closed ? chain.length : chain.length - 1;
        for (let i = 0; i < last; i++) {
          const a = chain[i], b = chain[(i + 1) % chain.length];
          if (a === b) continue;
          const id = newId();
          _H.state.entities[id] = { id, type: 'line', a, b, color };
          if (!pr.closed) lineIds.push(id);
          made++;
        }
      } else {
        const id = newId();
        const ent = {
          id, type: 'spline', pts: ids, color,
          hs: {
            o: pr.nodes.map(nd => (nd.o ? { x: nd.o[0] * scale + cl.dx, y: nd.o[1] * scale * sy + cl.dy } : null)),
            i: pr.nodes.map(nd => (nd.i ? { x: nd.i[0] * scale + cl.dx, y: nd.i[1] * scale * sy + cl.dy } : null))
          }
        };
        if (pr.closed && ids.length >= 2) ent.closed = true;
        _H.state.entities[id] = ent;
        made++;
      }
    }
    // connect same-colour segments that meet within the join tolerance, so the
    // imported contours arrive chained and machine-ready. The import dialog
    // can override the Settings default per file: a tolerance above half the
    // shortest segment welds its ends into the neighbours and LOSES segments,
    // so a reference import may want joining off entirely.
    const joinOn = o.join != null ? o.join : settings.joinImportAuto !== 'off';
    const joinTol = isFinite(+o.joinTol) && +o.joinTol > 0 ? +o.joinTol : settings.joinImportTol;
    if (joinOn && lineIds.length >= 2) joinImportedSegments(lineIds, joinTol);
    if (!made) return 0;
    // the WHOLE import takes the focus: every entity the import created is
    // selected and the view frames to their combined bounds — so whatever the
    // file contained (vectors, texts, a bitmap placed at its file position)
    // is on screen and picked right away, not hiding off-view. An import that
    // somehow produced no entities keeps the old framing (fit an empty sheet).
    const newIds = [];
    for (const eid in _H.state.entities) {
      if (!hadIds.has(eid)) newIds.push(+eid);
    }
    if (newIds.length) {
      ui.selection = newIds.map(id => ({ kind: 'entity', id }));
      fitSelection();
    } else if (wasEmpty) {
      fitView();
    }
    if (prog && totalPrims > 400) {
      prog.show('Finalizing ' + label + '…', 95);
      await prog.yieldFrame();
    }
    commit();
    } finally {
      if (prog) prog.hide();
    }
    // measure the points that really exist in the document (ground truth, not
    // a running tally): the size in the toast is the health check. Comments
    // are excluded — an annotation never defines the drawing's size.
    const notePts = new Set();
    for (const eid in _H.state.entities) {
      const ent = _H.state.entities[eid];
      if (ent && ent.type === 'note') notePts.add(+ent.p);
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const pid in _H.state.points) {
      if (notePts.has(+pid)) continue;
      const p = _H.state.points[pid];
      if (!p || !isFinite(p.x) || !isFinite(p.y)) continue;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX, h = maxY - minY;
    if (!(w > 1e-6) || !(h > 1e-6)) {
      toast('Imported ' + label + ': ' + made + ' objects \u00b7 but the coordinates came out collapsed \u2014 hard reload (Ctrl+Shift+R) and import again');
    } else {
      toast('Imported ' + label + ': ' + made + ' objects \u00b7 ' + fmt(w) + ' \u00d7 ' + fmt(h) + ' mm');
    }
    return made;
  }

  // PDF vector import: paths arrive at real print size (1 pt = 1/72"), so the
  // coordinates are converted to mm and the view frames to fit.
  async function importPdfBuffer(buf) {
    let prims = [];
    try {
      prims = await parsePdf(new Uint8Array(buf));
    } catch (err) {
      prims = [];
    }
    prims = (prims || []).filter(pr => pr.kind === 'image' ||
      pr.nodes.every(nd => Number.isFinite(nd.p[0]) && Number.isFinite(nd.p[1])));
    if (!prims.length) {
      toast('No vector paths or pictures found in that PDF');
      return null;
    }
    // PDF import asks first: hatch layers (thousands of tiny shapes) come
    // unchecked so a customer artwork imports lean
    openPdfImport(prims);
    return prims.length;
  }

  // ---- PDF import: colour picker with hatch detection -----------------
  let pendingPdf = null;
  function pdfPrimBox(pr) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const nd of pr.nodes) {
      if (nd.p[0] < minX) minX = nd.p[0];
      if (nd.p[1] < minY) minY = nd.p[1];
      if (nd.p[0] > maxX) maxX = nd.p[0];
      if (nd.p[1] > maxY) maxY = nd.p[1];
    }
    return { w: maxX - minX, h: maxY - minY };
  }

  function openPdfImport(prims) {
    let modal = document.getElementById('pdf-import-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'pdf-import-modal';
      modal.className = 'modal hidden';
      modal.innerHTML = '<div class="modal-box"><h3>Import PDF</h3>' +
        '<label class="opt" id="pdf-pages-row" style="display:none">Pages ' +
        '<input type="text" id="pdf-pages" size="12" placeholder="all"></label>' +
        '<div class="opt-col" id="pdf-layers" style="display:none"></div>' +
        '<div class="opt-col" id="pdf-colors"></div>' +
        '<label class="opt">Text objects &rarr; ' +
        '<select id="pdf-text-mode">' +
        '<option value="text">text objects</option>' +
        '<option value="comment">comments</option>' +
        '<option value="skip">skip</option>' +
        '</select></label>' +
        '<label class="opt"><input type="checkbox" id="pdf-drop-tiny"> Drop tiny shapes (&lt; 2 mm)</label>' +
        '<div class="opt" id="pdf-images" style="display:none;color:#15803d;font-weight:600"></div>' +
        '<label class="opt" title="Weld same-colour segment ends into one point so contours arrive chained. Off keeps every segment exactly as the file describes it."><input type="checkbox" id="pdf-join"> Join endpoints (weld)</label>' +
        '<label class="opt" title="Keep below half the SHORTEST segment in the file, otherwise a short segment welds its own ends into the neighbours and disappears.">Join distance (mm) <input type="number" id="pdf-join-tol" step="0.01" min="0.001" style="width:70px"></label>' +
        '<div class="modal-actions"><button class="btn" id="pdf-cancel">Cancel</button>' +
        '<button class="btn primary" id="pdf-ok">Import</button></div></div>';
      document.body.appendChild(modal);
      modal.querySelector('#pdf-cancel').addEventListener('click', closePdfImport);
      modal.querySelector('#pdf-ok').addEventListener('click', applyPdfImport);
    }
    const byColor = new Map();
    let imgCount = 0;
    for (const pr of prims) {
      if (pr.kind === 'note') continue;
      if (pr.kind === 'image') { imgCount++; continue; }   // pictures: no colour row
      const k = pr.color || '#000000';
      const e = byColor.get(k) || { count: 0, small: 0 };
      e.count++;
      const b = pdfPrimBox(pr);
      if (Math.max(b.w, b.h) < 5) e.small++;
      byColor.set(k, e);
    }
    const imgRow = document.getElementById('pdf-images');
    if (imgRow) {
      imgRow.style.display = imgCount ? '' : 'none';
      if (imgCount) {
        imgRow.textContent = imgCount + ' embedded picture' + (imgCount > 1 ? 's' : '') +
          ' import' + (imgCount > 1 ? '' : 's') + ' as reference image' + (imgCount > 1 ? 's' : '') +
          ' \u2014 double-click one to trace it';
      }
    }
    const box = document.getElementById('pdf-colors');
    box.innerHTML = '';
    for (const [hex, info] of [...byColor.entries()].sort((a, b) => b[1].count - a[1].count)) {
      // a colour made of very many tiny shapes is hatching, not geometry
      const hatch = info.count >= 500 && info.small / info.count > 0.6;
      const label = document.createElement('label');
      label.className = 'opt';
      label.innerHTML = '<input type="checkbox" data-color="' + hex + '"' + (hatch ? '' : ' checked') + '>' +
        ' <span style="display:inline-block;width:12px;height:12px;border:1px solid #888;background:' + hex + '"></span> ' +
        hex + ' \u00b7 ' + info.count + ' shapes' + (hatch ? ' \u00b7 <b>likely hatching</b>' : '');
      box.appendChild(label);
    }
    const textSel = document.getElementById('pdf-text-mode');
    if (textSel) textSel.value = 'text';   // every open starts from editable text
    // PDF layers (optional content): same visibility choice a viewer's layers
    // panel offers — AutoCAD exports carry construction layers the reference
    // view hides, and importing them all draws geometry nobody asked for.
    const layers = new Map();
    for (const pr of prims) {
      if (!pr.ocg) continue;
      const e = layers.get(pr.ocg) || { count: 0, off: !!pr.ocgOff };
      e.count++;
      layers.set(pr.ocg, e);
    }
    const lbox = document.getElementById('pdf-layers');
    if (lbox) {
      lbox.innerHTML = '';
      lbox.style.display = layers.size ? '' : 'none';
      if (layers.size) {
        const head = document.createElement('div');
        head.className = 'opt';
        head.textContent = 'PDF layers (optional content):';
        lbox.appendChild(head);
      }
      for (const [name, info] of layers) {
        const label = document.createElement('label');
        label.className = 'opt';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.dataset.layer = name;
        cb.checked = !info.off;
        label.appendChild(cb);
        label.appendChild(document.createTextNode(' ' + name + ' \u00b7 ' + info.count + ' shapes' + (info.off ? ' \u00b7 off in file' : '')));
        lbox.appendChild(label);
      }
    }
    const maxPage = importPageCount(prims);
    const pagesRow = document.getElementById('pdf-pages-row');
    const pagesInp = document.getElementById('pdf-pages');
    if (pagesRow) pagesRow.style.display = maxPage >= 2 ? '' : 'none';
    if (pagesInp) { pagesInp.value = ''; pagesInp.placeholder = 'all (1-' + maxPage + ', e.g. 1-2,4)'; }
    fillJoinDefaults('pdf');
    pendingPdf = prims;
    modal.classList.remove('hidden');
  }

  function closePdfImport() {
    const modal = document.getElementById('pdf-import-modal');
    if (modal) modal.classList.add('hidden');
    pendingPdf = null;
  }

  async function applyPdfImport() {
    const prims = pendingPdf;
    if (!prims) { closePdfImport(); return; }
    const pagesEl = document.getElementById('pdf-pages');
    const pages = parsePageSpec(pagesEl ? pagesEl.value : '', importPageCount(prims));
    if (pages && !pages.size) {
      toast('No pages match that selection (file has pages 1-' + importPageCount(prims) + ')');
      return;
    }
    closePdfImport();
    const keepLayers = new Set();
    document.querySelectorAll('#pdf-layers input[type=checkbox]').forEach(cb => {
      if (cb.checked) keepLayers.add(cb.dataset.layer);
    });
    const layered = prims.filter(pr => !pr.ocg || keepLayers.has(pr.ocg));
    const src = filterImportPages(layered, pages, 283.4646);
    const keep = new Set();
    document.querySelectorAll('#pdf-colors input[type=checkbox]').forEach(cb => {
      if (cb.checked) keep.add(cb.dataset.color);
    });
    const dropTinyEl = document.getElementById('pdf-drop-tiny');
    const dropTiny = !!(dropTinyEl && dropTinyEl.checked);
    const kept = src.filter(pr => {
      if (pr.kind === 'note') return true;
      // pictures answer to the page / layer / size filters only — colour does
      // not apply to a bitmap
      if (pr.kind === 'image') {
        const bw = Math.hypot(pr.u[0], pr.u[1]);
        const bh = Math.hypot(pr.v[0], pr.v[1]);
        if (!(bw > 0.001) || !(bh > 0.001)) return false;
        if (dropTiny && Math.max(bw, bh) < 2) return false;
        return true;
      }
      const b = pdfPrimBox(pr);
      // zero-size loops (no width or no height) and fully collapsed shapes are
      // junk whatever their colour — the same rule the Z leftovers use
      if (pr.closed && (b.w < 0.001 || b.h < 0.001)) return false;
      if (b.w < 0.001 && b.h < 0.001) return false;
      if (!keep.has(pr.color || '#000000')) return false;
      if (dropTiny) {
        if (Math.max(b.w, b.h) < 2) return false;
      }
      return true;
    });
    if (!kept.length) {
      toast('Everything was filtered out \u2014 nothing imported');
      return;
    }
    await importPrimsIntoDocument(kept, 25.4 / 72, 'PDF', {
      textMode: (document.getElementById('pdf-text-mode') || {}).value || 'text',
      flipY: true,
      avoidExisting: true,
      ...importJoinOpts('pdf')
    });
    toast('PDF: ' + kept.length + ' of ' + src.length + ' objects imported');
  }

  let pendingCdr = null;
  async function openCdrImport(prims, name) {
    pendingCdr = prims;
    const modal = await _H.ensureModal('cdr-import-modal');
    const nameEl = document.getElementById('cdr-imp-file');
    if (nameEl) nameEl.textContent = name || '';
    const maxPage = importPageCount(prims);
    const pagesRow = document.getElementById('cdr-pages-row');
    const pagesInp = document.getElementById('cdr-pages');
    if (pagesRow) pagesRow.style.display = maxPage >= 2 ? '' : 'none';
    if (pagesInp) { pagesInp.value = ''; pagesInp.placeholder = 'all (1-' + maxPage + ', e.g. 1-2,4)'; }
    fillJoinDefaults('cdr');
    if (modal) modal.classList.remove('hidden');
  }

  async function importCdrBuffer(buf, name) {
    let prims = [];
    try {
      prims = await parseCdr(new Uint8Array(buf));
    } catch (err) {
      prims = [];
    }
    prims = (prims || []).filter(pr => pr.kind === 'note' ||
      pr.nodes.every(nd => Number.isFinite(nd.p[0]) && Number.isFinite(nd.p[1])));
    if (!prims.length) {
      toast('No vector shapes found in that CDR (bitmaps are skipped)');
      return null;
    }
    openCdrImport(prims, name);
    return prims.length;
  }

  function wireCdrModal() {
    const cdrRun = document.getElementById('cdr-imp-run');
    if (cdrRun) cdrRun.addEventListener('click', async () => {
      const prims = pendingCdr;
      if (!prims || !prims.length) {
        const m = document.getElementById('cdr-import-modal');
        if (m) m.classList.add('hidden');
        pendingCdr = null;
        return;
      }
      const pagesEl = document.getElementById('cdr-pages');
      const pages = parsePageSpec(pagesEl ? pagesEl.value : '', importPageCount(prims));
      if (pages && !pages.size) {
        toast('No pages match that selection (file has pages 1-' + importPageCount(prims) + ')');
        return;
      }
      const modal = document.getElementById('cdr-import-modal');
      if (modal) modal.classList.add('hidden');
      pendingCdr = null;
      const sel = document.getElementById('cdr-text-mode');
      await importPrimsIntoDocument(filterImportPages(prims, pages, 100), 1, 'CDR', {
        textMode: sel ? sel.value : 'comment',
        flipY: true,
        avoidExisting: true,
        ...importJoinOpts('cdr')
      });
    });
    const cdrCancel = document.getElementById('cdr-imp-cancel');
    if (cdrCancel) cdrCancel.addEventListener('click', () => {
      const modal = document.getElementById('cdr-import-modal');
      if (modal) modal.classList.add('hidden');
      pendingCdr = null;
    });
  }
  function wireDxfModal() {
    const dxfRun = document.getElementById('dxf-imp-run');
    if (dxfRun) dxfRun.addEventListener('click', () => {
      const modal = document.getElementById('dxf-import-modal');
      if (modal) modal.classList.add('hidden');
      const text = pendingDxf;
      pendingDxf = null;
      if (text == null) return;
      try {
        importDxfText(text, importJoinOpts('dxf'));
      } catch (err) {
        toast('That DXF could not be read');
      }
    });
    const dxfCancel = document.getElementById('dxf-imp-cancel');
    if (dxfCancel) dxfCancel.addEventListener('click', () => {
      const modal = document.getElementById('dxf-import-modal');
      if (modal) modal.classList.add('hidden');
      pendingDxf = null;
    });
  }
  if (window.MiniKaryaModals) {
    window.MiniKaryaModals.onMount('cdr-import-modal', wireCdrModal);
    window.MiniKaryaModals.onMount('dxf-import-modal', wireDxfModal);
  }

  return {
    openDxfImport,
    importDxfText,
    parsePageSpec,
    importPageCount,
    filterImportPages,
    fillJoinDefaults,
    importJoinOpts,
    importPrimsIntoDocument,
    importPdfBuffer,
    openCdrImport,
    importCdrBuffer
  };
};

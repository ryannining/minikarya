// saved by MiniSketch (server disk) — id: artdeco-palmette-panel
// label: Palmette Panel
(() => {
  'use strict';
  const NS = window.MiniSketchTools;
  const ID = 'artdeco-palmette-panel';
  const el = (id) => document.getElementById(id);

  const rectPts = (cx, cy, w, h) => {
    const hw = w / 2, hh = h / 2;
    return [
      { x: cx - hw, y: cy - hh },
      { x: cx + hw, y: cy - hh },
      { x: cx + hw, y: cy + hh },
      { x: cx - hw, y: cy + hh }
    ];
  };

  function ringBBox(pts) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY };
  }

  function bboxHit(a, b) {
    return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
  }

  function normalizeRing(api, pts) {
    if (!pts || pts.length < 3) return null;
    const out = pts.map(p => ({ x: p.x, y: p.y }));
    const f = out[0], l = out[out.length - 1];
    if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-6) out.pop();
    if (out.length < 3) return null;
    if (api.signedAreaPts(out) < 0) out.reverse();
    return out;
  }

  function buildWingPolygon(side, idx, count, tileW, tileH, wingW, ribGap, curve, dropH) {
    const t = count > 1 ? idx / (count - 1) : 0;
    const startY = -tileH * (0.46 - t * 0.34);
    const tipX = side * tileW * (0.45 - t * 0.25);
    const tipY = tileH * (-0.06 + t * 0.32);

    const wStart = Math.max(1.2, wingW * 0.20);
    const wEnd = Math.max(2.0, wingW * (1.0 - t * 0.14));
    const ctrlX = side * tileW * (0.04 + 0.05 * (1 - t)) * curve;
    const ctrlY = startY + (tipY - startY) * (0.56 + 0.08 * curve);

    const steps = 22;
    const spine = [];
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const inv = 1 - u;
      spine.push({
        x: 2 * inv * u * ctrlX + u * u * tipX,
        y: inv * inv * startY + 2 * inv * u * ctrlY + u * u * tipY,
        u
      });
    }

    const leftPts = [];
    const rightPts = [];
    for (let i = 0; i < spine.length; i++) {
      const p = spine[i];
      const pPrev = spine[Math.max(0, i - 1)];
      const pNext = spine[Math.min(spine.length - 1, i + 1)];
      let tx = pNext.x - pPrev.x;
      let ty = pNext.y - pPrev.y;
      const len = Math.hypot(tx, ty) || 1;
      tx /= len;
      ty /= len;
      const nx = -ty;
      const ny = tx;

      const taper = Math.pow(p.u, 0.62);
      const r = 0.5 * (wStart + (wEnd - wStart) * taper);
      leftPts.push({ x: p.x + nx * r, y: p.y + ny * r });
      rightPts.push({ x: p.x - nx * r, y: p.y - ny * r });
    }

    // Ujung bulat pada tip sayap
    const tip = spine[spine.length - 1];
    const prev = spine[spine.length - 2];
    let tx = tip.x - prev.x;
    let ty = tip.y - prev.y;
    const tlen = Math.hypot(tx, ty) || 1;
    tx /= tlen;
    ty /= tlen;
    const nx = -ty;
    const ny = tx;
    const rTip = 0.5 * wEnd;

    const capPts = [];
    const capSegs = 12;
    for (let k = 1; k < capSegs; k++) {
      const ang = (Math.PI / 2) - (k / capSegs) * Math.PI;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      capPts.push({
        x: tip.x + (tx * cosA + nx * sinA) * rTip,
        y: tip.y + (ty * cosA + ny * sinA) * rTip
      });
    }

    const poly = [];
    for (let i = 0; i < leftPts.length; i++) poly.push(leftPts[i]);
    for (let i = 0; i < capPts.length; i++) poly.push(capPts[i]);
    for (let i = rightPts.length - 1; i >= 0; i--) poly.push(rightPts[i]);

    return poly;
  }

  function buildDropPolygon(tileW, tileH, wingW, dropH) {
    const topY = tileH * 0.14;
    const botY = Math.min(tileH * 0.49, topY + dropH);
    const h = Math.max(8, botY - topY);
    const maxR = Math.min(tileW * 0.14, Math.max(wingW * 0.58, h * 0.25));

    const steps = 16;
    const rightSide = [];
    const leftSide = [];
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const y = topY + u * h;
      let rx;
      if (u < 0.64) {
        const s = u / 0.64;
        rx = maxR * Math.pow(Math.sin(s * Math.PI * 0.5), 1.32);
      } else {
        const s = (u - 0.64) / 0.36;
        rx = maxR * Math.cos(s * Math.PI * 0.5);
      }
      if (i === 0 || i === steps) rx = 0;
      rightSide.push({ x: rx, y });
      if (i > 0 && i < steps) leftSide.push({ x: -rx, y });
    }

    const poly = [];
    for (let i = 0; i < rightSide.length; i++) poly.push(rightSide[i]);
    for (let i = leftSide.length - 1; i >= 0; i--) poly.push(leftSide[i]);
    return poly;
  }

  function buildMasterUnit(api, params) {
    const { tileW, tileH, pairs, wingW, ribGap, curve, dropH } = params;
    const rawShapes = [];

    for (let i = 0; i < pairs; i++) {
      const leftPoly = normalizeRing(api, buildWingPolygon(-1, i, pairs, tileW, tileH, wingW, ribGap, curve, dropH));
      const rightPoly = normalizeRing(api, buildWingPolygon(1, i, pairs, tileW, tileH, wingW, ribGap, curve, dropH));
      if (leftPoly) rawShapes.push(leftPoly);
      if (rightPoly) rawShapes.push(rightPoly);
    }

    const dropPoly = normalizeRing(api, buildDropPolygon(tileW, tileH, wingW, dropH));
    if (dropPoly) rawShapes.push(dropPoly);

    // Pastikan antar elemen di dalam 1 unit terpisah minimal sejauh ribGap
    // dengan mengecilkan setiap potongan setengah ribGap jika terjadi tumpang tindih
    const halfGap = Math.max(0.5, ribGap * 0.5);
    const safeShapes = [];
    for (const s of rawShapes) {
      const shrunk = api.offsetClosedChains([{ pts: s, closed: true }], -halfGap, {
        join: 'round',
        miterLimit: 2,
        arcTol: 0.15
      });
      if (shrunk && shrunk.length) {
        for (const c of shrunk) {
          const nr = normalizeRing(api, c.pts);
          if (nr && Math.abs(api.signedAreaPts(nr)) > 4) safeShapes.push(nr);
        }
      }
    }
    return safeShapes;
  }

  function ensureMinClearance(api, rings, minRib) {
    if (!rings.length) return [];
    // Union semua lubang terlebih dahulu agar jika ada yang terlalu dekat digabung bersih
    // atau terpisah dengan jarak tulangan minimal
    const half = Math.max(0.4, minRib * 0.5);
    const expanded = api.offsetClosedChains(
      rings.map(pts => ({ pts, closed: true })),
      half,
      { join: 'round', miterLimit: 2, arcTol: 0.2 }
    );
    if (!expanded || !expanded.length) return rings;

    const expRings = expanded
      .map(c => normalizeRing(api, c.pts))
      .filter(Boolean);
    if (!expRings.length) return rings;

    const merged = api.polyBoolOp('union', expRings, []);
    if (!merged || !merged.length) return rings;

    const restored = api.offsetClosedChains(
      merged.map(pts => ({ pts, closed: true })),
      -half,
      { join: 'round', miterLimit: 2, arcTol: 0.2 }
    );
    if (!restored || !restored.length) return rings;

    return restored
      .map(c => normalizeRing(api, c.pts))
      .filter(r => r && Math.abs(api.signedAreaPts(r)) > 6);
  }

  function removeIslandsFromRings(api, rings) {
    // Hanya boleh lubang, tidak boleh ada pulau di dalam lubang:
    // Buang ring apa pun yang titik interiornya berada di dalam ring lain
    const valid = rings.filter(r => r && r.length >= 3 && Math.abs(api.signedAreaPts(r)) > 4);
    const boxes = valid.map(r => ringBBox(r));
    const keep = [];
    for (let i = 0; i < valid.length; i++) {
      const probe = interiorProbe(valid[i]);
      let isInsideAnother = false;
      for (let j = 0; j < valid.length; j++) {
        if (i === j) continue;
        if (!bboxHit(boxes[i], boxes[j])) continue;
        if (Math.abs(api.signedAreaPts(valid[j])) <= Math.abs(api.signedAreaPts(valid[i]))) continue;
        if (api.pointInPoly(probe, valid[j])) {
          isInsideAnother = true;
          break;
        }
      }
      if (!isInsideAnother) keep.push(valid[i]);
    }
    return keep;
  }

  MiniSketchTools.register({
    id: ID,
    label: 'Palmette Panel',
    title: 'Panel Art Deco Palmette siap cutting',
    version: '1.0.0',
    author: 'AI Builder',
    category: 'Signage & Art',
    description: 'Membuat panel ACP/laser/CNC bermotif Art Deco Palmette terpisah tanpa pulau di dalam lubang.',
    icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="1.5" y="1.5" width="13" height="13" rx="1"/><path d="M8 3.5c-1.5 2.5-3 4-4.5 5M8 3.5c1.5 2.5 3 4 4.5 5M8 6.5c-1.2 2-2.4 3.2-3.6 4M8 6.5c1.2 2 2.4 3.2 3.6 4M8 10.5l-1 1.5 1 1.5 1-1.5z"/></svg>',
    modalId: ID + '-modal',
    guide: {
      en: {
        main: 'Select a closed container shape or leave empty to auto-create a W×H outer frame. Output is cropped to W×H minus margin, hole-only (no nested islands), cut #000000.'
      },
      id: {
        main: 'Pilih objek wadah tertutup atau kosongkan untuk membuat frame luar W×H otomatis. Pola dipotong bersih sebatas W×H dikurangi margin tanpa pulau di dalam lubang (#000000).'
      }
    },
    modal: `
      <div id="${ID}-modal" class="modal hidden">
        <div class="modal-box wide-cols">
          <h3>Art Deco Palmette Panel</h3>
          <div class="modal-cols">
            <div class="opt-col">
              <label class="opt">Width Area (mm) <input type="number" id="adp-w" value="1220" min="50" step="10"></label>
              <label class="opt">Height Area (mm) <input type="number" id="adp-h" value="2440" min="50" step="10"></label>
              <label class="opt">Outer Margin (mm) <input type="number" id="adp-margin" value="20" min="0" step="1"></label>
              <label class="opt">Lebar Unit Motif (mm) <input type="number" id="adp-tw" value="180" min="30" step="5"></label>
              <label class="opt">Tinggi Unit Motif (mm) <input type="number" id="adp-th" value="240" min="40" step="5"></label>
              <label class="opt">Jumlah Pasang Sayap <input type="number" id="adp-pairs" value="4" min="2" max="7" step="1"></label>
              <label class="opt">Lebar Lubang Sayap (mm) <input type="number" id="adp-wingw" value="15" min="3" step="0.5"></label>
              <label class="opt">Jarak Tulangan Min (mm) <input type="number" id="adp-ribgap" value="10" min="3" step="0.5"></label>
              <label class="opt">Kelengkungan Sayap <input type="number" id="adp-curve" value="1.15" min="0.4" max="2.0" step="0.05"></label>
              <label class="opt">Tinggi Tetesan Tengah (mm) <input type="number" id="adp-droph" value="58" min="15" step="2"></label>
            </div>
            <div class="cnc-status" data-guide="main">
              Pilih objek wadah tertutup atau kosongkan untuk membuat frame luar W×H otomatis. Pola dipotong bersih sebatas W×H dikurangi margin tanpa pulau di dalam lubang (#000000).
            </div>
          </div>
          <div class="modal-actions">
            <button class="btn" id="${ID}-cancel">Batal</button>
            <button class="btn primary" id="${ID}-ok">Buat Panel</button>
          </div>
        </div>
      </div>
    `,
    open(api, params) {
      if (params) {
        if (params.w != null) el('adp-w').value = params.w;
        if (params.h != null) el('adp-h').value = params.h;
        if (params.margin != null) el('adp-margin').value = params.margin;
        if (params.tileW != null) el('adp-tw').value = params.tileW;
        if (params.tileH != null) el('adp-th').value = params.tileH;
        if (params.pairs != null) el('adp-pairs').value = params.pairs;
        if (params.wingW != null) el('adp-wingw').value = params.wingW;
        if (params.ribGap != null) el('adp-ribgap').value = params.ribGap;
        if (params.curve != null) el('adp-curve').value = params.curve;
        if (params.dropH != null) el('adp-droph').value = params.dropH;
      }
      const ok = el(ID + '-ok');
      if (ok) ok.focus();
    },
    apply(api) {
      const w = +el('adp-w').value;
      const h = +el('adp-h').value;
      const margin = +el('adp-margin').value;
      const tileW = +el('adp-tw').value;
      const tileH = +el('adp-th').value;
      const pairs = Math.round(+el('adp-pairs').value);
      const wingW = +el('adp-wingw').value;
      const ribGap = +el('adp-ribgap').value;
      const curve = +el('adp-curve').value;
      const dropH = +el('adp-droph').value;

      if (!(w >= 50 && h >= 50)) {
        api.toast('Ukuran Width dan Height minimal 50 mm');
        return;
      }
      if (!(margin >= 0 && margin * 2 < Math.min(w, h) - 10)) {
        api.toast('Outer margin terlalu besar untuk ukuran area');
        return;
      }
      if (!(tileW >= 30 && tileH >= 40 && pairs >= 2 && pairs <= 7)) {
        api.toast('Parameter unit motif tidak valid');
        return;
      }
      if (!(wingW >= 3 && ribGap >= 3 && dropH >= 15)) {
        api.toast('Lebar sayap, jarak tulangan, atau tinggi tetesan terlalu kecil');
        return;
      }

      NS.close(ID);

      const selEnts = api.selectedEntities();
      const prev = selEnts.find(e => e.type === 'art' && e.gen && e.gen.kind === ID);
      const nonGenSel = selEnts.filter(e => e !== prev && api.colorOf(e) !== '#00ff00');
      const sb = !prev ? api.selectionBounds() : null;

      let containerRings = [];
      let createOuterFrame = true;
      let workBox = null;

      if (!prev && (nonGenSel.length > 0 || sb)) {
        // Mode wadah terpilih
        createOuterFrame = false;
        if (nonGenSel.length > 0) {
          const baked = api.bakeContours(nonGenSel, { joinTol: api.settings.joinTol || 0.1 });
          const closedConts = ((baked && baked.contours) || []).filter(
            c => c && Array.isArray(c.pts) && c.pts.length >= 3 &&
              (c.closed || Math.hypot(c.pts[0].x - c.pts[c.pts.length - 1].x, c.pts[0].y - c.pts[c.pts.length - 1].y) < 0.5)
          );
          if (!closedConts.length) {
            api.toast('Objek wadah yang dipilih tidak membentuk kurva tertutup');
            return;
          }
          containerRings = closedConts.map(c => normalizeRing(api, c.pts)).filter(Boolean);
          if (!containerRings.length) {
            api.toast('Gagal memproses kontur wadah terpilih');
            return;
          }
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const r of containerRings) {
            const b = ringBBox(r);
            if (b.minX < minX) minX = b.minX;
            if (b.minY < minY) minY = b.minY;
            if (b.maxX > maxX) maxX = b.maxX;
            if (b.maxY > maxY) maxY = b.maxY;
          }
          workBox = { minX, minY, maxX, maxY };
        } else if (sb) {
          const cx = (sb.minX + sb.maxX) / 2;
          const cy = (sb.minY + sb.maxY) / 2;
          const sw = sb.maxX - sb.minX;
          const sh = sb.maxY - sb.minY;
          if (!(sw >= 20 && sh >= 20)) {
            api.toast('Area seleksi wadah terlalu kecil');
            return;
          }
          const r = normalizeRing(api, rectPts(cx, cy, sw, sh));
          containerRings = [r];
          workBox = { minX: sb.minX, minY: sb.minY, maxX: sb.maxX, maxY: sb.maxY };
        }
      } else {
        // Mode panel mandiri W x H
        let center = api.s2w(api.getW() / 2, api.getH() / 2);
        if (prev) {
          const pw = api.P(prev.pw);
          const ph = api.P(prev.ph);
          if (pw && ph) {
            center = { x: (pw.x + ph.x) / 2, y: (pw.y + ph.y) / 2 };
          } else {
            const pb = api.entityBounds(prev.id);
            if (pb) center = { x: (pb.minX + pb.maxX) / 2, y: (pb.minY + pb.maxY) / 2 };
          }
        }
        const outerRect = normalizeRing(api, rectPts(center.x, center.y, w, h));
        containerRings = [outerRect];
        workBox = ringBBox(outerRect);
      }

      // Hitung area potong dalam (wadah dikurangi outer margin)
      let clipRings = containerRings;
      if (margin > 0) {
        const inset = api.offsetClosedChains(
          containerRings.map(pts => ({ pts, closed: true })),
          -margin,
          { join: 'miter', miterLimit: 2.5, arcTol: 0.2 }
        );
        if (!inset || !inset.length) {
          api.toast('Margin terlalu besar sehingga area dalam habis');
          return;
        }
        clipRings = inset.map(c => normalizeRing(api, c.pts)).filter(Boolean);
        if (!clipRings.length) {
          api.toast('Area dalam setelah margin kosong');
          return;
        }
      }

      let clipMinX = Infinity, clipMinY = Infinity, clipMaxX = -Infinity, clipMaxY = -Infinity;
      for (const r of clipRings) {
        const b = ringBBox(r);
        if (b.minX < clipMinX) clipMinX = b.minX;
        if (b.minY < clipMinY) clipMinY = b.minY;
        if (b.maxX > clipMaxX) clipMaxX = b.maxX;
        if (b.maxY > clipMaxY) clipMaxY = b.maxY;
      }
      const clipBox = { minX: clipMinX, minY: clipMinY, maxX: clipMaxX, maxY: clipMaxY };
      const clipCx = (clipMinX + clipMaxX) / 2;
      const clipCy = (clipMinY + clipMaxY) / 2;

      // Bangun master unit palmette dengan jarak antar sayap & tetesan yang terpisah
      const masterShapes = buildMasterUnit(api, {
        tileW, tileH, pairs, wingW, ribGap, curve, dropH
      });
      if (!masterShapes.length) {
        api.toast('Parameter menghasilkan geometri lubang terlalu tipis');
        return;
      }

      // Penataan grid staggered (selang-seling 50%) melewati batas area agar penuh saat di-crop
      const stepX = tileW + ribGap;
      const stepY = tileH * 0.64 + ribGap * 0.7;

      const spanW = (clipMaxX - clipMinX) + tileW * 2.5;
      const spanH = (clipMaxY - clipMinY) + tileH * 2.5;

      let cols = Math.max(1, Math.ceil(spanW / stepX) + 1);
      let rows = Math.max(1, Math.ceil(spanH / stepY) + 1);
      if (cols % 2 === 0) cols += 1;
      if (rows % 2 === 0) rows += 1;

      const startX = clipCx - ((cols - 1) * stepX) / 2;
      const startY = clipCy - ((rows - 1) * stepY) / 2;

      const rawCutHoles = [];
      for (let r = 0; r < rows; r++) {
        const py = startY + r * stepY;
        const rowShift = (r % 2 !== 0) ? stepX * 0.5 : 0;
        for (let c = 0; c < cols; c++) {
          const px = startX + c * stepX + rowShift;
          const unitBox = {
            minX: px - tileW * 0.6,
            minY: py - tileH * 0.6,
            maxX: px + tileW * 0.6,
            maxY: py + tileH * 0.6
          };
          if (!bboxHit(unitBox, clipBox)) continue;

          for (const shape of masterShapes) {
            const worldPoly = shape.map(pt => ({ x: pt.x + px, y: pt.y + py }));
            const sBox = ringBBox(worldPoly);
            if (!bboxHit(sBox, clipBox)) continue;

            // Potong setiap lubang terhadap batas area dalam (W x H - margin)
            const clipped = api.polyBoolOp('intersection', [worldPoly], clipRings);
            if (clipped && clipped.length) {
              for (const cr of clipped) {
                const nr = normalizeRing(api, cr);
                if (nr && Math.abs(api.signedAreaPts(nr)) > 4) {
                  rawCutHoles.push(nr);
                }
              }
            }
          }
        }
      }

      if (!rawCutHoles.length) {
        api.toast('Tidak ada lubang motif yang masuk ke dalam area potong');
        return;
      }

      // Pastikan seluruh lubang saling terpisah minimal sejauh ribGap dan tidak bertumpuk
      const spacedHoles = ensureMinClearance(api, rawCutHoles, ribGap);
      // Hapus pulau apa pun di dalam lubang agar murni lubang saja
      const finalHoles = removeIslandsFromRings(api, spacedHoles);

      if (!finalHoles.length) {
        api.toast('Hasil lubang kosong setelah validasi tulangan');
        return;
      }

      api.pushHistory();
      if (prev) api.removeEntity(prev.id);

      const madeIds = [];
      if (createOuterFrame) {
        const frameId = api.addPanelEntity(containerRings[0], '#000000');
        if (frameId) madeIds.push(frameId);
      }

      for (const hole of finalHoles) {
        const id = api.addPanelEntity(hole, '#000000');
        if (id) madeIds.push(id);
      }

      api.commit();
      if (!madeIds.length) return;

      api.ui.selection = madeIds.map(id => ({ kind: 'entity', id }));
      api.cmdGroupSelection({ noHistory: true });

      const wrap = api.ui.selection.length === 1 ? api.state.entities[api.ui.selection[0].id] : null;
      if (wrap && wrap.type === 'art') {
        wrap.gen = {
          kind: ID,
          params: { w, h, margin, tileW, tileH, pairs, wingW, ribGap, curve, dropH }
        };
        wrap.name = 'Palmette Panel ' + api.fmt(w) + 'x' + api.fmt(h);
        api.commit();
      }

      api.toast('Panel Palmette berhasil dibuat (' + finalHoles.length + ' lubang)');
    }
  });
})();

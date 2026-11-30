// saved by MiniSketch (server disk) — id: palmette-cut-panel
// label: Palmette Panel
(() => {
  'use strict';
  const NS = window.MiniSketchTools;
  const ID = 'palmette-cut-panel';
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

  const ensureCCW = (pts) => {
    if (!pts || pts.length < 3) return [];
    const copy = pts.map(p => ({ x: p.x, y: p.y }));
    if (signedAreaPts(copy) < 0) copy.reverse();
    return copy;
  };

  const cubicPt = (p0, p1, p2, p3, t) => {
    const u = 1 - t;
    const tt = t * t, uu = u * u;
    const uuu = uu * u, ttt = tt * t;
    return {
      x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
      y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y
    };
  };

  function buildTeardropLobe(p0, p1, p2, p3, maxRadius, steps) {
    const spine = [];
    for (let i = 0; i <= steps; i++) {
      spine.push(cubicPt(p0, p1, p2, p3, i / steps));
    }

    const cum = [0];
    for (let i = 1; i <= steps; i++) {
      cum.push(cum[i - 1] + Math.hypot(spine[i].x - spine[i - 1].x, spine[i].y - spine[i - 1].y));
    }
    const totalLen = Math.max(1e-4, cum[steps]);

    // Berhenti sejauh maxRadius sebelum akhir spine agar ujung setengah lingkaran (cap) pas di panjang target
    const tipDist = Math.max(totalLen * 0.65, totalLen - maxRadius);
    let tipIdx = steps;
    for (let i = 1; i <= steps; i++) {
      if (cum[i] >= tipDist) {
        tipIdx = i;
        break;
      }
    }

    const leftPts = [];
    const rightPts = [];

    for (let i = 1; i <= tipIdx; i++) {
      const s = Math.min(1, cum[i] / tipDist);
      const p = spine[i];
      const pPrev = spine[Math.max(0, i - 1)];
      const pNext = spine[Math.min(steps, i + 1)];
      const dx = pNext.x - pPrev.x;
      const dy = pNext.y - pPrev.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;

      // Pangkal sangat ramping dan melengkung mulus ke badan kelopak yang tebal & penuh di ujung
      const r = maxRadius * Math.pow(s, 0.78);

      leftPts.push({ x: p.x + nx * r, y: p.y + ny * r });
      rightPts.push({ x: p.x - nx * r, y: p.y - ny * r });
    }

    const tipCenter = spine[tipIdx];
    const prevCenter = spine[Math.max(0, tipIdx - 1)];
    const tangAngle = Math.atan2(tipCenter.y - prevCenter.y, tipCenter.x - prevCenter.x);

    // Busur setengah lingkaran penuh (180 derajat) dari sisi kiri ke sisi kanan
    const capPts = [];
    const capSegs = 12;
    for (let k = 1; k < capSegs; k++) {
      const ang = tangAngle + Math.PI * 0.5 - (Math.PI * k) / capSegs;
      capPts.push({
        x: tipCenter.x + Math.cos(ang) * maxRadius,
        y: tipCenter.y + Math.sin(ang) * maxRadius
      });
    }

    return ensureCCW([
      spine[0],
      ...leftPts,
      ...capPts,
      ...rightPts.reverse()
    ]);
  }

  function buildBottomBud(cx, topY, botY, maxR) {
    // Kuncup tengah bawah: puncak lancip, sisi atas melengkung masuk, perut membulat penuh, ujung bawah lancip
    const len = botY - topY;
    const bulgeY = topY + len * 0.62;
    const rightSide = [
      { x: cx, y: topY },
      cubicPt({ x: cx, y: topY }, { x: cx + maxR * 0.14, y: topY + len * 0.24 }, { x: cx + maxR * 0.88, y: topY + len * 0.42 }, { x: cx + maxR, y: bulgeY }, 0.25),
      cubicPt({ x: cx, y: topY }, { x: cx + maxR * 0.14, y: topY + len * 0.24 }, { x: cx + maxR * 0.88, y: topY + len * 0.42 }, { x: cx + maxR, y: bulgeY }, 0.50),
      cubicPt({ x: cx, y: topY }, { x: cx + maxR * 0.14, y: topY + len * 0.24 }, { x: cx + maxR * 0.88, y: topY + len * 0.42 }, { x: cx + maxR, y: bulgeY }, 0.75),
      { x: cx + maxR, y: bulgeY },
      cubicPt({ x: cx + maxR, y: bulgeY }, { x: cx + maxR * 1.04, y: bulgeY + len * 0.18 }, { x: cx + maxR * 0.55, y: botY - len * 0.08 }, { x: cx, y: botY }, 0.33),
      cubicPt({ x: cx + maxR, y: bulgeY }, { x: cx + maxR * 1.04, y: bulgeY + len * 0.18 }, { x: cx + maxR * 0.55, y: botY - len * 0.08 }, { x: cx, y: botY }, 0.67),
      { x: cx, y: botY }
    ];

    const leftSide = [];
    for (let i = rightSide.length - 2; i >= 1; i--) {
      leftSide.push({ x: 2 * cx - rightSide[i].x, y: rightSide[i].y });
    }

    return ensureCCW([...rightSide, ...leftSide]);
  }

  function buildMotifRings(cx, cy, w, h, webGap) {
    const rings = [];
    const halfW = w * 0.5;
    const halfH = h * 0.5;
    const topY = cy - halfH;
    const botY = cy + halfH;

    // Faktor penyusutan jari-jari daun berdasarkan lebar jembatan material (gap)
    const rScale = Math.max(0.55, Math.min(1.15, 1 - (webGap - 14) / Math.max(120, w)));
    const centerHalfGap = Math.max(webGap * 0.42, w * 0.022);

    // 1. Kuncup tengah bawah (lancip atas-bawah, perut membulat)
    const budTopY = topY + h * 0.61;
    const budBotY = botY;
    const budMaxR = Math.max(4, w * 0.105 * rScale);
    rings.push(buildBottomBud(cx, budTopY, budBotY, budMaxR));

    // 2. Empat pasang kelopak melengkung berjenjang (dari terluar atas ke terdalam bawah)
    // Susunan sesuai referensi: pangkal lancip bertumpuk vertikal di sumbu tengah,
    // badan kelopak melebar penuh dan membulat di ujung luar.
    const branches = [
      // Kelopak 1 (paling atas & paling lebar membentang ke samping)
      {
        p0: { x: centerHalfGap, y: topY + h * 0.00 },
        p1: { x: halfW * 0.10, y: topY + h * 0.17 },
        p2: { x: halfW * 0.48, y: topY + h * 0.30 },
        p3: { x: halfW * 0.99, y: topY + h * 0.43 },
        r: w * 0.068 * rScale
      },
      // Kelopak 2
      {
        p0: { x: centerHalfGap, y: topY + h * 0.16 },
        p1: { x: halfW * 0.09, y: topY + h * 0.33 },
        p2: { x: halfW * 0.44, y: topY + h * 0.47 },
        p3: { x: halfW * 0.90, y: topY + h * 0.58 },
        r: w * 0.066 * rScale
      },
      // Kelopak 3
      {
        p0: { x: centerHalfGap, y: topY + h * 0.32 },
        p1: { x: halfW * 0.08, y: topY + h * 0.48 },
        p2: { x: halfW * 0.36, y: topY + h * 0.61 },
        p3: { x: halfW * 0.72, y: topY + h * 0.71 },
        r: w * 0.062 * rScale
      },
      // Kelopak 4 (paling bawah & pendek memeluk kuncup tengah)
      {
        p0: { x: centerHalfGap, y: topY + h * 0.49 },
        p1: { x: halfW * 0.06, y: topY + h * 0.62 },
        p2: { x: halfW * 0.24, y: topY + h * 0.73 },
        p3: { x: halfW * 0.48, y: topY + h * 0.81 },
        r: w * 0.056 * rScale
      }
    ];

    for (const side of [-1, 1]) {
      for (const b of branches) {
        const p0 = { x: cx + side * b.p0.x, y: b.p0.y };
        const p1 = { x: cx + side * b.p1.x, y: b.p1.y };
        const p2 = { x: cx + side * b.p2.x, y: b.p2.y };
        const p3 = { x: cx + side * b.p3.x, y: b.p3.y };
        const lobePoly = buildTeardropLobe(p0, p1, p2, p3, Math.max(2.5, b.r), 24);
        if (lobePoly.length >= 4) rings.push(lobePoly);
      }
    }

    return rings;
  }

  MiniSketchTools.register({
    id: ID,
    label: 'Palmette Panel',
    title: 'Panel Ornamen Palmette Siap Cutting',
    version: '1.2.0',
    author: 'AI Builder',
    category: 'Signage & Art',
    description: 'Membuat panel motif palmette siap laser/CNC cutting dengan wadah otomatis/seleksi, outer margin, dan crop presisi tanpa pulau mengambang.',
    icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2" width="12" height="12" rx="1"/><path d="M8 4v8M8 5c-2.5 1-3.5 3-3.5 5M8 5c2.5 1 3.5 3 3.5 5"/></svg>',
    modalId: ID + '-modal',
    modal: `<div id="${ID}-modal" class="modal hidden">
      <div class="modal-box wide-cols">
        <h3>Panel Ornamen Palmette (Cutting)</h3>
        <div class="modal-cols">
          <div class="opt-col">
            <label class="opt">Width Area (mm) <input type="number" id="pm-w" value="1220" min="50" step="1"></label>
            <label class="opt">Height Area (mm) <input type="number" id="pm-h" value="2440" min="50" step="1"></label>
            <label class="opt">Outer Margin (mm) <input type="number" id="pm-margin" value="20" min="0" step="1"></label>
            <label class="opt">Lebar Motif (mm) <input type="number" id="pm-mw" value="220" min="40" step="1"></label>
            <label class="opt">Tinggi Motif (mm) <input type="number" id="pm-mh" value="280" min="40" step="1"></label>
            <label class="opt">Jarak Antar Motif (mm) <input type="number" id="pm-gap" value="16" min="4" step="1"></label>
          </div>
          <div class="cnc-status" data-guide="main">
            <b>Mode Cutting (#000000)</b><br>
            • Jika ada objek terseleksi: otomatis dipakai sebagai wadah panel.<br>
            • Jika kosong: membuat kotak frame luar W × H.<br>
            • Area motif di-crop presisi ke <code>Wadah - Outer Margin</code> dan disusun penuh melewati tepi sebelum dipotong.<br>
            • Hanya lubang tembus (tanpa pulau di dalam lubang).
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn" id="${ID}-cancel">Batal</button>
          <button class="btn primary" id="${ID}-ok">Buat Panel</button>
        </div>
      </div>
    </div>`,
    open(api, params) {
      if (params) {
        if (params.w != null) el('pm-w').value = params.w;
        if (params.h != null) el('pm-h').value = params.h;
        if (params.margin != null) el('pm-margin').value = params.margin;
        if (params.mw != null) el('pm-mw').value = params.mw;
        if (params.mh != null) el('pm-mh').value = params.mh;
        if (params.gap != null) el('pm-gap').value = params.gap;
      }
      const ok = el(ID + '-ok');
      if (ok) ok.focus();
    },
    apply(api) {
      const w = +el('pm-w').value;
      const h = +el('pm-h').value;
      const margin = +el('pm-margin').value;
      const mw = +el('pm-mw').value;
      const mh = +el('pm-mh').value;
      const gap = +el('pm-gap').value;

      if (!(w >= 50 && h >= 50)) { api.toast('Ukuran area minimal 50 x 50 mm'); return; }
      if (!(margin >= 0)) { api.toast('Outer margin tidak valid'); return; }
      if (!(mw >= 40 && mh >= 40)) { api.toast('Ukuran motif minimal 40 x 40 mm'); return; }
      if (!(gap >= 4)) { api.toast('Jarak antar motif minimal 4 mm'); return; }

      NS.close(ID);

      const selEnts = api.selectedEntities();
      const prev = selEnts.find(e => e.type === 'art' && e.gen && e.gen.kind === ID);
      const nonPrevSel = selEnts.filter(e => !prev || e.id !== prev.id);
      const sb = nonPrevSel.length ? api.boundsOf(nonPrevSel.map(e => e.id)) : (!prev ? api.selectionBounds() : null);

      let outerRings = [];
      let useCustomContainer = false;

      if (nonPrevSel.length > 0 || sb) {
        useCustomContainer = true;
        const geomSel = nonPrevSel.filter(e => api.colorOf(e) !== '#00ff00');
        if (geomSel.length > 0) {
          const baked = api.bakeContours(geomSel, { joinTol: 0.2 });
          for (const ct of (baked && baked.contours) || []) {
            if (ct && ct.pts && ct.pts.length >= 3) {
              const isClosed = ct.closed || Math.hypot(ct.pts[0].x - ct.pts[ct.pts.length - 1].x, ct.pts[0].y - ct.pts[ct.pts.length - 1].y) < 0.5;
              if (isClosed) outerRings.push(ensureCCW(ct.pts));
            }
          }
        }
        if (outerRings.length === 0) {
          if (sb) {
            const cx = (sb.minX + sb.maxX) / 2;
            const cy = (sb.minY + sb.maxY) / 2;
            outerRings = [ensureCCW(rectPts(cx, cy, sb.maxX - sb.minX, sb.maxY - sb.minY))];
          } else {
            api.toast('Objek wadah tidak valid atau bukan kurva tertutup');
            return;
          }
        }
      } else {
        let center = api.s2w(api.getW() / 2, api.getH() / 2);
        if (prev) {
          const pw = api.P(prev.pw), ph = api.P(prev.ph);
          if (pw && ph) center = { x: (pw.x + ph.x) / 2, y: (pw.y + ph.y) / 2 };
        }
        outerRings = [ensureCCW(rectPts(center.x, center.y, w, h))];
      }

      let clipRings = outerRings;
      if (margin > 0) {
        const inset = api.offsetClosedChains(
          outerRings.map(pts => ({ pts, closed: true })),
          -margin,
          { join: 'miter', miterLimit: 2, arcTol: 0.1 }
        );
        clipRings = (inset || [])
          .filter(c => c && c.pts && c.pts.length >= 3)
          .map(c => ensureCCW(c.pts));
      }

      if (!clipRings.length) {
        api.toast('Outer margin terlalu besar sehingga area dalam habis');
        return;
      }

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const ring of clipRings) {
        for (const p of ring) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }

      const workW = maxX - minX;
      const workH = maxY - minY;
      if (!(workW > 2 && workH > 2)) {
        api.toast('Area potong terlalu kecil');
        return;
      }

      // Tata motif staggered rapat sehingga kuncup baris atas menyelip di antara bahu motif baris bawah
      const stepX = mw + gap * 1.1;
      const stepY = mh * 0.50 + gap * 0.55;
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;

      const halfCols = Math.ceil((workW / 2 + mw) / stepX) + 1;
      const halfRows = Math.ceil((workH / 2 + mh) / stepY) + 1;

      const clippedHoles = [];

      for (let r = -halfRows; r <= halfRows; r++) {
        const py = centerY + r * stepY;
        const rowShift = (Math.abs(r) % 2 === 1) ? stepX * 0.5 : 0;
        for (let c = -halfCols; c <= halfCols; c++) {
          const px = centerX + c * stepX + rowShift;

          if (px + mw * 0.6 < minX || px - mw * 0.6 > maxX || py + mh * 0.6 < minY || py - mh * 0.6 > maxY) {
            continue;
          }

          const lobes = buildMotifRings(px, py, mw, mh, gap);
          for (const lobe of lobes) {
            if (lobe.length < 3) continue;
            const res = api.polyBoolOp('intersection', [lobe], clipRings);
            if (res && res.length) {
              for (const ring of res) {
                if (ring && ring.length >= 3 && Math.abs(api.signedAreaPts(ring)) > 1.5) {
                  clippedHoles.push(ensureCCW(ring));
                }
              }
            }
          }
        }
      }

      if (!clippedHoles.length) {
        api.toast('Tidak ada lubang motif yang masuk di dalam area potong');
        return;
      }

      // Pastikan tidak ada pulau di dalam lubang (hanya ambil kontur positif)
      const mergedHoles = api.polyBoolOp('union', clippedHoles, []);
      const pureHoles = (mergedHoles || []).filter(ring => ring && ring.length >= 3 && api.signedAreaPts(ring) > 1.5);

      api.pushHistory();
      if (prev) api.removeEntity(prev.id);

      const madeIds = [];
      if (!useCustomContainer) {
        for (const outRing of outerRings) {
          const id = api.addPanelEntity(outRing, '#000000');
          if (id) madeIds.push(id);
        }
      }

      for (const holeRing of pureHoles) {
        const id = api.addPanelEntity(holeRing, '#000000');
        if (id) madeIds.push(id);
      }

      api.commit();
      if (!madeIds.length) return;

      api.ui.selection = madeIds.map(id => ({ kind: 'entity', id }));
      api.cmdGroupSelection({ noHistory: true });
      const wrap = api.ui.selection.length === 1 ? api.state.entities[api.ui.selection[0].id] : null;
      if (wrap && wrap.type === 'art') {
        wrap.gen = { kind: ID, params: { w, h, margin, mw, mh, gap } };
        wrap.name = 'Palmette Panel ' + api.fmt(w) + 'x' + api.fmt(h);
        api.commit();
      }

      api.toast('Panel cutting berhasil dibuat (' + pureHoles.length + ' lubang)');
    }
  });
})();

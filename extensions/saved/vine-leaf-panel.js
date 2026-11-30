// saved by MiniSketch (server disk) — id: vine-leaf-panel
// label: Sulur Daun
(() => {
  'use strict';
  const NS = window.MiniSketchTools;
  const ID = 'vine-leaf-panel';
  const el = (id) => document.getElementById(id);

  function buildLeafPolygon(api, bx, by, angle, length, width, bend, asymmetry, segs) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const toWorld = (lx, ly) => ({ x: bx + lx * cos - ly * sin, y: by + lx * sin + ly * cos });
    const tipY = -bend * length * 0.38;
    const s0 = { x: 0, y: 0 };
    const s1 = { x: length * 0.35, y: -bend * length * 0.06 };
    const s2 = { x: length * 0.72, y: -bend * length * 0.22 };
    const s3 = { x: length, y: tipY };
    const leftSide = [], rightSide = [];
    const halfW = width * 0.5;
    const wLeft = halfW * (1 + asymmetry * 0.28);
    const wRight = halfW * (1 - asymmetry * 0.28);
    for (let i = 1; i < segs; i++) {
      const t = i / segs;
      const dt = 0.005;
      const p = api.cubicPt(s0, s1, s2, s3, t);
      const pNext = api.cubicPt(s0, s1, s2, s3, Math.min(1, t + dt));
      const tx = pNext.x - p.x, ty = pNext.y - p.y;
      const tLen = Math.hypot(tx, ty) || 1;
      const nx = -ty / tLen, ny = tx / tLen;
      const profile = Math.sin(Math.pow(t, 0.72) * Math.PI) * (1 - 0.18 * t);
      leftSide.push(toWorld(p.x + nx * wLeft * profile, p.y + ny * wLeft * profile));
      rightSide.push(toWorld(p.x - nx * wRight * profile, p.y - ny * wRight * profile));
    }
    const pts = [toWorld(s0.x, s0.y)];
    for (let i = 0; i < leftSide.length; i++) pts.push(leftSide[i]);
    pts.push(toWorld(s3.x, s3.y));
    for (let i = rightSide.length - 1; i >= 0; i--) pts.push(rightSide[i]);
    return api.ensureCCW(pts);
  }

  function buildTeardropPolygon(api, bx, by, angle, length, width, segs) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const toWorld = (lx, ly) => ({ x: bx + lx * cos - ly * sin, y: by + lx * sin + ly * cos });
    const pts = [];
    const halfW = width * 0.5;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const t = (1 - Math.cos(a)) * 0.5;
      const r = Math.sin(Math.pow(t, 0.65) * Math.PI) * halfW;
      pts.push(toWorld(t * length, Math.sin(a) * r));
    }
    return api.ensureCCW(pts);
  }

  function leafEnvelopeCircles(bx, by, angle, length, width, bend) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const toW = (lx, ly) => ({ x: bx + lx * cos - ly * sin, y: by + lx * sin + ly * cos });
    const samples = [
      { t: 0.14, r: width * 0.24 },
      { t: 0.34, r: width * 0.48 },
      { t: 0.56, r: width * 0.43 },
      { t: 0.76, r: width * 0.27 },
      { t: 0.91, r: width * 0.12 }
    ];
    return samples.map((s) => {
      const ly = -bend * length * 0.38 * (s.t * s.t);
      const p = toW(s.t * length, ly);
      return { x: p.x, y: p.y, r: Math.max(1.5, s.r) };
    });
  }

  function teardropEnvelopeCircles(bx, by, angle, length, width) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const toW = (lx, ly) => ({ x: bx + lx * cos - ly * sin, y: by + lx * sin + ly * cos });
    return [
      { ...toW(length * 0.32, 0), r: Math.max(1.5, width * 0.45) },
      { ...toW(length * 0.68, 0), r: Math.max(1.2, width * 0.30) }
    ];
  }

  function generateVineLeaves(api, workBBox, opts) {
    const { leafLen, leafWidth, bridge, curl, density, seed } = opts;
    const rng = api.mulberry32(seed);
    const pad = leafLen * 1.4;
    const genBox = {
      minX: workBBox.minX - pad,
      minY: workBBox.minY - pad,
      maxX: workBBox.maxX + pad,
      maxY: workBBox.maxY + pad
    };
    const genW = genBox.maxX - genBox.minX;
    const genH = genBox.maxY - genBox.minY;

    const flowAngle = api.createFlowField(genBox, curl, seed);
    const grid = api.makeCollisionGrid(Math.max(25, leafLen * 0.65));
    const leaves = [];

    const stemSpacing = Math.max(leafWidth * 1.35, (leafLen * 1.15) / Math.max(0.35, density));
    const cols = Math.max(2, Math.ceil(genW / stemSpacing));
    const rows = Math.max(2, Math.ceil(genH / stemSpacing));
    const stepX = genW / cols;
    const stepY = genH / rows;

    const seeds = [];
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        seeds.push({
          x: genBox.minX + (c + (rng() - 0.5) * 0.75) * stepX,
          y: genBox.minY + (r + (rng() - 0.5) * 0.75) * stepY
        });
      }
    }
    for (let i = seeds.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = seeds[i];
      seeds[i] = seeds[j];
      seeds[j] = tmp;
    }

    const nodeStep = Math.max(leafWidth * 0.72, leafLen * 0.34 / Math.max(0.5, density));
    const maxStepsPerStem = Math.min(28, Math.max(8, Math.round(Math.max(genW, genH) / nodeStep * 0.55)));

    for (let s = 0; s < seeds.length; s++) {
      let sx = seeds[s].x;
      let sy = seeds[s].y;
      let side = rng() < 0.5 ? 1 : -1;
      const stemBendSign = rng() < 0.5 ? 1 : -1;

      for (let step = 0; step < maxStepsPerStem; step++) {
        if (sx < genBox.minX || sx > genBox.maxX || sy < genBox.minY || sy > genBox.maxY) break;

        const theta = flowAngle(sx, sy);
        const splay = (0.48 + rng() * 0.34) * side;
        const baseLeafAngle = theta + splay;
        const lenScale = 0.72 + rng() * 0.52;
        const widScale = 0.78 + rng() * 0.42;
        const bendVal = (0.35 + curl * 0.65) * side * (0.75 + rng() * 0.5) * stemBendSign;
        const asym = (rng() - 0.5) * 0.65;

        let placed = false;
        const scaleCandidates = [1.0, 0.84, 0.68];
        const angleOffsets = [0, 0.14 * side, -0.14 * side];

        for (let sc = 0; sc < scaleCandidates.length && !placed; sc++) {
          const k = scaleCandidates[sc];
          const L = leafLen * lenScale * k;
          const W = leafWidth * widScale * k;
          if (L < 12 || W < 4.5) continue;

          for (let ao = 0; ao < angleOffsets.length && !placed; ao++) {
            const ang = baseLeafAngle + angleOffsets[ao];
            const bx = sx + Math.cos(theta + Math.PI * 0.5 * side) * (bridge * 0.45);
            const by = sy + Math.sin(theta + Math.PI * 0.5 * side) * (bridge * 0.45);
            const env = leafEnvelopeCircles(bx, by, ang, L, W, bendVal);

            if (grid.canPlace(env, bridge)) {
              grid.insert(env);
              leaves.push(buildLeafPolygon(api, bx, by, ang, L, W, bendVal, asym, 14));
              placed = true;
            }
          }
        }

        sx += Math.cos(theta) * nodeStep;
        sy += Math.sin(theta) * nodeStep;
        side = -side;
      }
    }

    const gapStep = Math.max(14, leafWidth * 0.85);
    for (let gy = genBox.minY + gapStep * 0.5; gy <= genBox.maxY; gy += gapStep) {
      for (let gx = genBox.minX + gapStep * 0.5; gx <= genBox.maxX; gx += gapStep) {
        const px = gx + (rng() - 0.5) * gapStep * 0.7;
        const py = gy + (rng() - 0.5) * gapStep * 0.7;
        const theta = flowAngle(px, py) + (rng() - 0.5) * 0.55;

        const smallL = leafLen * (0.45 + rng() * 0.25);
        const smallW = leafWidth * (0.50 + rng() * 0.25);
        if (smallL >= 12 && smallW >= 4.5) {
          const bendVal = (rng() < 0.5 ? 1 : -1) * (0.3 + curl * 0.5);
          const env = leafEnvelopeCircles(px, py, theta, smallL, smallW, bendVal);
          if (grid.canPlace(env, bridge)) {
            grid.insert(env);
            leaves.push(buildLeafPolygon(api, px, py, theta, smallL, smallW, bendVal, (rng() - 0.5) * 0.4, 12));
            continue;
          }
        }

        const budL = Math.max(10, leafLen * (0.24 + rng() * 0.16));
        const budW = Math.max(4.5, leafWidth * (0.34 + rng() * 0.18));
        const budEnv = teardropEnvelopeCircles(px, py, theta, budL, budW);
        if (grid.canPlace(budEnv, bridge)) {
          grid.insert(budEnv);
          leaves.push(buildTeardropPolygon(api, px, py, theta, budL, budW, 12));
        }
      }
    }

    return leaves;
  }

  function offsetInward(api, rings, margin) {
    if (!(margin > 0)) return rings.map((r) => r.slice());
    const chains = rings.map((pts) => ({ pts, closed: true }));
    const res = api.offsetClosedChains(chains, -margin, {
      join: 'round',
      miterLimit: 2.5,
      arcTol: 0.25
    });
    const out = [];
    for (const item of res || []) {
      if (item && Array.isArray(item.pts) && item.pts.length >= 3 && Math.abs(api.signedAreaPts(item.pts)) > 1) {
        out.push(item.pts);
      }
    }
    return out;
  }

  MiniSketchTools.register({
    id: ID,
    label: 'Sulur Daun',
    title: 'Panel ACP Pola Aliran Sulur Daun Siap Cutting',
    version: '1.0.0',
    author: 'AI Builder',
    category: 'Signage & Art',
    description: 'Menghasilkan panel cutting CNC/Laser dengan pola aliran sulur daun organik, margin luar otomatis, dan lubang bersih tanpa pulau.',
    icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="1.5" width="12" height="13" rx="1"/><path d="M5 11.5C5 8 8 6.5 11 4.5C10.5 7.5 8.5 10.5 5 11.5Z"/><path d="M5 7C4.5 5.5 5.5 4 7 4"/></svg>',
    modalId: ID + '-modal',
    guide: {
      id: {
        main: '<b>Panel Sulur Daun (Through-Cut #000000)</b><br>• Kosongkan seleksi untuk membuat frame kotak <b>W × H</b>.<br>• Pilih objek tertutup untuk menjadikannya wadah panel.<br>• Pola daun ditata penuh melewati tepi lalu di-crop tepat pada batas <b>W×H − Outer Margin</b>.<br>• <b>Hole-only:</b> dijamin hanya lubang potong tanpa pulau mengambang.<br>• Klik ganda group hasil untuk mengedit ulang parameter.'
      },
      en: {
        main: '<b>Vine Leaf Cutting Panel (#000000)</b><br>• Leave selection empty to generate a <b>W × H</b> outer box frame.<br>• Select a closed shape to use it as the panel container.<br>• Leaves overflow edges and crop cleanly at <b>W×H − Outer Margin</b>.<br>• <b>Hole-only:</b> strictly cut-out holes with zero floating islands.<br>• Double-click the generated group to reopen and edit parameters.'
      }
    },
    modal: `
      <div id="${ID}-modal" class="modal hidden">
        <div class="modal-box wide-cols">
          <h3>Panel Sulur Daun (Siap Cutting)</h3>
          <div class="modal-cols">
            <div class="opt-col">
              <label class="opt">Width Area (mm)
                <input type="number" id="vlp-w" value="1220" min="50" step="10">
              </label>
              <label class="opt">Height Area (mm)
                <input type="number" id="vlp-h" value="2440" min="50" step="10">
              </label>
              <label class="opt">Outer Margin (mm)
                <input type="number" id="vlp-margin" value="20" min="0" step="1">
              </label>
              <label class="opt">Panjang Daun (mm)
                <input type="number" id="vlp-len" value="95" min="15" max="500" step="5">
              </label>
              <label class="opt">Lebar Daun (mm)
                <input type="number" id="vlp-wid" value="32" min="6" max="200" step="2">
              </label>
              <label class="opt">Jarak Bridge / Tulang (mm)
                <input type="number" id="vlp-bridge" value="12" min="3" max="100" step="1">
              </label>
              <label class="opt">Kelengkungan Sulur (0.1 – 1.5)
                <input type="number" id="vlp-curl" value="0.75" min="0.1" max="1.5" step="0.05">
              </label>
              <label class="opt">Kepadatan Aliran (0.4 – 1.8)
                <input type="number" id="vlp-density" value="1.15" min="0.4" max="1.8" step="0.05">
              </label>
              <label class="opt">Variasi Acak (Seed)
                <input type="number" id="vlp-seed" value="108" min="1" step="1">
              </label>
            </div>
            <div class="cnc-status" data-guide="main"></div>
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
        if (params.w != null) el('vlp-w').value = params.w;
        if (params.h != null) el('vlp-h').value = params.h;
        if (params.margin != null) el('vlp-margin').value = params.margin;
        if (params.leafLen != null) el('vlp-len').value = params.leafLen;
        if (params.leafWidth != null) el('vlp-wid').value = params.leafWidth;
        if (params.bridge != null) el('vlp-bridge').value = params.bridge;
        if (params.curl != null) el('vlp-curl').value = params.curl;
        if (params.density != null) el('vlp-density').value = params.density;
        if (params.seed != null) el('vlp-seed').value = params.seed;
      }
      const ok = el(ID + '-ok');
      if (ok) ok.focus();
    },
    apply(api) {
      const w = +el('vlp-w').value;
      const h = +el('vlp-h').value;
      const margin = +el('vlp-margin').value;
      const leafLen = +el('vlp-len').value;
      const leafWidth = +el('vlp-wid').value;
      const bridge = +el('vlp-bridge').value;
      const curl = +el('vlp-curl').value;
      const density = +el('vlp-density').value;
      const seed = Math.max(1, Math.round(+el('vlp-seed').value || 108));

      if (!(w >= 50 && h >= 50)) {
        api.toast('Ukuran area minimal 50 × 50 mm');
        return;
      }
      if (!(margin >= 0 && margin * 2 < Math.min(w, h))) {
        api.toast('Outer margin terlalu besar untuk area panel');
        return;
      }
      if (!(leafLen >= 15 && leafWidth >= 6 && bridge >= 3)) {
        api.toast('Parameter daun atau bridge terlalu kecil');
        return;
      }

      const prev = api.selectedEntities().find((e) => e.type === 'art' && e.gen && e.gen.kind === ID);
      const containerInfo = api.selectedContainerRings(ID);

      if (containerInfo.hasSelection && !containerInfo.rings.length) {
        api.toast('Objek terseleksi bukan kurva tertutup yang valid sebagai wadah');
        return;
      }

      NS.close(ID);

      let outerRings = [];
      let createOuterFrame = false;

      if (containerInfo.rings.length > 0) {
        outerRings = containerInfo.rings;
      } else {
        let center = api.s2w(api.getW() / 2, api.getH() / 2);
        if (prev) {
          const pb = api.entityBounds(prev.id);
          if (pb) center = { x: (pb.minX + pb.maxX) / 2, y: (pb.minY + pb.maxY) / 2 };
        }
        outerRings = [api.ensureCCW(api.rectPts(center.x, center.y, w, h))];
        createOuterFrame = true;
      }

      const clipRings = offsetInward(api, outerRings, margin);
      if (!clipRings.length) {
        api.toast('Area dalam setelah dikurangi outer margin habis');
        return;
      }

      const workBBox = api.ringsBBox(clipRings);
      const rawLeaves = generateVineLeaves(api, workBBox, {
        leafLen,
        leafWidth,
        bridge,
        curl: api.clamp(curl, 0.1, 1.5),
        density: api.clamp(density, 0.4, 1.8),
        seed
      });

      const minHoleArea = Math.max(12, bridge * bridge * 0.65);
      const holeRings = api.clipRingsToContainer(rawLeaves, clipRings, minHoleArea);

      if (!holeRings.length) {
        api.toast('Tidak ada lubang daun yang muat di dalam area margin');
        return;
      }

      api.pushHistory();
      if (prev) api.removeEntity(prev.id);

      const madeIds = [];
      if (createOuterFrame) {
        for (const r of outerRings) {
          const fid = api.addPanelEntity(r, '#000000');
          if (fid) madeIds.push(fid);
        }
      }

      for (const hole of holeRings) {
        const hid = api.addPanelEntity(hole, '#000000');
        if (hid) madeIds.push(hid);
      }

      api.commit();

      if (!madeIds.length) {
        api.toast('Gagal membuat geometri panel');
        return;
      }

      api.ui.selection = madeIds.map((id) => ({ kind: 'entity', id }));
      api.cmdGroupSelection({ noHistory: true });

      const wrap = api.ui.selection.length === 1 ? api.state.entities[api.ui.selection[0].id] : null;
      if (wrap && wrap.type === 'art') {
        wrap.gen = {
          kind: ID,
          params: { w, h, margin, leafLen, leafWidth, bridge, curl, density, seed }
        };
        wrap.name = createOuterFrame
          ? `Panel Sulur ${api.fmt(w)}x${api.fmt(h)}`
          : `Panel Sulur (Custom Wadah)`;
        api.commit();
      }

      api.toast(`Panel Sulur selesai (${holeRings.length} lubang cutting)`);
    }
  });
})();

// MiniSketch lazy feature module: image-trace
window.MiniSketchModules = window.MiniSketchModules || Object.create(null);
window.MiniSketchModules["image-trace"] = function init_image_trace(_H) {
  'use strict';
  const {
    imagePixelDensity, traceBlobToSvg, svgTextToPaths, simplifyTracedPaths, ui, IMAGE_DEFAULT_DPI, toast, clamp, addImageEntity, artFromSvgText, insertArt
  } = _H;

  const IMG_OPTS_KEY = 'minisketch.v1.imgOpts';
  // Pixel density of a pasted raster, read from the file itself (PNG pHYs,
  // JPEG JFIF/EXIF, BMP ppm). A screenshot from a CAD app usually carries the
  // screen density; when the file states nothing, 96 dpi is the fallback.
  async function imageDensityOf(blob) {
    try {
      const buf = await blob.slice(0, 262144).arrayBuffer();
      const d = imagePixelDensity(buf);
      if (d && isFinite(+d.dpi) && +d.dpi > 1) return d;
    } catch (err) { /* unreadable header: fall through */ }
    return null;
  }

  // The trace dialog's settings, read straight from the inputs. These names
  // match tools/trace.js (the tracer) plus the app-side simplify tolerance.
  //
  // The NUMBER box is the value of record; the slider next to it is the fast
  // way to get near it. So the value is read from the number box, and an
  // empty box falls back to the slider (and then to the default).
  function traceOptionsFromDialog() {
    const el = (id) => document.getElementById(id);
    const num = (id, def) => {
      const box = el(id + '-n');
      const v = parseFloat(box ? box.value : '');
      if (isFinite(v)) return v;
      const s = parseFloat(el(id) ? el(id).value : '');
      return isFinite(s) ? s : def;
    };
    const algoEl = el('img-algo');
    return {
      algorithm: (algoEl && algoEl.value === 'subpixel') ? 'subpixel' : 'imagetracer',
      detail: num('img-detail', 2),
      curve: num('img-curve', 1),
      speckle: num('img-speckle', 8),
      threshold: num('img-threshold', 128),
      blur: num('img-blur', 0),
      corners: !!(el('img-corners') && el('img-corners').checked),
      smooth: !!(el('img-smooth') && el('img-smooth').checked),
      simplify: num('img-tol', 0.6),
      fitCurve: !!(el('img-fitcurve') && el('img-fitcurve').checked)
    };
  }

  // Keep a slider and its number box in step, in both directions:
  //   slider -> number   (dragging writes the exact value)
  //   number -> slider   (typing moves the handle; a value outside the
  //                       slider's range pins it to the nearest end)
  //
  // The number box is never overwritten while it has the focus — typing
  // "1" on the way to "15" must not be fought by the slider.
  function bindTraceSlider(sliderId, onChange) {
    const s = document.getElementById(sliderId);
    const n = document.getElementById(sliderId + '-n');
    if (!s || !n) return;
    s.addEventListener('input', () => {
      n.value = s.value;
      onChange();
    });
    n.addEventListener('input', () => {
      const v = parseFloat(n.value);
      if (isFinite(v)) {
        const lo = parseFloat(s.min), hi = parseFloat(s.max);
        s.value = String(Math.max(lo, Math.min(hi, v)));
      }
      onChange();
    });
    // typing over the old value without selecting it first
    n.addEventListener('focus', () => n.select());
    n.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ['c', 'v', 'x', 'd', 'k'].includes(ev.key.toLowerCase())) return;
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); n.blur(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); n.blur(); }
    });
  }

  // Put a value into the slider AND its number box.
  function setTraceValue(sliderId, value, fallback) {
    const s = document.getElementById(sliderId);
    const n = document.getElementById(sliderId + '-n');
    const v = isFinite(+value) ? +value : fallback;
    if (n) n.value = String(v);
    if (s) {
      const lo = parseFloat(s.min), hi = parseFloat(s.max);
      s.value = String(Math.max(lo, Math.min(hi, v)));
    }
  }

  // The trace settings are remembered between opens. They are written as
  // soon as they change — not only when OK is pressed — so a tuning that was
  // abandoned (Cancel, or a different picture) is still there next time.
  function saveTracePrefs() {
    const o = traceOptionsFromDialog();
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(IMG_OPTS_KEY) || '{}') || {}; } catch (err) { saved = {}; }
    try {
      localStorage.setItem(IMG_OPTS_KEY, JSON.stringify({
        ...saved,
        algorithm: o.algorithm,
        detail: o.detail, curve: o.curve, speckle: o.speckle,
        threshold: o.threshold, blur: o.blur, corners: o.corners,
        smooth: o.smooth, tol: o.simplify, fitCurve: o.fitCurve
      }));
    } catch (err) { /* private mode: the settings just do not persist */ }
  }

  // Live preview of the trace.
  //
  // The old dialog was blind: you picked a tolerance, pressed OK, and only
  // then saw the result on the canvas — with Ctrl+Z if it was wrong. This
  // draws the raster and the traced outline together, so the tolerance can be
  // tuned by watching it.
  //
  // The preview traces the SAME full-resolution pixels the OK button traces
  // (one shared helper, one cached result per option set), so what you see is
  // exactly what lands in the document — no downscale, no scaled speckle
  // factor. The heavy trace runs in a Worker (traceBlobToSvg) and is cached:
  // panning and zooming redraw from the cache instantly.

  // The preview canvas fills the height of the settings column, so the panel
  // has no hole under it. Measured after the dialog is shown, because a hidden
  // dialog has no height to measure.
  function sizeTracePreview() {
    const canvas = document.getElementById('img-preview');
    const col = document.querySelector('#image-modal .trace-opts');
    if (!canvas || !col) return;
    const info = document.getElementById('img-preview-info');
    const infoH = info ? info.offsetHeight + 6 : 24;
    const h = Math.max(200, Math.round(col.offsetHeight - infoH));
    canvas.style.height = h + 'px';
  }

  // The trace preview and the OK button must produce THE SAME geometry, or the
  // preview cannot be a decision tool. So the preview runs the full-resolution
  // trace — the same traceBlobToSvg call the import makes — and caches the
  // parsed result; redraws (pan/zoom, and even setting changes while the raster
  // is unchanged) reuse it. The heavy part is debounced like the old preview.
  let previewTraceCache = null;   // { blobKey, svg, loops, iw, ih }

  function drawTracePreview(blob, opts) {
    const canvas = document.getElementById('img-preview');
    const info = document.getElementById('img-preview-info');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const T = window.MiniSketchTrace;
    if (!T || typeof T.processedImageData !== 'function') {
      if (info) info.textContent = 'tracer not loaded';
      return;
    }
    T.processedImageData(blob, opts).then((bin) => {
      const iw = bin.width, ih = bin.height;
      // The canvas draws in CSS pixels; its backing store is scaled by the
      // device pixel ratio so the outline stays sharp on a hi-dpi screen.
      const dpr = Math.min(2, (window.devicePixelRatio || 1));
      const cw = Math.max(1, Math.round(canvas.clientWidth || canvas.width));
      const ch = Math.max(1, Math.round(canvas.clientHeight || canvas.height));
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }
      // fit the picture into the canvas keeping its aspect ratio: a stretched
      // preview would show a shape the machine will never cut. baseView is the
      // fit; the user's zoom/pan multiplies on top of it (see previewView below).
      const fit = Math.min(cw / iw, ch / ih);
      const baseOx = (cw - iw * fit) / 2;
      const baseOy = (ch - ih * fit) / 2;
      // the view is remembered ACROSS redraws: tuning a slider must not snap
      // the zoom back out. A setting change re-traces; the view stays.
      const view = previewView;
      const s = fit * view.zoom;
      const ox = baseOx * view.zoom + view.px;
      const oy = baseOy * view.zoom + view.py;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // the raster shown is the POST-PROCESSED one (threshold + blur): the
      // shape the tracer will follow, dimmed, with the outline on top
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      const disp = ctx.createImageData(iw, ih);
      for (let i = 0; i < bin.data.length; i += 4) {
        const v = bin.data[i];
        disp.data[i] = disp.data[i + 1] = disp.data[i + 2] = v;
        disp.data[i + 3] = 110;
      }
      const tmp = document.createElement('canvas');
      tmp.width = iw; tmp.height = ih;
      tmp.getContext('2d').putImageData(disp, 0, 0);
      ctx.imageSmoothingEnabled = view.zoom < 3;
      ctx.drawImage(tmp, ox, oy, iw * s, ih * s);
      // the traced geometry: cached per (blob, options) so a pan/zoom redraw is
      // instant, and a setting change re-traces exactly what OK will trace.
      // The cache holds the RAW traced loops; the reference points are applied
      // at paint time (and again on OK), so moving or removing one redraws
      // from the same cache without re-tracing.
      const key = JSON.stringify([blob.size, blob.type === '' ? '' : blob.type, opts]);
      if (!previewTraceCache || previewTraceCache.blobKey !== key) {
        if (info) info.textContent = 'tracing…';
        return traceBlobToSvg(blob, opts).then((svg) => {
          if (!svg) {
            if (info) info.textContent = 'trace failed';
            return;
          }
          const subs = svgTextToPaths(svg);
          // THE IMPORT PATH: simplifyTracedPaths with the dialog tolerance, in
          // source pixels — exactly what insertArt will run on OK
          const loops = simplifyTracedPaths(subs, opts.simplify, 2);
          previewTraceCache = { blobKey: key, svg, loops, iw, ih };
          paintTraceOverlay(ctx, applyRefsToLoops(loops), s, ox, oy, view, info, iw, ih);
        }).catch(() => {
          if (info) info.textContent = 'trace failed';
        });
      }
      paintTraceOverlay(ctx, applyRefsToLoops(previewTraceCache.loops), s, ox, oy, view, info, iw, ih);
      return null;
    }).catch(() => {
      if (info) info.textContent = 'that image could not be read';
    });
  }

  // The outline + node dots + reference points + the info line, over the raster
  // already drawn. `loops` arrive already reference-adjusted (see applyRefsToLoops).
  function paintTraceOverlay(ctx, loops, s, ox, oy, view, info, iw, ih) {
    const canvas = ctx.canvas;
    const cw = Math.round(canvas.clientWidth || canvas.width);
    const ch = Math.round(canvas.clientHeight || canvas.height);
    ctx.setTransform(Math.min(2, (window.devicePixelRatio || 1)), 0, 0,
      Math.min(2, (window.devicePixelRatio || 1)), 0, 0);
    if (!loops || !loops.length) {
      if (info) info.textContent = '0 contours · ' + iw + '×' + ih + ' px';
      return;
    }
    ctx.strokeStyle = '#d92b2b';
    ctx.lineWidth = 1 / Math.sqrt(view.zoom);
    ctx.beginPath();
    for (const sub of loops) {
      if (!sub || sub.length < 2) continue;
      ctx.moveTo(ox + sub[0][0] * s, oy + sub[0][1] * s);
      for (let t = 1; t < sub.length; t++) {
        ctx.lineTo(ox + sub[t][0] * s, oy + sub[t][1] * s);
      }
      ctx.closePath();
    }
    ctx.stroke();
    // every node as a dot: at zoom the wavy staircase of a coarse trace is
    // visible point by point, so the quality can be judged before OK
    ctx.fillStyle = '#1d4ed8';
    const rDot = Math.max(1.2, 2 / Math.sqrt(view.zoom));
    for (const sub of loops) {
      if (!sub || sub.length < 2) continue;
      ctx.beginPath();
      for (const pt of sub) {
        const x = ox + pt[0] * s, y = oy + pt[1] * s;
        ctx.moveTo(x + rDot, y);
        ctx.arc(x, y, rDot, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    // the count is the one the import will produce, and the point count
    // says how heavy the cut will be
    let points = 0;
    for (const l of loops) points += l.length;
    if (info) info.textContent = loops.length + ' contour' + (loops.length === 1 ? '' : 's') +
      ' · ' + points + ' point' + (points === 1 ? '' : 's') +
      ' · ' + iw + '×' + ih + ' px · ' + Math.round(view.zoom * 100) + '%';
    // the reference points, drawn last: centre dot + effect ring
    for (const ref of previewRefs) {
      const x = ox + ref.x * s, y = oy + ref.y * s, r = ref.r * s;
      ctx.strokeStyle = '#7c3aed';
      ctx.lineWidth = 1.5 / Math.sqrt(view.zoom);
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#7c3aed';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(3, 4 / Math.sqrt(view.zoom)), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Pan/zoom state of the trace preview. zoom 1 = fit; px/py are CSS pixels of
  // pan. Kept across redraws (a slider change re-traces but never re-frames),
  // reset by double-click or when a new picture opens.
  const previewView = { zoom: 1, px: 0, py: 0 };
  function resetPreviewView() {
    previewView.zoom = 1;
    previewView.px = 0;
    previewView.py = 0;
  }

  // Reference points ("snap points") in SOURCE pixel coordinates. One pulls the
  // traced points inside its radius toward itself — the nearest point lands
  // exactly on the reference, the rest with a quadratic falloff — so a rounded
  // trace corner can be made sharp by hand without re-tracing. Points are lost
  // when a new picture is pasted (they belong to that picture's pixels).
  let previewRefs = [];   // [{ x, y, r }] in source pixels
  function resetPreviewRefs() { previewRefs = []; }

  // Apply the reference points to traced loops. Returns NEW arrays; the cached
  // geometry stays untouched so a removed reference restores the old shape.
  //
  // The pull is computed from the ORIGINAL point every time (dx/dy style): each
  // point's offset toward each reference is derived from its untouched position
  // against ALL references, and added on top. Consequences that matter:
  //  - deleting a reference removes its dx/dy contribution and the point snaps
  //    back to where the tracer put it (the old code mutated the points in
  //    place, so a deleted reference left the points stuck where they were);
  //  - overlapping references compose instead of compounding.
  //
  // Gravity, not snapping: every point inside the radius feels a pull that
  // grows as it gets closer to the reference, up to FULL strength only right
  // at the reference itself. A point halfway out moves about a quarter of the
  // way; the traced staircase bends toward the point smoothly and only the
  // points essentially on top of it land on it. No point is ever yanked the
  // whole distance just for being the nearest one.
  function applyRefsToLoops(loops) {
    if (!previewRefs.length || !loops || !loops.length) return loops;
    const out = loops.map(l => l.map(p => [p[0], p[1]]));
    for (const ref of previewRefs) {
      for (const loop of out) {
        for (const pt of loop) {
          const d = Math.hypot(pt[0] - ref.x, pt[1] - ref.y);
          if (d >= ref.r || d < 1e-9) continue;
          // gravity falloff: full pull at the centre, fading to zero at the
          // ring (quadratic in the remaining distance — smooth at both ends)
          const t = 1 - d / ref.r;
          const pull = t * t;
          pt[0] += (ref.x - pt[0]) * pull;
          pt[1] += (ref.y - pt[1]) * pull;
        }
      }
    }
    return out;
  }

  // Drag state of a reference point: 'move' drags the centre, 'radius' the ring.
  let refDrag = null;

  // Wheel = zoom at the cursor, drag = pan (or drag a reference point when one
  // is under the cursor), click = add a reference, double-click on a reference
  // = remove it, double-click elsewhere = reset the view.
  function bindPreviewNav() {
    const canvas = document.getElementById('img-preview');
    if (!canvas || canvas.dataset.navBound) return;
    canvas.dataset.navBound = '1';
    let panning = false, lastX = 0, lastY = 0;
    const redraw = () => {
      if (ui.imageDraft && ui.imageDraft.blob) drawTracePreview(ui.imageDraft.blob, traceOptionsFromDialog());
    };
    // canvas CSS pixel -> source pixel, using the same fit the painter uses
    const toSource = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const d = ui.imageDraft || {};
      const iw = d.iw || 1, ih = d.ih || 1;
      const cw = Math.max(1, canvas.clientWidth);
      const ch = Math.max(1, canvas.clientHeight);
      const fit = Math.min(cw / iw, ch / ih);
      const baseOx = (cw - iw * fit) / 2;
      const baseOy = (ch - ih * fit) / 2;
      const s = fit * previewView.zoom;
      const ox = baseOx * previewView.zoom + previewView.px;
      const oy = baseOy * previewView.zoom + previewView.py;
      return { x: (ev.clientX - rect.left - ox) / s, y: (ev.clientY - rect.top - oy) / s, s };
    };
    // the reference under the cursor: 'move' when on its centre dot, 'radius'
    // when on the ring, null otherwise
    const refAt = (ev) => {
      const p = toSource(ev);
      for (let k = previewRefs.length - 1; k >= 0; k--) {
        const ref = previewRefs[k];
        const d = Math.hypot(p.x - ref.x, p.y - ref.y);
        if (d * p.s < 8) return { ref, mode: 'move' };
        if (Math.abs(d - ref.r) * p.s < 6) return { ref, mode: 'radius' };
      }
      return null;
    };
    canvas.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
      // hovering a reference point: the wheel sizes ITS effect area (diameter)
      // instead of zooming the view — the ring is being tuned, the view is fine
      const hit = refAt(ev);
      if (hit) {
        const factor = Math.exp(-ev.deltaY * 0.002);
        const was = hit.ref.r;
        hit.ref.r = Math.max(2, Math.min(400, hit.ref.r * factor));
        if (hit.ref.r !== was) {
          console.log('[trace-preview] ref r', was.toFixed(0), '->', hit.ref.r.toFixed(0));
          redraw();
        }
        return;
      }
      const factor = Math.exp(-ev.deltaY * 0.0015);
      const zoom = Math.max(1, Math.min(40, previewView.zoom * factor));
      // keep the point under the cursor fixed: shift the pan by the zoom change
      const k = zoom / previewView.zoom;
      previewView.px = mx - (mx - previewView.px) * k;
      previewView.py = my - (my - previewView.py) * k;
      previewView.zoom = zoom;
      redraw();
    }, { passive: false });
    canvas.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const hit = refAt(ev);
      if (hit) {
        refDrag = { ref: hit.ref, mode: hit.mode };
        canvas.setPointerCapture(ev.pointerId);
        ev.preventDefault();
        console.log('[trace-preview] drag ref', hit.mode, 'at', hit.ref.x.toFixed(1), hit.ref.y.toFixed(1));
        return;
      }
      panning = true;
      lastX = ev.clientX; lastY = ev.clientY;
      canvas.setPointerCapture(ev.pointerId);
    });
    canvas.addEventListener('pointermove', (ev) => {
      if (refDrag) {
        const p = toSource(ev);
        if (refDrag.mode === 'move') {
          refDrag.ref.x = Math.max(0, Math.min(ui.imageDraft ? ui.imageDraft.iw : 1e9, p.x));
          refDrag.ref.y = Math.max(0, Math.min(ui.imageDraft ? ui.imageDraft.ih : 1e9, p.y));
        } else if (refDrag.mode === 'radius') {
          const d = Math.hypot(p.x - refDrag.ref.x, p.y - refDrag.ref.y);
          refDrag.ref.r = Math.max(2, Math.min(400, d));
        }
        redraw();
        return;
      }
      if (!panning) return;
      const dx = ev.clientX - lastX, dy = ev.clientY - lastY;
      lastX = ev.clientX; lastY = ev.clientY;
      previewView.px += dx;
      previewView.py += dy;
      redraw();
    });
    const endDrag = () => { panning = false; refDrag = null; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    // double-click = ADD a snap point there; on an existing one = REMOVE it.
    // Single click does nothing: a click was too easy to do by accident while
    // aiming a pan, and every stray point bends the traced outline.
    canvas.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      const hit = refAt(ev);
      if (hit) {
        previewRefs.splice(previewRefs.indexOf(hit.ref), 1);
        console.log('[trace-preview] removed ref, left:', previewRefs.length);
        redraw();
        return;
      }
      const p = toSource(ev);
      const d = ui.imageDraft || {};
      if (p.x < 0 || p.y < 0 || p.x > (d.iw || 0) || p.y > (d.ih || 0)) {
        console.log('[trace-preview] dblclick outside the picture, ignored');
        return;
      }
      const r = Math.max(10, Math.min(400, 60 / previewView.zoom));
      previewRefs.push({ x: p.x, y: p.y, r });
      console.log('[trace-preview] added ref at', p.x.toFixed(1), p.y.toFixed(1),
        'r', r.toFixed(0), 'total:', previewRefs.length);
      redraw();
    });
    canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  // The reference-point controls under the preview: Clear empties the list, the
  // radius box sets the radius of the NEXT point added (and of all selected…
  // kept simple: of every point — one knob for one idea).
  function bindRefControls() {
    const clear = document.getElementById('img-refs-clear');
    if (clear && !clear.dataset.bound) {
      clear.dataset.bound = '1';
      clear.addEventListener('click', () => {
        previewRefs = [];
        if (ui.imageDraft && ui.imageDraft.blob) drawTracePreview(ui.imageDraft.blob, traceOptionsFromDialog());
      });
    }
  }

  // Debounced redraw of the preview: dragging a number field must not start a
  // trace per keystroke.
  let tracePreviewTimer = 0;
  function scheduleTracePreview(blob) {
    if (tracePreviewTimer) clearTimeout(tracePreviewTimer);
    tracePreviewTimer = setTimeout(() => {
      tracePreviewTimer = 0;
      drawTracePreview(blob, traceOptionsFromDialog());
    }, 180);
  }

  // A stored picture (data URL) back into a Blob, so double-clicking a
  // kept-as-image re-opens the trace dialog with the same pixels. Modern
  // browsers do this with one fetch; a manual atob fallback covers file://
  // views where fetch on a data URL can be blocked.
  function dataUrlToBlob(dataUrl) {
    const src = String(dataUrl || '');
    const comma = src.indexOf('base64,');
    if (comma < 0) return Promise.resolve(null);
    const mime = /^data:([^;]+)/.exec(src);
    const type = mime ? mime[1] : 'image/png';
    const b64 = src.slice(comma + 7);
    if (typeof fetch === 'function') {
      return fetch(src).then(r => r.blob()).catch(() => dataUrlToBlobManual(b64, type));
    }
    return Promise.resolve(dataUrlToBlobManual(b64, type));
  }
  function dataUrlToBlobManual(b64, type) {
    try {
      const bin = atob(b64);
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      return new Blob([buf], { type });
    } catch (err) {
      return null;
    }
  }

  async function openImageDialog(blob, opts) {
    const o = opts || {};
    // Re-opened from an existing picture (double-click): the dialog is about
    // tracing THAT picture, not re-importing a paste, so "Keep as image" would
    // only create a duplicate — it stays disabled. The original frame travels
    // along so a trace lands exactly where and how the picture sits (scale,
    // rotation, everything the three-point frame carries).
    const fromImage = o.fromImage || null;
    const modal = await _H.ensureModal('image-modal');
    if (!modal) { artFromBlob(blob); return; }
    const modeImage = document.getElementById('img-mode-image');
    if (fromImage) {
      if (modeImage) {
        modeImage.disabled = true;
        modeImage.parentElement && modeImage.parentElement.setAttribute('title',
          'Already placed as an image: tracing only');
      }
      document.getElementById('img-mode-trace').checked = true;
    } else if (modeImage) {
      modeImage.disabled = false;
      modeImage.parentElement && modeImage.parentElement.removeAttribute('title');
    }
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = async () => {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(IMG_OPTS_KEY) || '{}') || {}; } catch (err) { saved = {}; }
      const el = (id) => document.getElementById(id);
      el('img-mode-trace').checked = true;
      if (el('img-mode-image')) el('img-mode-image').checked = false;
      // the remembered settings go into BOTH the slider and its number box
      const numOr = (id, key, def) => {
        setTraceValue(id, isFinite(+saved[key]) ? +saved[key] : def, def);
      };
      const algoEl = el('img-algo');
      if (algoEl) algoEl.value = saved.algorithm === 'subpixel' ? 'subpixel' : 'imagetracer';
      numOr('img-detail', 'detail', 2);
      numOr('img-curve', 'curve', 1);
      numOr('img-speckle', 'speckle', 8);
      numOr('img-threshold', 'threshold', 128);
      numOr('img-blur', 'blur', 0);
      el('img-corners').checked = saved.corners !== false;
      el('img-smooth').checked = saved.smooth !== false;
      el('img-fitcurve').checked = saved.fitCurve !== false;
      setTraceValue('img-tol', isFinite(+saved.tol) ? +saved.tol : 0.6, 0.6);
      // DPI is the primary input: it is the one number that makes a pasted
      // capture the right physical size, and it is what gets remembered between
      // pastes. The mm width is derived from it and stays editable (editing the
      // width updates the dpi, so the two never disagree).
      const density = await imageDensityOf(blob);
      let dpi = IMAGE_DEFAULT_DPI;
      let source = 'no density in the file \u2014 ' + IMAGE_DEFAULT_DPI + ' dpi assumed';
      if (density) {
        dpi = +density.dpi;
        source = 'read from the file (' + density.source + ')';
      } else if (isFinite(+saved.dpi) && +saved.dpi > 0) {
        dpi = +saved.dpi;
        source = 'no density in the file \u2014 last used (' + Math.round(dpi) + ' dpi)';
      }
      ui.imageDraft = {
        blob, iw: img.naturalWidth, ih: img.naturalHeight, dpi,
        fromImage: fromImage || null
      };
      previewTraceCache = null;   // a new picture must not reuse the old trace
      const dpiEl = el('img-dpi');
      if (dpiEl) dpiEl.value = String(Math.round(dpi * 100) / 100);
      const noteEl = el('img-dpi-note');
      if (noteEl) noteEl.textContent = source;
      syncImageWidthFromDpi();
      URL.revokeObjectURL(url);
      modal.classList.remove('hidden');
      // size the preview to the settings column, then draw the first preview
      // so the user sees the trace before touching anything
      sizeTracePreview();
      resetPreviewView();
      resetPreviewRefs();   // snap points belong to the old picture's pixels
      bindPreviewNav();
      bindRefControls();
      drawTracePreview(blob, traceOptionsFromDialog());
      const ok = el('img-ok');
      if (ok) ok.focus();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      toast('That image could not be read');
    };
    img.src = url;
  }

  // Width in mm = pixels * 25.4 / dpi. The dialog keeps the two fields in step:
  // DPI is the stored input, the width is what the user sees and may override.
  function syncImageWidthFromDpi() {
    const d = ui.imageDraft;
    if (!d) return;
    const dpiEl = document.getElementById('img-dpi');
    const widthEl = document.getElementById('img-width');
    const dpi = clamp(parseFloat(dpiEl ? dpiEl.value : d.dpi) || IMAGE_DEFAULT_DPI, 1, 100000);
    d.dpi = dpi;
    if (widthEl) widthEl.value = String(Math.max(1, +(d.iw * 25.4 / dpi).toFixed(2)));
  }

  // The other direction: typing a width back-solves the dpi it implies.
  function syncImageDpiFromWidth() {
    const d = ui.imageDraft;
    if (!d) return;
    const widthEl = document.getElementById('img-width');
    const dpiEl = document.getElementById('img-dpi');
    const w = parseFloat(widthEl ? widthEl.value : '');
    if (!(w > 0)) return;
    const dpi = clamp(d.iw * 25.4 / w, 1, 100000);
    d.dpi = dpi;
    if (dpiEl) dpiEl.value = String(Math.round(dpi * 100) / 100);
    const noteEl = document.getElementById('img-dpi-note');
    if (noteEl) noteEl.textContent = 'set from the width';
  }

  function closeImageDialog() {
    const modal = document.getElementById('image-modal');
    if (modal) modal.classList.add('hidden');
    ui.imageDraft = null;
  }

  function applyImageDialog() {
    const d = ui.imageDraft;
    closeImageDialog();
    if (!d || !d.blob) return;
    const el = (id) => document.getElementById(id);
    const mode = el('img-mode-image') && el('img-mode-image').checked ? 'image' : 'trace';
    const traceOpts = traceOptionsFromDialog();
    const tol = clamp(traceOpts.simplify, 0.05, 10);
    const fitCurve = traceOpts.fitCurve;
    const widthEl = el('img-width');
    const dpiEl = el('img-dpi');
    // DPI is the authoritative input: the mm width is always recomputed from it,
    // so a stale width field can never contradict the density. Editing the width
    // in the dialog back-solves the dpi (see syncImageDpiFromWidth), so whatever
    // the user typed last is what both fields agree on.
    const dpi = clamp(parseFloat(dpiEl ? dpiEl.value : '') || d.dpi || IMAGE_DEFAULT_DPI, 1, 100000);
    const width = clamp(d.iw * 25.4 / dpi, 1, 5000);
    if (widthEl) widthEl.value = String(+width.toFixed(2));
    try {
      // The remembered input is the DPI, not a width: a width only makes sense
      // for one particular pixel size, while the density is the property of the
      // source (a CAD capture, a screenshot, a scanned sheet).
      localStorage.setItem(IMG_OPTS_KEY, JSON.stringify({
        ...JSON.parse(localStorage.getItem(IMG_OPTS_KEY) || '{}'),
        mode, algorithm: traceOpts.algorithm,
        detail: traceOpts.detail, curve: traceOpts.curve,
        speckle: traceOpts.speckle, threshold: traceOpts.threshold,
        blur: traceOpts.blur, corners: traceOpts.corners, smooth: traceOpts.smooth,
        tol, fitCurve, dpi
      }));
    } catch (err) { /* ignore */ }
    if (mode === 'image') {
      const reader = new FileReader();
      reader.onload = () => addImageEntity(String(reader.result), d.iw, d.ih, width);
      reader.onerror = () => toast('That image could not be read');
      reader.readAsDataURL(d.blob);
      return;
    }
    artFromBlob(d.blob, {
      algorithm: traceOpts.algorithm,
      detail: traceOpts.detail,
      curve: traceOpts.curve,
      speckle: traceOpts.speckle,
      threshold: traceOpts.threshold,
      blur: traceOpts.blur,
      corners: traceOpts.corners,
      smooth: traceOpts.smooth,
      fitCurve,
      simplify: tol,
      mmPerUnit: width / Math.max(1, d.iw),
      // re-trace of a placed picture: land on the picture's own frame
      frameFrom: d.fromImage || null
    });
  }

  async function artFromBlob(blob, opts) {
    if (!blob) return null;
    if (blob.type === 'image/svg+xml') {
      try {
        return artFromSvgText(await blob.text(), opts);
      } catch (err) {
        return null;
      }
    }
    const svg = await traceBlobToSvg(blob, opts);
    if (!svg) {
      toast('Could not trace that image');
      return null;
    }
    // The reference points set in the preview are part of the import: the same
    // pull the preview showed is applied to the paths before they become geometry.
    const paths = svgTextToPaths(svg);
    return insertArt(applyRefsToLoops(simplifyTracedPaths(paths, opts.simplify, 2)), opts);
  }
  function wireImageModal() {
    const imgOk = document.getElementById('img-ok');
    if (imgOk) imgOk.addEventListener('click', applyImageDialog);
    const imgCancel = document.getElementById('img-cancel');
    if (imgCancel) imgCancel.addEventListener('click', closeImageDialog);
    const imgDpi = document.getElementById('img-dpi');
    if (imgDpi) imgDpi.addEventListener('input', syncImageWidthFromDpi);
    const imgWidth = document.getElementById('img-width');
    if (imgWidth) imgWidth.addEventListener('input', syncImageDpiFromWidth);
    const onTraceSetting = () => {
      saveTracePrefs();
      if (ui.imageDraft && ui.imageDraft.blob) scheduleTracePreview(ui.imageDraft.blob);
    };
    for (const id of ['img-detail', 'img-curve', 'img-speckle', 'img-threshold', 'img-blur', 'img-tol']) {
      bindTraceSlider(id, onTraceSetting);
    }
    for (const id of ['img-corners', 'img-smooth', 'img-fitcurve']) {
      const f = document.getElementById(id);
      if (f) f.addEventListener('input', onTraceSetting);
    }
    const imgAlgo = document.getElementById('img-algo');
    if (imgAlgo) imgAlgo.addEventListener('change', onTraceSetting);
  }
  if (window.MiniSketchModals) {
    window.MiniSketchModals.onMount('image-modal', wireImageModal);
  }

  return {
    imageDensityOf,
    bindTraceSlider,
    saveTracePrefs,
    sizeTracePreview,
    scheduleTracePreview,
    dataUrlToBlob,
    openImageDialog,
    syncImageWidthFromDpi,
    syncImageDpiFromWidth,
    closeImageDialog,
    applyImageDialog,
    artFromBlob
  };
};

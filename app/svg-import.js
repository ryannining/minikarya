// MiniSketch lazy feature module: svg-import
window.MiniSketchModules = window.MiniSketchModules || Object.create(null);
window.MiniSketchModules["svg-import"] = function init_svg_import(_H) {
  'use strict';
  const {
    svgArcToCubics, svgPathSegments, parseTransformList, matMul, matIsSimilarity, matApply, svgSegmentsToSubpaths, pathBoolLib, pasteTrace, s2w, importClearanceOffset, privatePoint, importColorNormalized, newId, ui, addImportedTextObject, addFramedObject, settings, joinImportedSegments, toast, fmt, nearestCncColor, COLORS, TEXT_DEFAULT_FONT, pushHistory, history, updateHistoryButtons, invalidateLoops, commit, fitView
  } = _H;

  // ---- Import: SVG ----------------------------------------------------------
  // The model has no nested transforms, so an imported tree is flattened: the
  // group chain is composed into world coordinates while walking. Structure is
  // kept cheaply instead: layers, a flat group tag, or one framed object per
  // group ("keep each group as one object").
  const SVG_MM_PER = { mm: 1, cm: 10, m: 1000, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, q: 0.25 };

  function svgLenToMm(raw) {
    if (raw == null) return null;
    const m = String(raw).trim().match(/^(-?[\d.]+(?:e[-+]?\d+)?)\s*([a-z%]*)$/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    if (!isFinite(n)) return null;
    const unit = (m[2] || 'px').toLowerCase();
    if (unit === '%') return null;
    const k = SVG_MM_PER[unit];
    return k == null ? null : n * k;
  }

  // --- colour -----------------------------------------------------------------
  const SVG_NAMED = {
    black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', lime: '#00ff00',
    blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff',
    fuchsia: '#ff00ff', gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000',
    olive: '#808000', navy: '#000080', purple: '#800080', teal: '#008080', orange: '#ffa500'
  };

  function svgColorToHex(str) {
    if (str == null) return null;
    const v = String(str).trim().toLowerCase();
    if (!v || v === 'none' || v === 'transparent') return null;
    if (v[0] === '#') {
      const h = v.slice(1);
      if (h.length === 3) return '#' + h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      if (h.length === 6) return '#' + h;
      return null;
    }
    const m = v.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const parts = m[1].split(/[,/\s]+/).filter(Boolean).map(parseFloat);
      if (parts.length >= 3) {
        if (parts.length > 3 && parts[3] === 0) return null;
        const hex = parts.slice(0, 3).map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
        return '#' + hex;
      }
    }
    if (SVG_NAMED[v]) return SVG_NAMED[v];
    if (/^url\(/.test(v)) return null;                       // gradient / pattern
    return null;
  }











  // Elements are matched on their LOCAL name: SVG is namespace-aware, so
  // <svg:path> and <path> are the same shape, while nodeName keeps whichever
  // prefix the file (or an Inkscape clipboard payload) happened to use.
  function svgName(el) {
    const n = String((el && (el.localName || el.nodeName)) || '').toLowerCase();
    const c = n.indexOf(':');
    return c < 0 ? n : n.slice(c + 1);
  }

  // --- style -------------------------------------------------------------------
  function svgStyleDecls(text) {
    const out = {};
    for (const part of String(text || '').split(';')) {
      const at = part.indexOf(':');
      if (at < 0) continue;
      const k = part.slice(0, at).trim().toLowerCase();
      const v = part.slice(at + 1).trim();
      if (k) out[k] = v;
    }
    return out;
  }

  // <style> blocks: only simple ".class { }" / "tag { }" rules are honoured.
  function svgParseStyleSheets(text) {
    const rules = [];
    const re = /([^{}]+)\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(text))) {
      const sel = m[1].trim();
      const decls = svgStyleDecls(m[2]);
      if (!Object.keys(decls).length) continue;
      rules.push({ sel, decls });
    }
    return rules;
  }

  function svgApplyRules(rules, el, style) {
    const tag = svgName(el);
    const cls = String(el.getAttribute ? (el.getAttribute('class') || '') : '').split(/\s+/).filter(Boolean);
    const id = el.getAttribute ? (el.getAttribute('id') || '') : '';
    for (const rule of rules) {
      for (const one of rule.sel.split(',')) {
        const s = one.trim();
        if (!s) continue;
        let hit = false;
        if (s[0] === '.' && cls.indexOf(s.slice(1)) >= 0) hit = true;
        else if (s[0] === '#' && id && s.slice(1) === id) hit = true;
        else if (/^[a-z]+$/i.test(s) && s.toLowerCase() === tag) hit = true;
        if (hit) {
          const k = rule.decls;
          if (k.stroke != null) style.stroke = k.stroke;
          if (k.fill != null) { style.fill = k.fill; style.fillSet = true; }
          if (k['stroke-width'] != null) style.strokeWidth = k['stroke-width'];
          if (k['fill-rule'] != null) style.fillRule = k['fill-rule'];
          if (k['text-anchor'] != null) style.textAnchor = k['text-anchor'];
          if (k.display != null) style.display = k.display;
          if (k.visibility != null) style.visibility = k.visibility;
          if (k.opacity != null) style.opacity = k.opacity;
        }
      }
    }
  }

  function svgStyleFor(el, parent, rules) {
    const st = {
      stroke: parent.stroke, fill: parent.fill, fillSet: !!parent.fillSet,
      strokeWidth: parent.strokeWidth, fillRule: parent.fillRule,
      fontSize: parent.fontSize, textAnchor: parent.textAnchor,
      display: parent.display, visibility: parent.visibility, opacity: parent.opacity
    };
    const attr = (k) => (el.getAttribute && el.hasAttribute && el.hasAttribute(k) ? el.getAttribute(k) : null);
    const keys = {
      stroke: 'stroke', fill: 'fill', 'stroke-width': 'strokeWidth',
      'fill-rule': 'fillRule', 'font-size': 'fontSize',
      'text-anchor': 'textAnchor',
      display: 'display', visibility: 'visibility', opacity: 'opacity'
    };
    for (const k in keys) {
      const v = attr(k);
      if (v != null) {
        st[keys[k]] = v;
        if (keys[k] === 'fill') st.fillSet = true;
      }
    }
    if (rules && rules.length) svgApplyRules(rules, el, st);
    const inline = attr('style');
    if (inline) {
      const d = svgStyleDecls(inline);
      if (d.stroke != null) st.stroke = d.stroke;
      if (d.fill != null) st.fill = d.fill;
      if (d.fill != null) st.fillSet = true;
      if (d['stroke-width'] != null) st.strokeWidth = d['stroke-width'];
      if (d['fill-rule'] != null) st.fillRule = d['fill-rule'];
      if (d['font-size'] != null) st.fontSize = d['font-size'];
      if (d['text-anchor'] != null) st.textAnchor = d['text-anchor'];
      if (d.display != null) st.display = d.display;
      if (d.visibility != null) st.visibility = d.visibility;
      if (d.opacity != null) st.opacity = d.opacity;
    }
    return st;
  }

  function svgHidden(style) {
    if (String(style.display || '').toLowerCase() === 'none') return true;
    if (String(style.visibility || '').toLowerCase() === 'hidden') return true;
    if (style.opacity != null && parseFloat(style.opacity) === 0) return true;
    return false;
  }

  // --- tree walker -------------------------------------------------------------
  // Everything lands in ctx.items as { subpaths, color, filled, group, clip } with
  // world coordinates already baked.
  function svgLocalId(el) {
    return el && el.getAttribute ? (el.getAttribute('id') || '') : '';
  }

  function svgHref(el) {
    const raw = (el.getAttribute && (el.getAttribute('href') || el.getAttribute('xlink:href'))) || '';
    return raw[0] === '#' ? raw.slice(1) : '';
  }

  function svgPointsAttr(raw) {
    const nums = String(raw || '').match(/-?[\d.]+(?:e[-+]?\d+)?/g);
    if (!nums) return [];
    const pts = [];
    for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: +nums[i], y: +nums[i + 1] });
    return pts;
  }

  function svgRoundRectSegs(x, y, w, h, rx, ry) {
    const segs = [];
    if (!(w > 0) || !(h > 0)) return segs;
    rx = Math.max(0, Math.min(rx == null ? 0 : rx, w / 2));
    ry = Math.max(0, Math.min(ry == null ? rx : ry, h / 2));
    segs.push({ t: 'M', p: { x: x + rx, y } });
    if (rx > 0 && ry > 0) {
      segs.push({ t: 'L', p: { x: x + w - rx, y } });
      segs.push(...svgArcToCubics(x + w - rx, y, rx, ry, 0, false, true, x + w, y + ry));
      segs.push({ t: 'L', p: { x: x + w, y: y + h - ry } });
      segs.push(...svgArcToCubics(x + w, y + h - ry, rx, ry, 0, false, true, x + w - rx, y + h));
      segs.push({ t: 'L', p: { x: x + rx, y: y + h } });
      segs.push(...svgArcToCubics(x + rx, y + h, rx, ry, 0, false, true, x, y + h - ry));
      segs.push({ t: 'L', p: { x, y: y + ry } });
      segs.push(...svgArcToCubics(x, y + ry, rx, ry, 0, false, true, x + rx, y));
    } else {
      segs.push({ t: 'L', p: { x: x + w, y } }, { t: 'L', p: { x: x + w, y: y + h } },
        { t: 'L', p: { x, y: y + h } });
    }
    segs.push({ t: 'Z' });
    return segs;
  }

  function svgEllipseSegs(cx, cy, rx, ry) {
    const k = 0.5522847498307936;
    const ox = rx * k, oy = ry * k;
    return [
      { t: 'M', p: { x: cx + rx, y: cy } },
      { t: 'C', from: { x: cx + rx, y: cy }, c1: { x: cx + rx, y: cy + oy }, c2: { x: cx + ox, y: cy + ry }, p: { x: cx, y: cy + ry } },
      { t: 'C', from: { x: cx, y: cy + ry }, c1: { x: cx - ox, y: cy + ry }, c2: { x: cx - rx, y: cy + oy }, p: { x: cx - rx, y: cy } },
      { t: 'C', from: { x: cx - rx, y: cy }, c1: { x: cx - rx, y: cy - oy }, c2: { x: cx - ox, y: cy - ry }, p: { x: cx, y: cy - ry } },
      { t: 'C', from: { x: cx, y: cy - ry }, c1: { x: cx + ox, y: cy - ry }, c2: { x: cx + rx, y: cy - oy }, p: { x: cx + rx, y: cy } },
      { t: 'Z' }
    ];
  }

  function svgShapeSegs(el) {
    const tag = svgName(el);
    const a = (k, d) => {
      const v = el.getAttribute(k);
      if (v == null || v === '') return d;
      const n = parseFloat(v);
      return isFinite(n) ? n : d;
    };
    if (tag === 'path') return svgPathSegments(el.getAttribute('d') || '');
    if (tag === 'polyline' || tag === 'polygon') {
      const pts = svgPointsAttr(el.getAttribute('points'));
      if (pts.length < 2) return [];
      const segs = [{ t: 'M', p: pts[0] }];
      for (let i = 1; i < pts.length; i++) segs.push({ t: 'L', p: pts[i] });
      if (tag === 'polygon') segs.push({ t: 'Z' });
      return segs;
    }
    if (tag === 'line') {
      return [{ t: 'M', p: { x: a('x1', 0), y: a('y1', 0) } }, { t: 'L', p: { x: a('x2', 0), y: a('y2', 0) } }];
    }
    if (tag === 'rect') {
      const rxAttr = el.hasAttribute('rx') ? a('rx', 0) : null;
      const ryAttr = el.hasAttribute('ry') ? a('ry', 0) : null;
      return svgRoundRectSegs(a('x', 0), a('y', 0), a('width', 0), a('height', 0),
        rxAttr == null ? ryAttr : rxAttr, ryAttr == null ? rxAttr : ryAttr);
    }
    if (tag === 'ellipse') return svgEllipseSegs(a('cx', 0), a('cy', 0), a('rx', 0), a('ry', 0));
    if (tag === 'circle') { const r = a('r', 0); return svgEllipseSegs(a('cx', 0), a('cy', 0), r, r); }
    if (tag === 'text' || tag === 'tspan' || tag === 'textpath') return [];
    return [];
  }

  const SVG_SHAPES = { path: 1, polyline: 1, polygon: 1, line: 1, rect: 1, circle: 1, ellipse: 1 };
  const SVG_CONTAINERS = { g: 1, svg: 1, a: 1, switch: 1, symbol: 1, defs: 1, clippath: 1, marker: 1, mask: 1, pattern: 1 };

  function svgWalk(el, ctx, ctm, parentStyle, groupTag, depth) {
    if (!el || depth > 40) return;
    const tag = svgName(el);
    if (tag === 'title' || tag === 'desc' || tag === 'metadata' || tag === 'style') return;

    const style = svgStyleFor(el, parentStyle, ctx.rules);
    if (svgHidden(style)) return;

    let local = parseTransformList(el.getAttribute && el.getAttribute('transform'));
    if (tag === 'use') {
      const x = parseFloat(el.getAttribute('x') || '0') || 0;
      const y = parseFloat(el.getAttribute('y') || '0') || 0;
      local = matMul(local, [1, 0, 0, 1, x, y]);
    }
    const m = matMul(ctm, local);

    // a group may name itself, that is what the group tag / framed object uses
    let group = groupTag;
    if (tag === 'g' && !group) {
      ctx.groupSeq++;
      group = ctx.prefix + 'g' + ctx.groupSeq;
      const label = (el.getAttribute('inkscape:label') || el.getAttribute('id') || '').trim();
      ctx.groupNames[group] = label;
    }

    let clip = null;
    const clipAttr = el.getAttribute && el.getAttribute('clip-path');
    if (clipAttr) clip = svgResolveClip(clipAttr, ctx, m, el);

    if (SVG_SHAPES[tag]) {
      const strokeHex = svgColorToHex(style.stroke);
      const fillHex = svgColorToHex(style.fill);
      const filled = !!fillHex && style.fillSet === true;
      const color = strokeHex || fillHex || '#000000';
      const num = (k, d) => {
        const v = parseFloat(el.getAttribute(k));
        return isFinite(v) ? v : d;
      };

      if (tag === 'circle') {
        // A circle stays a circle only under a similarity transform; a squashed one
        // becomes four cubic pieces.
        const cx = num('cx', 0), cy = num('cy', 0), r = num('r', 0);
        if (r > 0) {
          if (matIsSimilarity(m)) {
            ctx.items.push({
              kind: 'circle', c: matApply(m, { x: cx, y: cy }), r: r * Math.hypot(m[0], m[1]),
              color, filled, group, clip, source: tag
            });
          } else {
            const flat = svgSegmentsToSubpaths(svgEllipseSegs(cx, cy, r, r), m);
            if (flat.length) ctx.items.push({ kind: 'paths', subpaths: flat, color, filled, group, clip, source: tag });
          }
          ctx.colors.set(color, (ctx.colors.get(color) || 0) + 1);
        }
        return;
      }

      const subs = svgSegmentsToSubpaths(svgShapeSegs(el), m);
      if (subs.length) {
        ctx.items.push({ kind: 'paths', subpaths: subs, color, filled, group, clip, source: tag });
        ctx.colors.set(color, (ctx.colors.get(color) || 0) + 1);
      }
      return;
    }

    if (tag === 'text') {
      // SVG text becomes a note (comment) item. The anchor is the element's
      // x/y in its own user space, mapped through the CTM to world mm. The
      // font size is a CSS length: physical units (mm/pt/...) are absolute,
      // unitless/px values are user units scaled by the CTM.
      if (svgHidden(style)) return;
      const raw = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!raw) { ctx.skipped.text++; return; }
      const x = parseFloat(el.getAttribute('x') || '0') || 0;
      const y = parseFloat(el.getAttribute('y') || '0') || 0;
      const p = matApply(m, { x, y });
      const fsRaw = String(style.fontSize || '16').trim();
      const fsNum = parseFloat(fsRaw);
      const mScale = Math.hypot(m[0], m[1]) || 1;
      const size = /(mm|cm|in|pt|pc)$/i.test(fsRaw)
        ? svgLenToMm(fsRaw)
        : (isFinite(fsNum) ? fsNum : 16) * mScale;
      const color = svgColorToHex(style.fill) || '#000000';
      // SVG text-anchor: start|middle|end -> left|center|right (kept through import)
      const anchorRaw = String(el.getAttribute('text-anchor') || style.textAnchor || '').toLowerCase();
      const anchor = anchorRaw === 'middle' ? 'center'
        : anchorRaw === 'end' ? 'right' : 'left';
      // SVG y is the baseline; a text frame hangs from its top-left. Lift the
      // anchor to the cap line along the text's own up axis, and hand the
      // rotated axes to the text object as its dir — otherwise a rotate(-90)
      // label imports flat, only its anchor moved.
      // CTM column 0 is the text-flow axis (u); column 2 is SVG's DOWN axis,
      // but the text frame wants UP (addImportedTextObject builds the height
      // point at -v, so v must point up). Negate it or the frame's handedness
      // flips and the glyphs render mirrored.
      let ux = m[0], uy = m[1];
      let vx = -m[2], vy = -m[3];
      const ul = Math.hypot(ux, uy) || 1;
      const vl = Math.hypot(vx, vy) || 1;
      ux /= ul; uy /= ul; vx /= vl; vy /= vl;
      const capLift = size * 0.75;
      ctx.items.push({ kind: 'note', x: p.x + vx * capLift, y: p.y + vy * capLift,
        text: raw, size, color, group, source: 'text', anchor,
        dir: { ux, uy, vx, vy } });
      ctx.colors.set(color, (ctx.colors.get(color) || 0) + 1);
      ctx.textCount = (ctx.textCount || 0) + 1;
      return;
    }
    if (tag === 'image') { ctx.skipped.image++; return; }
    if (tag === 'use') {
      const id = svgHref(el);
      const target = id && ctx.byId.get(id);
      if (target && ctx.useDepth < 12) {
        ctx.useDepth++;
        svgWalk(target, ctx, m, style, group, depth + 1);
        ctx.useDepth--;
      } else if (!target) ctx.skipped.use++;
      return;
    }

    if (tag === 'defs' || tag === 'symbol' || tag === 'clippath' || tag === 'marker' ||
      tag === 'mask' || tag === 'pattern' || tag === 'lineargradient' || tag === 'radialgradient') {
      return;                                  // only reachable through <use>
    }
    // What Inkscape puts on the clipboard: the bbox of the copy plus the originals
    // of any linked duplicates, which the <use> elements in the sibling groups
    // point at. A defs block in disguise — walked as a drawing it pastes clones twice.
    if (tag === 'clipboard') return;

    const kids = el.childNodes || [];
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      if (kid.nodeType === 3) continue;         // text nodes
      svgWalk(kid, ctx, m, style, group, depth + 1);
    }
  }

  // clip-path="url(#id)": the clip outline is collected in world space, the caller
  // intersects it with Clipper.
  function svgResolveClip(attr, ctx, ctm, owner) {
    const m = String(attr).match(/url\(\s*['"]?#([^)'"]+)/);
    if (!m) return null;
    const node = ctx.byId.get(m[1]);
    if (!node) return null;
    const units = (node.getAttribute('clipPathUnits') || 'userSpaceOnUse').trim();
    let base = ctm;
    if (units === 'objectBoundingBox') {
      const b = svgOwnBBox(owner);
      if (!b) return null;
      base = matMul(ctm, [b.w, 0, 0, b.h, b.x, b.y]);
    }
    const subpaths = [];
    const collect = (el, ctm2, depth) => {
      if (!el || depth > 12) return;
      const tag = svgName(el);
      if (SVG_SHAPES[tag]) {
        const m2 = matMul(ctm2, parseTransformList(el.getAttribute && el.getAttribute('transform')));
        for (const sub of svgSegmentsToSubpaths(svgShapeSegs(el), m2)) subpaths.push(sub);
        return;
      }
      const kids = el.childNodes || [];
      for (let i = 0; i < kids.length; i++) {
        const kid = kids[i];
        if (kid.nodeType === 3) continue;
        const t = svgName(kid);
        if (t === 'defs') continue;
        const m3 = matMul(ctm2, parseTransformList(kid.getAttribute && kid.getAttribute('transform')));
        if (SVG_SHAPES[t]) {
          for (const sub of svgSegmentsToSubpaths(svgShapeSegs(kid), m3)) subpaths.push(sub);
        } else collect(kid, ctm2, depth + 1);
      }
    };
    collect(node, base, 0);
    return subpaths.length ? subpaths : null;
  }

  function svgOwnBBox(el) {
    const tag = svgName(el);
    const num = (k, d) => {
      const v = parseFloat(el.getAttribute(k));
      return isFinite(v) ? v : d;
    };
    if (tag === 'rect') return { x: num('x', 0), y: num('y', 0), w: num('width', 0), h: num('height', 0) };
    if (tag === 'circle') { const r = num('r', 0); return { x: num('cx', 0) - r, y: num('cy', 0) - r, w: 2 * r, h: 2 * r }; }
    if (tag === 'ellipse') {
      const rx = num('rx', 0), ry = num('ry', 0);
      return { x: num('cx', 0) - rx, y: num('cy', 0) - ry, w: 2 * rx, h: 2 * ry };
    }
    return null;
  }

  // Flatten a subpath to a polygon (for clipping / measurement).
  function svgSubpathPolygon(sub, steps) {
    const n = Math.max(6, steps || 10);
    const out = [];
    const nodes = sub.nodes;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      const b = nodes[(i + 1) % nodes.length];
      if (!(sub.closed) && i === nodes.length - 1) break;
      out.push({ x: a.x, y: a.y });
      if (a.o || b.i) {
        const c1 = a.o || a;
        const c2 = b.i || b;
        for (let s = 1; s < n; s++) {
          const t = s / n, u = 1 - t;
          out.push({
            x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
            y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y
          });
        }
      }
    }
    return out;
  }

  // Real clip: intersection of the shape and its clip outline. Runs on the
  // exact engine (PathBool) — the input subpaths are flattened polygons, but
  // the operation itself keeps full float precision instead of Clipper's
  // 0.001 mm integer grid.
  function svgClipSubpaths(subpaths, clipSubpaths) {
    const PB = pathBoolLib();
    if (!PB) return null;
    const toPath = (subs) => subs
      .filter(s => s.closed && s.nodes.length >= 3)
      .map(s => {
        // curves flatten first (same as the Clipper version): the clip itself
        // runs on polygons, at full float precision
        const pts = svgSubpathPolygon(s, 12);
        if (pts.length < 3) return null;
        return [...PB.pathFromCommands([
          ['M', [pts[0].x, pts[0].y]],
          ...pts.slice(1).map(p => ['L', [p.x, p.y]]),
          ['Z']
        ])];
      })
      .filter(Boolean);
    const subject = toPath(subpaths);
    const clipPaths = toPath(clipSubpaths);
    if (!subject.length || !clipPaths.length) return [];
    // all subject rings travel as ONE path (union by NonZero), all clip rings
    // as the other — the same subject ∩ clip semantics as the Clipper version
    const result = (() => {
      try {
        return new PB.PathBoolean([
          { path: subject.flat(), fillRule: PB.FillRule.NonZero },
          { path: clipPaths.flat(), fillRule: PB.FillRule.NonZero }
        ]).get(PB.PathBooleanOperation.Intersection);
      } catch (err) {
        console.warn('PathBool clip failed:', err);
        return null;
      }
    })();
    if (!result) return null;
    // split the result back into subpaths and hand them out as polyline nodes
    const out = [];
    for (const path of result) {
      let cur = null;
      for (const seg of path) {
        const st = seg[1];
        const en = seg[0] === 'L' ? seg[2]
          : seg[0] === 'C' ? seg[4]
          : seg[0] === 'Q' ? seg[3] : seg[7];
        if (!cur || Math.hypot(cur[cur.length - 1].x - st[0], cur[cur.length - 1].y - st[1]) > 1e-6) {
          if (cur && cur.length >= 3) out.push({ nodes: cur, closed: true, curved: false });
          cur = [{ x: st[0], y: st[1], i: null, o: null }];
        }
        cur.push({ x: en[0], y: en[1], i: null, o: null });
      }
      if (cur && cur.length >= 3) out.push({ nodes: cur, closed: true, curved: false });
    }
    return out;
  }

  // --- document level ----------------------------------------------------------
  const SVG_DEFAULT_STYLE = {
    stroke: 'none', fill: '#000000', fillSet: false, strokeWidth: '1', fillRule: 'nonzero',
    fontSize: '16', display: null, visibility: null, opacity: null
  };

  function svgCollectBounds(items) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const put = (x, y) => {
      if (!isFinite(x) || !isFinite(y)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };
    for (const item of items) {
      if (item.kind === 'note') {
        put(item.x, item.y);
        continue;
      }
      if (item.kind === 'circle') {
        put(item.c.x - item.r, item.c.y - item.r);
        put(item.c.x + item.r, item.c.y + item.r);
      } else {
        for (const sub of (item.subpaths || [])) {
          for (const n of sub.nodes) {
            put(n.x, n.y);
            if (n.i) put(n.i.x, n.i.y);
            if (n.o) put(n.o.x, n.o.y);
          }
        }
      }
    }
    if (!isFinite(minX)) return null;
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }

  // Parse an SVG string into world-space items (no document changes yet).
  function svgImportParse(text, opts) {
    const o = opts || {};
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(text || ''), 'image/svg+xml');
    const err = doc.getElementsByTagName('parsererror');
    if (err && err.length) throw new Error('SVG could not be parsed');
    const root = doc.documentElement;
    if (!root || svgName(root) !== 'svg') throw new Error('Not an SVG document');

    const byId = new Map();
    const styleNodes = [];
    // Inkscape signs its documents with an inkscape:version attribute on the root
    // (kept on clipboard payloads too) and may add an <inkscape:clipboard> node;
    // either marks this payload as coming from the Inkscape editor.
    let isInkscapeClipboard = false;
    const rootVersion = root.getAttribute && root.getAttribute('inkscape:version');
    if (rootVersion) isInkscapeClipboard = true;
    const all = root.getElementsByTagName('*');
    for (let i = 0; i < all.length; i++) {
      const id = svgLocalId(all[i]);
      if (id && !byId.has(id)) byId.set(id, all[i]);
      if (svgName(all[i]) === 'style') styleNodes.push(all[i]);
      if (!isInkscapeClipboard && svgName(all[i]) === 'clipboard') isInkscapeClipboard = true;
    }
    let rules = [];
    for (let i = 0; i < styleNodes.length; i++) {
      rules = rules.concat(svgParseStyleSheets(styleNodes[i].textContent || ''));
    }

    // user units -> mm, and flip Y so the sketch stays Y-up
    const vbRaw = String(root.getAttribute('viewBox') || '').trim();
    const vb = vbRaw ? vbRaw.split(/[\s,]+/).map(Number) : null;
    const wMm = svgLenToMm(root.getAttribute('width'));
    const hMm = svgLenToMm(root.getAttribute('height'));
    let scale = 1;
    if (vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
      if (wMm > 0) scale = wMm / vb[2];
      else if (hMm > 0) scale = hMm / vb[3];
    } else if (!vb && (wMm > 0 || hMm > 0)) {
      // No viewBox: one user unit equals one unit of the root width/height. A
      // px (or unitless) size puts the drawing in CSS pixels; a physical size
      // means the coordinates already live in that physical unit.
      const rawUnit = String(root.getAttribute('width') || root.getAttribute('height') || '').trim();
      const unitMatch = rawUnit.match(/[a-z%]*$/i);
      const unit = (unitMatch && unitMatch[0]) ? unitMatch[0].toLowerCase() : 'px';
      scale = (unit && unit !== 'px' && SVG_MM_PER[unit] != null) ? SVG_MM_PER[unit] : SVG_MM_PER.px;
      pasteTrace('no viewBox: width unit', unit, '-> scale', scale);
    }
    // The Inkscape clipboard markup keeps only the viewBox and drops the root
    // width/height, so its user units are CSS pixels (96 dpi for Inkscape >=
    // 0.92). A shape authored in mm then needs the px→mm step, otherwise a
    // 100 mm copy lands as ~378 mm (one user unit read as one millimetre).
    if (isInkscapeClipboard &&
        (!wMm || wMm <= 0) && (!hMm || hMm <= 0) &&
        vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
      scale = SVG_MM_PER.px;                    // 25.4 / 96
      pasteTrace('Inkscape clipboard has no root width/height — using CSS px scale', scale);
    } else {
      pasteTrace('svg root: width=', root.getAttribute('width'), 'height=', root.getAttribute('height'),
        'viewBox=', root.getAttribute('viewBox'), 'inkscape?', isInkscapeClipboard,
        'scale=', scale);
    }
    if (isFinite(o.scale) && o.scale > 0) scale *= o.scale;
    const vbX = vb && isFinite(vb[0]) ? vb[0] : 0;
    const vbY = vb && isFinite(vb[1]) ? vb[1] : 0;
    // The sketch is Y-down (screen/SVG convention) — a file SVG maps straight
    // in, no flip. o.flipY === false reads the SVG AS Y-up (AI-authored
    // drawings): y = -scale*(y - vbY) mirrors into the sketch frame.
    const base = o.flipY === false
      ? [scale, 0, 0, -scale, -vbX * scale, vbY * scale]
      : [scale, 0, 0, scale, -vbX * scale, -vbY * scale];

    const ctx = {
      rules,
      byId,
      items: [],
      colors: new Map(),
      skipped: { text: 0, image: 0, use: 0, clip: 0 },
      groupSeq: 0,
      groupNames: {},
      useDepth: 0,
      prefix: o.prefix || 'imp'
    };

    if (String(root.getAttribute('display') || '') === 'none' ||
      String(root.getAttribute('visibility') || '') === 'hidden') {
      throw new Error('SVG is hidden');
    }

    svgWalk(root, ctx, base, SVG_DEFAULT_STYLE, null, 0);

    let segments = 0;
    for (const item of ctx.items) {
      if (item.kind === 'circle') { segments += 4; continue; }
      for (const sub of (item.subpaths || [])) segments += Math.max(1, sub.nodes.length);
    }
    const bounds = svgCollectBounds(ctx.items);
    const colors = Array.from(ctx.colors.entries()).map(([hex, count]) => ({ hex, count }))
      .sort((a, b) => b.count - a.count);
    return {
      items: ctx.items,
      bounds: bounds,
      scale: scale,
      mmW: bounds ? bounds.w : 0,
      mmH: bounds ? bounds.h : 0,
      colorList: colors,
      segments: segments,
      skipped: ctx.skipped,
      textCount: ctx.textCount || 0,
      groupNames: ctx.groupNames,
      groupCount: Object.keys(ctx.groupNames).length
    };
  }


  function svgImportInsert(ir, opts) {
    const o = opts || {};
    const fillMode = o.fillMode || 'gray';
    const colorMap = o.colorMap || {};
    const keepGroups = !!o.keepGroups;
    const target = o.center || s2w(_H.W / 2, _H.H / 2);
    const bb = ir.bounds || { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    const off = { x: target.x - (bb.minX + bb.maxX) / 2, y: target.y - (bb.minY + bb.maxY) / 2 };
    if (o.avoidExisting) {
      const cl = importClearanceOffset(
        bb.minX + off.x, bb.minY + off.y, bb.maxX + off.x, bb.maxY + off.y);
      off.x += cl.dx;
      off.y += cl.dy;
    }

    const cache = new Map();
    const mkPoint = (x, y) => {
      const key = Math.round(x * 1e6) + ',' + Math.round(y * 1e6);
      if (cache.has(key)) return cache.get(key);
      const id = privatePoint(x, y);
      cache.set(key, id);
      return id;
    };
    const colorOfSrc = (hex) => colorMap[hex] || importColorNormalized(hex);
    const made = { entities: [], groups: new Set(), lines: 0, splines: 0, circles: 0, framed: 0, notes: 0, openLines: [] };
    const groupBag = new Map();

    const tagEntity = (ent, item) => {
      if (item.group) {
        ent.group = item.group;
        made.groups.add(item.group);
      }
      return ent;
    };

    const addSubpaths = (subs, item, forceFlat) => {
      let firstId = null;
      for (const sub of subs) {
        if (!sub.nodes || sub.nodes.length < 2) continue;
        // A path that stops within the join tolerance of where it began is closed,
        // whichever way the exporter wrote it (Z, or just a hairline gap).
        const subFirst = sub.nodes[0];
        const subLast = sub.nodes[sub.nodes.length - 1];
        const nearClosed = !sub.closed && sub.nodes.length > 2 &&
          Math.hypot(subFirst.x - subLast.x, subFirst.y - subLast.y) < _H.JOIN_TOL;
        const isClosed = !!sub.closed || nearClosed;
        if (sub.curved && !forceFlat) {
          const pids = sub.nodes.map(n => mkPoint(n.x + off.x, n.y + off.y));
          if (new Set(pids).size < 2) continue;
          const hs = { o: [], i: [] };
          for (const n of sub.nodes) {
            hs.o.push(n.o ? { x: n.o.x + off.x, y: n.o.y + off.y } : null);
            hs.i.push(n.i ? { x: n.i.x + off.x, y: n.i.y + off.y } : null);
          }
          const id = newId();
          _H.state.entities[id] = tagEntity({
            id, type: 'spline', pts: pids, hs, closed: isClosed,
            color: item.color, layer: ui.activeLayer
          }, item);
          if (!firstId) firstId = id;
          made.entities.push(id);
          made.splines++;
          continue;
        }
        const pids = sub.nodes.map(n => mkPoint(n.x + off.x, n.y + off.y));
        const chain = isClosed ? pids.concat([pids[0]]) : pids;
        // Closed subpaths are already complete loops: their edges are locked
        // out of endpoint joining, so a shared vertex/edge between two shapes
        // never welds them into one mixed contour. Only open chains join.
        for (let i = 1; i < chain.length; i++) {
          if (chain[i - 1] === chain[i]) continue;
          const id = newId();
          _H.state.entities[id] = tagEntity({
            id, type: 'line', a: chain[i - 1], b: chain[i],
            color: item.color, layer: ui.activeLayer
          }, item);
          if (!firstId) firstId = id;
          made.entities.push(id);
          made.lines++;
          if (!isClosed) made.openLines.push(id);
        }
      }
      if (firstId && item.filled && fillMode !== 'ignore') _H.state.entities[firstId].fill = fillMode;
      return firstId;
    };

    for (const item of ir.items) {
      const color = colorOfSrc(item.color);
      const meta = { color, filled: item.filled, group: keepGroups ? null : item.group };

      if (item.kind === 'note') {
        const text = String(item.text || '').slice(0, 500);
        if (!text) continue;
        if (o.textMode === 'skip') continue;
        if (o.textMode === 'text') {
          const d = item.dir || { ux: 1, uy: 0, vx: 0, vy: -1 };
          const id = addImportedTextObject(item.x + off.x, item.y + off.y, text,
            item.size || 5, d, item.anchor);
          made.entities.push(id);
          made.framed++;
        } else {
          const pid = mkPoint(item.x + off.x, item.y + off.y);
          const id = newId();
          _H.state.entities[id] = { id, type: 'note', p: pid, text, layer: ui.activeLayer };
          made.entities.push(id);
          made.notes++;
        }
        continue;
      }

      if (item.kind === 'circle') {
        const cid = mkPoint(item.c.x + off.x, item.c.y + off.y);
        const id = newId();
        _H.state.entities[id] = tagEntity({
          id, type: 'circle', c: cid, r: item.r, color, layer: ui.activeLayer
        }, meta);
        if (item.filled && fillMode !== 'ignore') _H.state.entities[id].fill = fillMode;
        made.entities.push(id);
        made.circles++;
        continue;
      }

      let subs = item.subpaths || [];
      if (item.clip && subs.length) {
        const clipped = svgClipSubpaths(subs, item.clip);
        if (clipped) subs = clipped; else ir.skipped.clip++;
      }
      if (!subs.length) continue;

      if (keepGroups && item.group) {
        const bag = groupBag.get(item.group) || { color, filled: false, contours: [], curves: [] };
        bag.filled = bag.filled || item.filled;
        for (const sub of subs) {
          const pts = svgSubpathPolygon(sub, 12).map(p => ({ x: p.x + off.x, y: p.y + off.y }));
          if (pts.length >= 2) bag.contours.push({ pts, closed: !!sub.closed });
          // keep the real curve data (or the exact polyline) of every subpath,
          // so Ctrl+Shift+G can rebuild the original shapes instead of a flat
          // approximation of them
          bag.curves.push(sub.curved ? {
            closed: !!sub.closed,
            curved: true,
            nodes: sub.nodes.map(n => ({
              x: n.x + off.x, y: n.y + off.y,
              o: n.o ? { x: n.o.x + off.x, y: n.o.y + off.y } : null,
              i: n.i ? { x: n.i.x + off.x, y: n.i.y + off.y } : null
            }))
          } : {
            closed: !!sub.closed,
            curved: false,
            nodes: sub.nodes.map(n => ({ x: n.x + off.x, y: n.y + off.y, o: null, i: null }))
          });
        }
        groupBag.set(item.group, bag);
        continue;
      }

      addSubpaths(subs, meta, false);
    }

    for (const [group, bag] of groupBag) {
      if (!bag.contours.length) continue;
      const id = addFramedObject(bag.contours, {
        color: bag.color,
        layer: ui.activeLayer,
        name: ir.groupNames[group] || '',
        tol: _H.ART_TOL_MM
      });
      if (id != null) {
        const ent = _H.state.entities[id];
        if (ent) {
          ent.group = group;
          if (bag.filled && fillMode !== 'ignore') ent.fill = fillMode;
        }
        made.entities.push(id);
        made.groups.add(group);
        made.framed++;
      }
    }

    // connect same-colour segments that meet within the join tolerance (SVG
    // often arrives as many tiny open paths; Settings > Geometry > Join
    // imported points). Closed subpaths are already loops and stay locked out.
    if (settings.joinImportAuto !== 'off' && made.openLines.length >= 2) joinImportedSegments(made.openLines, settings.joinImportTol);

    return made;
  }

  // --- dialog -------------------------------------------------------------------
  let svgImportJob = null;

  function openSvgImport(file) {
    file.text().then(async (text) => {
      if (/clipPath|clip-path/i.test(text) && window.MiniSketchLoader && !window.PathBool) {
        try { await window.MiniSketchLoader.bundle('pathbool'); } catch (err) { /* fallback without clip */ }
      }
      let ir = null;
      try {
        ir = svgImportParse(text, { prefix: 'i' + Date.now().toString(36) + '-' });
      } catch (err) {
        toast('That SVG could not be read (' + (err && err.message ? err.message : 'parse error') + ')');
        return;
      }
      if (!ir.items.length) {
        const bits = [];
        if (ir.skipped.text) bits.push(ir.skipped.text + ' text');
        if (ir.skipped.image) bits.push(ir.skipped.image + ' image');
        toast('No vector shapes found' + (bits.length ? ' (skipped ' + bits.join(', ') + ')' : ''));
        return;
      }
      const modal = await _H.ensureModal('svg-import-modal');
      svgImportJob = { name: file.name, ir: ir };
      buildSvgImportDialog();
      if (modal) modal.classList.remove('hidden');
    }).catch(() => toast('Could not read that file'));
  }

  function closeSvgImport() {
    const modal = document.getElementById('svg-import-modal');
    if (modal) modal.classList.add('hidden');
    svgImportJob = null;
  }

  function buildSvgImportDialog() {
    const job = svgImportJob;
    if (!job) return;
    const ir = job.ir;
    const nameEl = document.getElementById('imp-file');
    if (nameEl) nameEl.textContent = job.name;

    const bits = [];
    bits.push(fmt(ir.mmW) + ' × ' + fmt(ir.mmH) + ' mm');
    bits.push(ir.items.length + (ir.items.length === 1 ? ' shape' : ' shapes'));
    if (ir.segments) bits.push(ir.segments + ' segments');
    if (ir.groupCount) bits.push(ir.groupCount + (ir.groupCount === 1 ? ' group' : ' groups'));
    if (ir.textCount) bits.push(ir.textCount + ' text');
    if (ir.skipped.text) bits.push(ir.skipped.text + ' text skipped');
    if (ir.skipped.image) bits.push(ir.skipped.image + ' image skipped');
    if (ir.skipped.use) bits.push(ir.skipped.use + ' unresolved use');
    const sumEl = document.getElementById('imp-summary');
    if (sumEl) sumEl.textContent = bits.join(' · ');
    const warnEl = document.getElementById('imp-warn');
    if (warnEl) {
      const heavy = ir.segments > 8000;
      warnEl.hidden = !heavy;
      warnEl.textContent = heavy
        ? 'Large file: ' + ir.segments + ' segments. The window will freeze for a few seconds while it is built — turn "keep each group as one object" on to make it much lighter.'
        : '';
    }

    const host = document.getElementById('imp-colors');
    if (host) {
      host.innerHTML = '';
      for (const entry of ir.colorList) {
        const row = document.createElement('label');
        row.className = 'imp-color';
        const sw = document.createElement('i');
        sw.className = 'imp-swatch';
        sw.style.background = entry.hex;
        const code = document.createElement('code');
        code.textContent = entry.hex;
        const count = document.createElement('span');
        count.className = 'imp-count';
        count.textContent = entry.count + '×';
        const sel = document.createElement('select');
        sel.dataset.src = entry.hex;
        const picked = nearestCncColor(entry.hex);
        for (const c of COLORS) {
          const opt = document.createElement('option');
          opt.value = c.value;
          opt.textContent = c.name;
          if (c.value === picked) opt.selected = true;
          sel.appendChild(opt);
        }
        row.appendChild(sw);
        row.appendChild(code);
        row.appendChild(count);
        row.appendChild(sel);
        host.appendChild(row);
      }
      if (!ir.colorList.length) {
        const none = document.createElement('div');
        none.className = 'imp-count';
        none.textContent = 'No stroke or fill colours — everything comes in as cut (black).';
        host.appendChild(none);
      }
    }
  }

  async function runSvgImport() {
    const job = svgImportJob;
    if (!job) return;
    const keepGroups = !!(document.getElementById('imp-keep-groups') || {}).checked;
    const fillEl = document.getElementById('imp-fill');
    const fillMode = fillEl ? fillEl.value : 'gray';
    const textEl = document.getElementById('imp-text-mode');
    const textMode = textEl ? textEl.value : 'comment';
    // text objects need the real face before the first render, or the glyphs
    // only show up on the next repaint
    if (textMode === 'text' && window.MiniSketchFonts) {
      await window.MiniSketchFonts.load(TEXT_DEFAULT_FONT, 400, 'normal');
    }
    const colorMap = {};
    for (const sel of document.querySelectorAll('#imp-colors select[data-src]')) {
      colorMap[sel.dataset.src] = sel.value;
    }
    const wasEmpty = !Object.keys(_H.state.entities).length;
    pushHistory();
    let made = null;
    try {
      made = svgImportInsert(job.ir, { keepGroups, fillMode, colorMap, textMode, avoidExisting: true });
    } catch (err) {
      history.pop();
      updateHistoryButtons();
      toast('Import failed: ' + (err && err.message ? err.message : 'unknown error'));
      return;
    }
    ui.selection = made.entities.map(id => ({ kind: 'entity', id }));
    invalidateLoops();
    commit();
    if (wasEmpty) fitView();
    const parts = [];
    if (made.lines) parts.push(made.lines + ' line' + (made.lines === 1 ? '' : 's'));
    if (made.splines) parts.push(made.splines + ' curve' + (made.splines === 1 ? '' : 's'));
    if (made.circles) parts.push(made.circles + ' circle' + (made.circles === 1 ? '' : 's'));
    if (made.framed) parts.push(made.framed + ' framed object' + (made.framed === 1 ? '' : 's'));
    if (made.notes) parts.push(made.notes + ' comment' + (made.notes === 1 ? '' : 's'));
    const skipped = job.ir.skipped;
    const sk = [];
    if (skipped.text) sk.push(skipped.text + ' text');
    if (skipped.image) sk.push(skipped.image + ' image');
    if (skipped.clip) sk.push(skipped.clip + ' clip could not be cut');
    toast('Imported ' + (parts.length ? parts.join(' · ') : 'nothing') +
      (made.groups.size ? ' · ' + made.groups.size + ' group' + (made.groups.size === 1 ? '' : 's') : '') +
      (sk.length ? ' · skipped ' + sk.join(', ') : ''));
    closeSvgImport();
  }

  function wireSvgImportModal() {
    const impCancel = document.getElementById('imp-cancel');
    if (impCancel) impCancel.addEventListener('click', closeSvgImport);
    const impRun = document.getElementById('imp-run');
    if (impRun) impRun.addEventListener('click', () => { runSvgImport(); });
  }
  if (window.MiniSketchModals) {
    window.MiniSketchModals.onMount('svg-import-modal', wireSvgImportModal);
  }

  return {
    svgImportParse,
    svgImportInsert,
    openSvgImport,
    closeSvgImport,
    runSvgImport
  };
};

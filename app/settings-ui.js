// MiniSketch lazy feature module: settings-ui
window.MiniSketchModules = window.MiniSketchModules || Object.create(null);
window.MiniSketchModules["settings-ui"] = function init_settings_ui(_H) {
  'use strict';
  const {
    settings, GOOGLE_DEFAULT_BASE, isGeminiBaseUrl, uiPrompt, saveAiProviders, toast, loadSettings, clampSetting, applySettings, saveSettings, syncWallIndicator, render, settingsDefaults
  } = _H;

  const SETTINGS_SPEC = [
    { group: 'History', key: 'undoRestoresView', label: 'Undo moves the view', unit: '',
      def: 'off', choices: [['off', 'Off \u2014 keep the camera'], ['on', 'On \u2014 restore it']], hidden: true,
      help: 'When On, Ctrl+Z / Ctrl+Shift+Z also restore the viewport that was in effect when the step was made. When Off (default) the camera stays where it is, so an undo only changes the geometry \u2014 useful for stepping back to compare a curve against its earlier shape without the view jumping. (Toggled from the Tool menu.)' },
    { group: 'Renderer', key: 'pointSize', label: 'Point size', unit: 'px',
      def: 6.4, min: 2, max: 20, step: 0.2,
      help: 'Side of the square point markers at 100% zoom.' },
    { group: 'Renderer', key: 'handleGrab', label: 'Handle grab', unit: 'px',
      def: 6, min: 0, max: 16, step: 1,
      help: 'How much closer than the point marker a Bézier control knob must be to win a click. A handle parked on top of its node sits exactly on the node, so the node would always win; this radius keeps the handle reachable. 0 disables the extra pull.' },
    { group: 'Renderer', key: 'pointZoomMin', label: 'Point min at zoom', unit: '%',
      def: 50, min: 10, max: 200, step: 5,
      help: 'Marker size follows the zoom (size x zoom) but never shrinks below this percentage of the base size.' },
    { group: 'Renderer', key: 'pointZoomMax', label: 'Point max at zoom', unit: '%',
      def: 125, min: 50, max: 500, step: 5,
      help: 'Marker size never grows beyond this percentage of the base size.' },
    { group: 'Renderer', key: 'badgeZoomMin', label: 'Badge min at zoom', unit: '%',
      def: 25, min: 5, max: 200, step: 5,
      help: 'Constraint badges and dimension labels (dim, H/V, on/M/T/=) never shrink below this percentage of their base size. Independent of the point-marker min.' },
    { group: 'Renderer', key: 'badgeZoomMax', label: 'Badge max at zoom', unit: '%',
      def: 200, min: 25, max: 500, step: 5,
      help: 'Constraint badges and dimension labels never grow beyond this percentage of their base size. Independent of the point-marker max.' },
    { group: 'Renderer', key: 'lineWidth', label: 'Line width', unit: 'px',
      def: 2, min: 0.5, max: 10, step: 0.25,
      help: 'Stroke width of the geometry at 100% zoom.' },
    { group: 'Renderer', key: 'selWidth', label: 'Selected line width', unit: 'px',
      def: 2.6, min: 0.5, max: 12, step: 0.1,
      help: 'Stroke width of a selected object at 100% zoom. A thicker stroke is easy to spot but costs fill rate on every selected shape: with hundreds selected, dropping this back toward the plain line width is the cheapest way to recover drag performance.' },
    { group: 'Renderer', key: 'partWidth', label: 'Part stroke', unit: 'px',
      def: 2, min: 0.5, max: 10, step: 0.25,
      help: 'Stroke width of assembly parts (Make part) at 100% zoom. Parts are mechanism-testing visualisation: they never cut and never export.' },
    { group: 'Renderer', key: 'lineZoomMin', label: 'Line min at zoom', unit: '%',
      def: 50, min: 10, max: 200, step: 5,
      help: 'Line width follows the zoom (width x zoom) but never drops below this percentage.' },
    { group: 'Renderer', key: 'lineZoomMax', label: 'Line max at zoom', unit: '%',
      def: 125, min: 50, max: 500, step: 5,
      help: 'Line width never grows beyond this percentage.' },
    { group: 'Renderer', key: 'renderAA', label: 'Anti-aliasing', unit: '',
      def: 'on', choices: [['on', 'Smooth'], ['off', 'Off — pixelated, faster']],
      help: 'Turning smoothing off draws at half resolution and upscales with hard pixels: visibly jagged, but cheaper to draw on big files.' },
    { group: 'Renderer', key: 'renderScale', label: 'Canvas resolution', unit: '%',
      def: '100', choices: [['100', '100'], ['75', '75'], ['50', '50']],
      help: 'Resolution of the drawing canvas. 50% fills a quarter of the pixels — the cheapest speed dial there is.' },
    { group: 'Renderer', key: 'loopTintPlain', label: 'Loop fill · plain', unit: '', text: true, def: '#16a34a',
      help: 'Base colour of an unfilled closed loop (depth 0). Deeper nested loops get brighter automatically. In dark theme this is dimmed automatically; set it to something that does not blend into your line colour.' },
    { group: 'Renderer', key: 'loopTintSel', label: 'Loop fill · selected', unit: '', text: true, def: '#2563eb',
      help: 'Base colour of a selected closed loop (depth 0).' },
    { group: 'Renderer', key: 'loopTintYellow', label: 'Loop fill · yellow', unit: '', text: true, def: '#eab308',
      help: 'Base colour for the explicit Yellow loop fill (CNC).' },
    { group: 'Renderer', key: 'loopTintGray', label: 'Loop fill · gray', unit: '', text: true, def: '#8a94a3',
      help: 'Base colour for the explicit Gray loop fill (CNC).' },
    { group: 'Renderer', key: 'loopFillCurrent', label: 'Loop fills · current layer', unit: '',
      def: 'on', choices: [['on', 'On'], ['off', 'Off']],
      help: 'Draw the interior tint / gray-yellow fill of loops on the ACTIVE layer. Turning this off removes the largest area pass for a quick A/B of drag frame time.' },
    { group: 'Renderer', key: 'loopFillOthers', label: 'Loop fills · other layers', unit: '',
      def: 'on', choices: [['on', 'On'], ['off', 'Off']],
      help: 'Draw loop fills on layers other than the active one. Off keeps the reference layers as plain outlines while the layer you work on stays filled. Dim other layers still fades whatever fills remain visible.' },
    { group: 'Renderer', key: 'loopFillScale', label: 'Loop fill resolution', unit: '%',
      def: '50', choices: [['100', '100'], ['75', '75'], ['50', '50'], ['33', '33']],
      help: 'Resolution of the offscreen loop-fill layer relative to the canvas. Fills are flat solid areas, so 50% renders a quarter of the fill pixels and is visually indistinguishable — this is the cheapest dial for drag speed (the loop fill is the biggest pass). Strokes/markers are unaffected.' },
    { group: 'Renderer', key: 'showFrameTiming', label: 'Show frame timing', unit: '', bool: true, def: false,
      help: 'Show per-frame render & draw milliseconds in the bottom status bar (developer performance diagnostic).' },
    { group: 'Geometry', key: 'bakeJoinTol', label: 'Chain tolerance', unit: 'mm',
      def: 0.1, min: 0.001, max: 5, step: 0.01,
      help: 'Ends closer than this become one node when grouping (Ctrl+G) or offsetting (Ctrl+J).' },
    { group: 'Geometry', key: 'joinTol', label: 'Join tolerance', unit: 'mm',
      def: 0.1, min: 0.001, max: 5, step: 0.01,
      help: 'The CNC tolerance: points closer than this count as one joint. Used when selecting connected geometry (N), when deciding whether an imported path is closed, and when building loops. Keep it below half your SHORTEST segment: a value larger than a segment welds its ends to the neighbours and the shape stops being a loop.' },
    { group: 'Geometry', key: 'loopCloseTol', label: 'Loop closure gap', unit: 'mm',
      def: 0.25, min: 0.01, max: 2, step: 0.01,
      help: 'Maximum gap between segment ends that loop detection still bridges into a closed loop. Customer CAD exports round coordinates, leaving 0.1-0.2 mm cracks at junctions that the CNC join tolerance (often 0.1) refuses to close — the shape then never fills or lists as a loop. Independent of the join tolerance: it only affects loop topology, never moves a point.' },
    { group: 'Geometry', key: 'joinImportAuto', label: 'Join imported points', unit: '',
      def: 'on', choices: [['on', 'On — weld same-colour ends when importing'], ['off', 'Off — import segments exactly as-is']],
      help: 'When On, PDF / SVG / DXF / CDR imports weld same-colour segment ends that meet within the join tolerance so contours arrive connected and loops close: an open end snaps onto the vertex it touches (T-junctions), otherwise the surviving point keeps its exact file position. Closed contours (rectangles, ellipses, closed paths) are already complete loops and are never welded — a shared vertex or edge between two shapes stays two independent loops instead of mixing into one contour. Then simplify drops staircase noise points whose turn is below the Ctrl+K sharp-corner angle and whose chord stays within the curve fit tolerance — corners and curve nodes keep their valid positions. Off keeps every imported segment exactly as the file describes it.' },
    { group: 'Geometry', key: 'joinImportTol', label: 'Join imported distance', unit: 'mm',
      def: 0.1, min: 0.001, max: 5, step: 0.01,
      help: 'How close two same-colour segment ends must be before an import welds them, AND the maximum chord deviation when import simplify hops staircase noise points. Ends within 20% of this distance merge as file noise without moving (loops close); across a real gap only a short segment’s open end may snap onto the other’s exact position. Ends of segments longer than 20x this distance are VALID anchors: never moved by welding, never dropped by simplify. Raise it to collapse coarser staircases; lower it to keep more of the file’s nodes.' },
    { group: 'Geometry', key: 'nudgeStep', label: 'Arrow key nudge', unit: 'mm',
      def: 1, min: 0.001, max: 50, step: 0.5,
      help: 'How far the arrow keys move the selected objects or points AT 100% ZOOM. The step follows the view: zoomed out every press covers more world (fast), zoomed in it shrinks for precision. The live value is shown under the scale bar, bottom left.' },
    { group: 'Geometry', key: 'curveFitTol', label: 'Curve fit tolerance', unit: 'mm',
      def: 0.2, min: 0.01, max: 5, step: 0.01,
      help: 'Ctrl+K fits as few cubic curves through a polyline as stay within this distance of it. Smaller = closer to the original, more nodes; larger = fewer, smoother nodes.' },
    { group: 'Geometry', key: 'booleanFit', label: 'Boolean result', unit: '',
      def: 'exact', choices: [['exact', 'Exact \u2014 curves kept (PathBool)'], ['curve', 'Curves \u2014 fitted, few nodes (Clipper)'], ['poly', 'Polyline \u2014 exact outline (Clipper)'], ['clipper', 'Clipper \u2014 legacy flatten + fit']],
      help: 'A boolean (Ctrl++ union / Ctrl+- cut / Ctrl+0 intersect) computes straight on the curves with PathBool: no flatten, no re-fit — arcs stay arcs, corners stay exact, so constraints survive the operation. The other choices use the legacy Clipper engine: it flattens every arc to a dense polyline and either fits it back as curves within the curve fit tolerance (Curves) or keeps the outline exactly (Polyline).' },
    { group: 'Geometry', key: 'boolToolLoops', label: 'Tool loops (compound)', unit: '',
      def: 1, min: 1, max: 4, step: 1, int: true,
      help: 'How many of the LAST selected loops act as the boolean tool (compound) for Cut / Intersect. 1 (default) = only the most recently selected loop is the tool, as before. 2..4 = the last N loops are fused into ONE tool region — e.g. two concentric circles form a ring-shaped tool (outer + inner hole), or four loops become a nested multi-hole punch. The tool is built with the same hierarchy rule as the targets: a loop inside another tool loop becomes a hole.' },
    { group: 'Geometry', key: 'curveSharpAngle', label: 'Curve sharp corner', unit: '\u00b0',
      def: 25, min: 0, max: 180, step: 1,
      help: 'Ctrl+K keeps a vertex as a sharp corner when the polyline turns at least this much there, and only fits a curve through the gentler runs. 0 keeps every vertex sharp (no fitting), 180 rounds everything.' },
    { group: 'Geometry', key: 'autoDimension', label: 'Auto dimension', unit: '',
      def: 'off', choices: [['off', 'Off \u2014 snap only'], ['on', 'On \u2014 snap leaves constraints']], hidden: true,
      help: 'While drafting, snapping always lands on the point or line. A point is reused (welded) below the same colour, so a drawn polyline stays one connected chain when a corner is dragged; another colour\'s point is only snapped to, shown with the amber snap-only marker. With this on, a line snap also leaves a Midpoint or On line constraint behind. Off leaves no extra constraints. (Toggled from the Tool menu, under Auto dimension.)' },
    { group: 'Geometry', key: 'autoSolve', label: 'Auto solve', unit: '',
      def: 'off', choices: [['off', 'Off'], ['on', 'On \u2014 solve periodically during drag']], hidden: true,
      help: 'With this on, dragging runs full solves at a steady interval without waiting for mouse release. Toggled from the Tool menu, under Auto dimension.' },
    { group: 'Geometry', key: 'autoSolveInterval', label: 'Auto solve interval', unit: 'ms',
      def: 100, min: 20, max: 1000, step: 10,
      help: 'Interval in milliseconds between automatic solves during mouse drag. If a solve takes longer than this or is still running, it waits for the next slot.' },
    { group: 'Comments', key: 'noteSize', label: 'Comment size', unit: 'mm',
      def: 3, min: 0.5, max: 50, step: 0.5,
      help: 'The text height of every comment.' },
    { group: 'Comments', key: 'noteMinPx', label: 'Comment min size', unit: 'px',
      def: 20, min: 0, max: 200, step: 1,
      help: 'Zooming out never shrinks a comment below this many screen pixels; 0 lets it shrink freely.' },
    { group: 'Comments', key: 'noteColor', label: 'Comment color', unit: '', text: true, def: '#ffcc00',
      help: 'One colour for all comments, as a plain hex code like #ffcc00.' },
    { group: 'Geometry', key: 'artTol', label: 'Object detail', unit: 'mm',
      def: 0.1, min: 0.005, max: 2, step: 0.005,
      help: 'Simplification of grouped, pasted and offset objects when they are flattened to lines or sent to KaryaCNC. Followed live, unless an object carries its own tolerance.' },
    { group: 'Geometry', key: 'offsetMiter', label: 'Offset miter limit', unit: 'x',
      def: 4, min: 1, max: 10, step: 0.5,
      help: 'How far a mitred corner may reach before Clipper squares it off.' },
    { group: 'Geometry', key: 'wallDragMm', label: 'Drag wall thickness', unit: 'mm',
      def: 1, min: 0, max: 50, step: 0.1,
      help: 'The outward offset the Drag wall tool wraps around a selected compound object. The wall is a live collision envelope only: it is drawn while you drag and is never added to the drawing. 0 = the outline itself; 1 mm keeps a 1 mm gap to every other object.' },
    { group: 'Geometry', key: 'offsetJoin', label: 'Offset corners', unit: '',
      def: 'sharp', choices: [['sharp', 'Sharp (miter)'], ['round', 'Rounded'], ['square', 'Squared (bevel)']],
      help: 'Corner shape an offset produces: sharp mitres, rounded arcs, or squared-off bevels.' },
    { group: 'Geometry', key: 'offsetArcTol', label: 'Rounded corner detail', unit: 'mm',
      def: 0.05, min: 0.005, max: 1, step: 0.005,
      help: 'Chord tolerance for rounded corners (only used when the corners are rounded).' },
    { group: 'Geometry', key: 'offsetTol', label: 'Offset detail', unit: 'mm',
      def: 0.05, min: 0.005, max: 1, step: 0.005,
      help: 'Simplification applied to the contours that come out of an offset.' },
    { group: 'Curves', key: 'splineSeg', label: 'Curve segments per span', unit: '',
      def: 12, min: 2, max: 64, step: 1, int: true,
      help: 'How finely a cubic curve is sampled. Used for the drawing, for grouping / offsetting and for what is sent to KaryaCNC.' },
    { group: 'Curves', key: 'arcSeg', label: 'Arc segments per turn', unit: '',
      def: 72, min: 8, max: 360, step: 4, int: true,
      help: 'Sampling density of an arc: 72 gives one segment every five degrees.' },
    { group: 'Curves', key: 'circleChord', label: 'Circle chord', unit: 'mm',
      def: 1.5, min: 0.05, max: 20, step: 0.05,
      help: 'Longest straight run used to approximate a circle. Smaller is rounder and heavier.' },
    { group: 'Text', key: 'textTol', label: 'Text outline detail', unit: 'mm',
      def: 0.08, min: 0.01, max: 1, step: 0.01,
      help: 'Default Detail of a new text object: how closely the outline follows the glyph.' },
    { group: 'Text', key: 'textTracePx', label: 'Text raster size', unit: 'px',
      def: 1100, min: 200, max: 3000, step: 50, int: true,
      help: 'Glyphs are traced at this raster size. Larger is sharper and slower.' },
    { group: 'Paste', key: 'pasteMaxMm', label: 'Largest pasted object', unit: 'mm',
      def: 300, min: 10, max: 5000, step: 10,
      help: 'A pasted or dropped picture is clamped to this size; dimension the frame to scale it to the real size.' },
    { group: 'CNC', key: 'cncFlatten', label: 'Flatten tolerance', unit: 'mm',
      def: 0.05, min: 0.005, max: 1, step: 0.005,
      help: 'One number, shown in both this window and the KaryaCNC window: circles and arcs are flattened so they never deviate more than this. Smaller = smoother and more points; 0.05 mm is a good laser default, 0.02 mm for fine detail.' },
    { group: 'AI chat', key: 'aiBridgeUrl', label: 'AI bridge URL', unit: '', text: true, def: '',
      help: 'AI bridge server (server/serve.js), e.g. http://127.0.0.1:8090. Empty = the same server that served MiniSketch (needs the app served over http, not opened as a file). With no server at all the chat tab falls back to offline mode: it parses simple Indonesian/English commands directly, no LLM needed.' },
    { group: 'AI chat', key: 'aiProviderGoogle', label: 'Google Gemini', unit: '', bool: true, def: false,
      help: 'Pakai Google Gemini sebagai provider: cukup isi AI API key dan model (mis. gemini-2.5-flash). Base URL otomatis ke https://generativelanguage.googleapis.com/v1beta — field AI API base URL diabaikan. Matikan centang ini untuk endpoint OpenAI-compatible biasa (z.ai, DeepSeek, dst.) dengan base URL sendiri.' },
    { group: 'AI chat', key: 'aiApiUrl', label: 'AI API base URL', unit: '', text: true, def: '',
      help: 'The OpenAI-compatible endpoint YOUR key belongs to, without /chat/completions (mis. https://api.z.ai/api/coding/paas/v4). Empty = the bridge uses its own server/.env value. Fill this in together with the API key below. Toe Google Gemini, centang "Google Gemini" — kolom ini tidak perlu diisi.' },
    { group: 'AI chat', key: 'aiApiKey', label: 'AI API key', unit: '', password: true, def: '',
      help: 'Your own key for that service (Google Gemini: AIza…). It is sent to the bridge with each request and is never stored by the bridge (it forgets it when it stops). A key that is baked into the source code leaks with the source, so there is none here — you set it.' },
    { group: 'AI chat', key: 'aiModel', label: 'AI model', unit: '', text: true, def: '',
      help: 'Model name to ask for, e.g. glm-5.3-flash, deepseek-v4.1-flash-1017, atau gemini-2.5-flash (Google). Empty = the bridge uses its own default.' },
    { group: 'AI chat', key: 'aiThinkLevel', label: 'AI reasoning level', unit: '',
      choices: [['off', 'Off'], ['low', 'Low'], ['normal', 'Normal']], def: 'normal',
      help: 'Off = model menjawab langsung, tanpa berpikir (paling cepat/murah). Low = reasoning singkat — disarankan untuk glm/Gemini agar tidak terlalu lama "mikir" pada permintaan biasa. Normal = reasoning penuh (lebih teliti untuk tugas rumit, lebih lambat/mahal).' },
    { group: 'AI chat', key: 'aiMaxRounds', label: 'AI agent rounds', unit: '×',
      def: 4, min: 1, max: 8, step: 1,
      help: 'How many times the agent may loop (emit tool calls → execute → verify) before it must give a final answer. Each round is one provider request. 2–3 is cheaper; more rounds give the model more chances to self-correct complex jobs.' }
  ];

  function buildSettingsForm() {
    const host = document.getElementById('settings-groups');
    if (!host || host.dataset.built === '1') return;
    host.innerHTML = '';
    // open/closed state survives reopening the modal (per browser)
    let openState = null;
    try { openState = JSON.parse(localStorage.getItem('minisketch.settings.open') || 'null'); } catch (err) { openState = null; }
    const saveOpenState = () => {
      try {
        localStorage.setItem('minisketch.settings.open', JSON.stringify(
          [...host.querySelectorAll('details.settings-group')].map(d => ({ g: d.dataset.group, open: d.open }))));
      } catch (err) { /* private mode: just do not persist */ }
    };
    const isOpen = (group, idx) => {
      if (!openState) return idx === 0;   // first group open, the rest collapsed
      const hit = openState.find(o => o.g === group);
      return hit ? hit.open : false;
    };
    const bodies = {};
    let idx = 0;
    for (const sp of SETTINGS_SPEC) {
      // Model AI dipilih HANYA di panel chat — Settings hanya untuk URL &
      // key/profile provider, jadi tidak ada baris "AI model" di sini.
      if (sp.key === 'aiModel') continue;
      // KaryaCNC serves the AI chat through its own built-in Go proxy
      // (/api/chat), so it has no separate Node bridge to point at. It hides
      // the "AI bridge URL" row by setting window.MiniSketchUI.showBridgeUrl
      // = false in its app-specific ai/ui-flags.js (never synced). Upstream
      // MiniSketch leaves the flag unset -> defaults to true -> row shows.
      if (sp.key === 'aiBridgeUrl' &&
          window.MiniSketchUI && window.MiniSketchUI.showBridgeUrl === false) {
        continue;
      }
      // P1-13: hidden keys (lives in a menu toggle) still show as a readonly
      // "menu-linked" row, so every key is searchable in one place.
      const linked = !!sp.hidden;
      if (!bodies[sp.group]) {
        // collapsable group: collapsed by default so the panel reads as a
        // short list of section names, not a wall of fields
        const sec = document.createElement('details');
        sec.className = 'settings-group';
        sec.dataset.group = sp.group;
        sec.open = isOpen(sp.group, idx);
        sec.addEventListener('toggle', saveOpenState);
        const title = document.createElement('summary');
        title.className = 'settings-group-title';
        title.textContent = sp.group;
        sec.appendChild(title);
        const body = document.createElement('div');
        body.className = 'settings-group-body';
        sec.appendChild(body);
        host.appendChild(sec);
        bodies[sp.group] = body;
        idx++;
      }
      const row = document.createElement('div');
      row.className = 'settings-row' + (linked ? ' linked' : '') +
        ((sp.text || sp.password) ? ' wide' : '');
      row.dataset.search = (sp.label + ' ' + sp.key + ' ' + sp.group + ' ' + (sp.unit || '')).toLowerCase();
      const name = document.createElement('span');
      name.className = 'settings-name';
      name.textContent = sp.label;
      let input;
      if (linked) {
        // menu-linked: read the live value from the menu toggle, not from the
        // settings record — the menu owns it. Clicking jumps to the menu.
        input = document.createElement('button');
        input.type = 'button';
        // built-by-JS class (see help_probe builtByJs): the row + button only
        // exist after buildSettingsForm() runs, never in index.html markup.
        input.className = 'btn small settings-linked-btn';
        input.dataset.key = sp.key;
        input.title = 'Controlled by the Tool menu toggle — click to flash it';
        input.addEventListener('click', () => {
          flashMenuLinked(sp.key);
        });
      } else if (sp.choices) {
        input = document.createElement('select');
        for (const pair of sp.choices) {
          const opt = document.createElement('option');
          opt.value = pair[0];
          opt.textContent = pair[1];
          input.appendChild(opt);
        }
      } else if (sp.bool) {
        input = document.createElement('input');
        input.type = 'checkbox';
        if (sp.key === 'aiProviderGoogle') {
          // live-update the URL row without waiting for Apply
          input.addEventListener('change', syncProviderRows);
        }
      } else if (sp.text) {
        input = document.createElement('input');
        input.type = 'text';
      } else if (sp.password) {
        // a secret: masked in the field, and never written to the console
        input = document.createElement('input');
        input.type = 'password';
        input.autocomplete = 'off';
        input.spellcheck = false;
      } else {
        input = document.createElement('input');
        input.type = 'number';
        input.min = String(sp.min);
        input.max = String(sp.max);
        input.step = String(sp.step);
      }
      if (!linked) input.id = 'set-' + sp.key;
      input.dataset.key = sp.key;
      const unit = document.createElement('span');
      unit.className = 'settings-unit';
      unit.textContent = linked ? 'menu' : (sp.unit || '');
      row.appendChild(name);
      row.appendChild(input);
      row.appendChild(unit);
      if (linked) {
        // tag the row so the eye reads it as owned elsewhere
        const tag = document.createElement('span');
        tag.className = 'settings-linked-tag';
        tag.textContent = 'Tool menu';
        row.appendChild(tag);
      }
      bodies[sp.group].appendChild(row);
      // help is no longer printed under the field: it appears as a tooltip
      // above the input while the input is focused (see bindSettingsTips)
    }
    host.dataset.built = '1';
    bindSettingsTips();
    bindSettingsSearch();
    refreshLinkedSettings();
  }

  // Live values of the menu-owned keys, painted onto their readonly rows.
  function menuLinkedValue(key) {
    if (key === 'undoRestoresView') return settings.undoRestoresView === 'on' ? 'On' : 'Off';
    if (key === 'autoDimension') return settings.autoDimension !== 'off' ? 'On' : 'Off';
    if (key === 'autoSolve') return settings.autoSolve !== 'off' ? 'On' : 'Off';
    return '';
  }
  function refreshLinkedSettings() {
    for (const btn of document.querySelectorAll('.settings-linked-btn')) {
      btn.textContent = menuLinkedValue(btn.dataset.key);
    }
  }
  // Close settings, open the Tool menu: the toggle lives there.
  function flashMenuLinked(key) {
    closeSettingsModal();
    const menuBtn = document.getElementById('menu-tool');
    if (menuBtn) menuBtn.click();
    const target = key === 'undoRestoresView' ? 'tgl-undoview'
      : key === 'autoDimension' ? 'tgl-autodim'
      : key === 'autoSolve' ? 'tgl-autosolve' : null;
    if (!target) return;
    setTimeout(() => {
      const el = document.getElementById(target);
      if (!el || !el.scrollIntoView) return;
      el.scrollIntoView({ block: 'nearest' });
      const row = el.closest ? el.closest('.menu-item') : null;
      const node = row || el;
      node.classList.add('flash');
      setTimeout(() => node.classList.remove('flash'), 1200);
    }, 60);
  }

  // P1-13: filter-as-you-type over every settings row (label + key + group).
  function bindSettingsSearch() {
    const box = document.getElementById('settings-search');
    const host = document.getElementById('settings-groups');
    if (!box || !host || box.dataset.bound === '1') return;
    box.dataset.bound = '1';
    box.addEventListener('input', () => {
      const q = box.value.trim().toLowerCase();
      let anyGroup = false;
      for (const sec of host.querySelectorAll('details.settings-group')) {
        let shown = 0;
        for (const row of sec.querySelectorAll('.settings-row')) {
          const hit = !q || (row.dataset.search || '').indexOf(q) >= 0;
          row.classList.toggle('hidden', !hit);
          if (hit) shown++;
        }
        // a matching group opens itself; an empty one hides entirely
        sec.classList.toggle('hidden', shown === 0);
        sec.open = !!q ? shown > 0 : sec.open;
        if (shown) anyGroup = true;
      }
      host.dataset.empty = anyGroup ? '' : 'No setting matches — try another word';
    });
  }

  // One floating tooltip for the whole settings modal: focused input -> its
  // help text floats right above it. Quiet by default; the long explanations
  // only appear for the one field you are actually editing.
  function bindSettingsTips() {
    const host = document.getElementById('settings-groups');
    const box = document.getElementById('settings-modal');
    if (!host || !box || host.dataset.tipsBound === '1') return;
    host.dataset.tipsBound = '1';
    box.querySelector('.settings-box').style.position = 'relative';
    const tip = document.createElement('div');
    tip.className = 'settings-tip hidden';
    box.querySelector('.settings-box').appendChild(tip);
    const hide = () => tip.classList.add('hidden');
    host.addEventListener('focusin', (ev) => {
      const el = ev.target.closest('input, select');
      if (!el || !el.dataset.key) { hide(); return; }
      const sp = SETTINGS_SPEC.find(s => s.key === el.dataset.key);
      if (!sp || !sp.help) { hide(); return; }
      tip.textContent = sp.help;
      tip.classList.remove('hidden');
      // float ABOVE the input, clamped inside the modal box
      const ir = el.getBoundingClientRect();
      const br = box.querySelector('.settings-box').getBoundingClientRect();
      tip.style.left = '12px';
      tip.style.right = '12px';
      tip.style.maxWidth = 'none';
      tip.style.top = '0px';    // measured after paint of the text
      const th = tip.offsetHeight;
      let top = ir.top - br.top - th - 8;
      if (top < 8) top = ir.bottom - br.top + 8;   // no room above: below it
      tip.style.top = Math.round(top) + 'px';
    });
    host.addEventListener('focusout', hide);
    host.addEventListener('scroll', hide, true);
  }

  function fillSettingsForm() {
    for (const sp of SETTINGS_SPEC) {
      if (sp.hidden) continue;   // readonly menu-linked row, no input to fill
      const el = document.getElementById('set-' + sp.key);
      if (!el) continue;
      const value = settings[sp.key] != null ? settings[sp.key] : sp.def;
      if (sp.bool) el.checked = !!value;
      else el.value = String(value);
    }
  }


  // "Google Gemini" checked => the base URL row is not needed (the bridge uses
  // the Google endpoint automatically). Grey the row out and show the default.
  function syncProviderRows() {
    const cb = document.getElementById('set-aiProviderGoogle');
    const google = cb ? !!cb.checked : !!settings.aiProviderGoogle;
    const urlInput = document.getElementById('set-aiApiUrl');
    const urlRow = urlInput ? urlInput.closest('.settings-row') : null;
    if (urlRow) urlRow.classList.toggle('off', google);
    if (urlInput) urlInput.disabled = google;
    if (urlRow) {
      const unit = urlRow.querySelector('.settings-unit');
      if (unit) unit.textContent = google ? 'otomatis: generativelanguage.googleapis.com' : '';
    }
    // ---- AI provider presets (profil URL + key) ------------------------
    // Pemilihan model tidak ada di Settings — hanya di panel chat AI.
    const groupBody = (() => {
      const ref = document.getElementById('set-aiProviderGoogle');
      const grp = ref ? ref.closest('.settings-group') : null;
      return grp ? (grp.querySelector('.settings-group-body') || grp) : null;
    })();

    const effGoogle = () => {
      const cbEl = document.getElementById('set-aiProviderGoogle');
      return cbEl ? !!cbEl.checked : !!settings.aiProviderGoogle;
    };
    const effBase = () => {
      if (effGoogle()) return GOOGLE_DEFAULT_BASE;
      const el = document.getElementById('set-aiApiUrl');
      return String((el && el.value) || settings.aiApiUrl || '').trim();
    };
    const effKey = () => {
      const el = document.getElementById('set-aiApiKey');
      return String((el && el.value) || settings.aiApiKey || '').trim();
    };

    // Pemilih preset provider (pilih -> kolom URL/key/model terisi otomatis)
    let sel = document.getElementById('ai-provider-sel');
    if (groupBody && !sel) {
      const prow = document.createElement('div');
      prow.className = 'settings-row ai-provider-row';
      prow.dataset.search = 'provider tersimpan preset ai chat';
      const lab = document.createElement('span');
      lab.className = 'settings-name';
      lab.textContent = 'Provider tersimpan';
      sel = document.createElement('select');
      sel.id = 'ai-provider-sel';
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn small';
      saveBtn.textContent = 'Simpan preset';
      saveBtn.title = 'Simpan pasangan base URL + API key saat ini sebagai preset';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn small';
      delBtn.textContent = '✕';
      delBtn.title = 'Hapus preset terpilih';
      prow.appendChild(lab);
      prow.appendChild(sel);
      prow.appendChild(saveBtn);
      prow.appendChild(delBtn);
      groupBody.appendChild(prow);

      const fillSel = () => {
        sel.innerHTML = '';
        const ph = document.createElement('option');
        ph.value = '';
        ph.textContent = '— pilih provider —';
        sel.appendChild(ph);
        for (const p of _H.aiProviders) {
          const opt = document.createElement('option');
          opt.value = p.id;
          let host = '';
          try { host = new URL(p.baseUrl).host; } catch (e) { host = p.baseUrl; }
          opt.textContent = p.name + ' · ' + host;
          sel.appendChild(opt);
        }
      };
      fillSel();

      sel.addEventListener('change', () => {
        const p = _H.aiProviders.find(x => x.id === sel.value);
        if (!p) return;
        const urlEl = document.getElementById('set-aiApiUrl');
        const keyEl = document.getElementById('set-aiApiKey');
        const gcbEl = document.getElementById('set-aiProviderGoogle');
        if (p.baseUrl) urlEl.value = p.baseUrl;
        if (p.apiKey != null) keyEl.value = p.apiKey;
        if (p.model) window.setAiModelFromChat(p.model);   // model hanya di panel chat
        if (gcbEl) gcbEl.checked = isGeminiBaseUrl(p.baseUrl);
        syncProviderRows();   // cukup state URL-row/dll. (id sudah ada → tidak duplikat)
      });

      saveBtn.addEventListener('click', async () => {
        let nameSugg = 'provider';
        try { nameSugg = new URL(effBase()).host; } catch (e) { /* keep */ }
        const rawName = await uiPrompt('Nama preset provider:', nameSugg, { title: 'Simpan Preset Provider' });
        const name = (rawName || '').trim();
        if (!name) return;
        const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'provider';
        const base = effBase();
        const rec = {
          id,
          name,
          baseUrl: base,
          apiKey: effKey(),
          model: String(settings.aiModel != null ? settings.aiModel : '').trim()
        };
        const idx = _H.aiProviders.findIndex(x => x.baseUrl === base);
        if (idx >= 0) _H.aiProviders[idx] = rec; else _H.aiProviders.push(rec);
        saveAiProviders();
        fillSel();
        sel.value = id;
        toast('Preset “' + name + '” disimpan.');
      });

      delBtn.addEventListener('click', () => {
        const p = _H.aiProviders.find(x => x.id === sel.value);
        if (!p) return;
        _H.aiProviders = _H.aiProviders.filter(x => x.id !== p.id);
        saveAiProviders();
        fillSel();
        sel.value = '';
        toast('Preset “' + p.name + '” dihapus.');
      });
    }

    // Tombol Test koneksi (menguji langsung nilai form saat ini tanpa harus klik Apply dulu)
    if (groupBody && !document.getElementById('ai-test-conn')) {
      const trow = document.createElement('div');
      trow.className = 'settings-row ai-test-row';
      trow.dataset.search = 'uji koneksi test koneksi ai chat';
      const tlab = document.createElement('span');
      tlab.className = 'settings-name';
      tlab.textContent = 'Uji koneksi';
      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.id = 'ai-test-conn';
      testBtn.className = 'btn small';
      testBtn.textContent = 'Test koneksi';
      testBtn.title = 'Uji URL, API key, dan bridge AI menggunakan nilai form saat ini';
      const statusEl = document.createElement('span');
      statusEl.id = 'ai-test-status';
      statusEl.className = 'ai-test-status';
      statusEl.textContent = '—';
      trow.appendChild(tlab);
      trow.appendChild(testBtn);
      trow.appendChild(statusEl);
      groupBody.appendChild(trow);

      testBtn.addEventListener('click', async () => {
        const bridgeEl = document.getElementById('set-aiBridgeUrl');
        let bridgeBase = String((bridgeEl && bridgeEl.value) || settings.aiBridgeUrl || '').trim().replace(/\/+$/, '');
        if (!bridgeBase) {
          try { if (/^https?:$/.test(location.protocol)) bridgeBase = location.origin.replace(/\/+$/, ''); }
          catch (e) { bridgeBase = ''; }
        }
        const base = effBase();
        const key = effKey();
        statusEl.className = 'ai-test-status';
        if (!bridgeBase) {
          statusEl.className = 'ai-test-status is-err';
          statusEl.textContent = 'Bridge URL kosong (mode offline file://)';
          return;
        }
        if (!base) {
          statusEl.className = 'ai-test-status is-err';
          statusEl.textContent = 'Isi AI API base URL atau centang Google Gemini';
          return;
        }
        testBtn.disabled = true;
        statusEl.textContent = 'Menguji koneksi…';
        try {
          const r = await fetch(bridgeBase + '/api/models', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ settings: { baseUrl: base, apiKey: key } })
          });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
          const list = Array.isArray(j.models) ? j.models : [];
          statusEl.className = 'ai-test-status is-ok';
          statusEl.textContent = '✓ Terhubung (' + list.length + ' model tersedia)';
          statusEl.title = list.slice(0, 12).join(', ');
          if (list.length && window.MiniSketchAI && window.MiniSketchAI.fillModelList) {
            window.MiniSketchAI.fillModelList(list);
          }
        } catch (err) {
          statusEl.className = 'ai-test-status is-err';
          const msg = String(err && err.message || err);
          statusEl.textContent = '✕ ' + msg;
          statusEl.title = msg;
        } finally {
          testBtn.disabled = false;
        }
      });
    }

    // Pemilihan model + pemuat daftar model TIDAK ada di Settings — panel
    // chat AI yang punya pemilihnya sendiri (chat-model-sel + 🔄).
  }

  async function openSettingsModal() {
    const modal = await _H.ensureModal('settings-modal');
    // never show an empty window: if the stored values were not read yet (or a
    // previous load failed), fall back to the defaults and read them now
    if (Object.keys(settings).length !== SETTINGS_SPEC.length) loadSettings();
    buildSettingsForm();
    fillSettingsForm();
    syncProviderRows();
    refreshLinkedSettings();
    if (modal) modal.classList.remove('hidden');
    // P1-13: search first — the modal is a big list, typing filters it.
    const box = document.getElementById('settings-search');
    if (box) {
      box.value = '';
      box.dispatchEvent(new Event('input'));
      setTimeout(() => box.focus(), 30);
    }
  }

  function closeSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (modal) modal.classList.add('hidden');
  }

  function applySettingsForm() {
    for (const sp of SETTINGS_SPEC) {
      if (sp.hidden) continue;   // menu-linked rows are readonly
      const el = document.getElementById('set-' + sp.key);
      if (!el) continue;
      if (sp.bool) settings[sp.key] = !!el.checked;
      else settings[sp.key] = clampSetting(sp, el.value === '' ? sp.def : el.value);
    }
    applySettings();
    saveSettings();
    fillSettingsForm();
    refreshLinkedSettings();
    syncWallIndicator();
    render();
    // keep the AI chat panel title in sync (provider/model shown there)
    try { if (window.MiniSketchAI && window.MiniSketchAI.updateTitle) window.MiniSketchAI.updateTitle(); } catch (err) { /* ignore */ }
    // P1-13: Apply keeps the modal open — the search + tweak loop stays alive.
    // Close explicitly with Close / Esc / backdrop.
    toast('Settings applied');
  }

  function resetSettingsForm() {
    const def = settingsDefaults();
    for (const sp of SETTINGS_SPEC) settings[sp.key] = def[sp.key];
    applySettings();
    saveSettings();
    fillSettingsForm();
    syncWallIndicator();
    render();
    toast('Settings back to their defaults');
  }
  function wireSettingsModal() {
    const settingsClose = document.getElementById('settings-close');
    if (settingsClose) settingsClose.addEventListener('click', closeSettingsModal);
    const settingsApply = document.getElementById('settings-apply');
    if (settingsApply) settingsApply.addEventListener('click', applySettingsForm);
    const settingsReset = document.getElementById('settings-reset');
    if (settingsReset) settingsReset.addEventListener('click', resetSettingsForm);
  }
  if (window.MiniSketchModals) {
    window.MiniSketchModals.onMount('settings-modal', wireSettingsModal);
  }

  return {
    SETTINGS_SPEC,
    buildSettingsForm,
    fillSettingsForm,
    syncProviderRows,
    refreshLinkedSettings,
    openSettingsModal,
    closeSettingsModal,
    applySettingsForm,
    resetSettingsForm
  };
};

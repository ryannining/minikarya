// MiniKarya lazy feature module: karyacnc-cam
// Provides the built-in KaryaCNC CAM Workspace (Tab 2):
//   • Left parameter panel (Router CNC & Laser, presets, custom profiles, JSON params)
//   • Center high-DPI interactive overlay canvas (JSON vectors + G-code toolpaths)
//   • Animated toolhead simulator (Play/Pause/Scrub/Speed synced with G-code lines)
//   • Collapsible G-code / Job JSON / Params JSON inspector
//   • Pure HTTP upload (POST /upload with KaryaCNC GX binary or plain G-code + Start Job)
window.MiniKaryaModules = window.MiniKaryaModules || Object.create(null);
window.MiniKaryaModules['karyacnc-cam'] = function init_karyacnc_cam(_H) {
  'use strict';

  const PARAMS_KEY = 'minikarya.karyacnc.params.v1';
  const PROFILES_KEY = 'minikarya.karyacnc.profiles.v1';
  const ACTIVE_PRESET_KEY = 'minikarya.karyacnc.activePreset.v1';
  const JOB_HISTORY_KEY = 'minikarya.karyacnc.jobHistory.v1';
  const VIEW_KEY = 'minikarya.karyacnc.view.v1';
  const GCODE_ROW_H = 20;
  const GCODE_OVERSCAN = 15;

  const cam = {
    mounted: false,
    jobJson: null,
    params: null,
    profiles: {},
    result: null,
    autoUpdate: false,
    regenTimer: null,
    // Viewport camera (screen = offset + world * zoom; Y+ down matching MiniKarya & KaryaCNC)
    zoom: 3,
    panX: 80,
    panY: 60,
    viewMode: '2d',          // '2d' | '3d' (2.5D Isometric)
    isoYaw: -35,             // deg
    isoPitch: 35,            // deg (elevation from XY plane)
    dragging: false,
    orbiting: false,
    dragStartX: 0,
    dragStartY: 0,
    dragOriginPanX: 0,
    dragOriginPanY: 0,
    dragOriginYaw: -35,
    dragOriginPitch: 35,
    mouseWorld: null,
    // Overlay layer toggles
    layers: {
      json: true,
      cut: true,
      pocket: true,
      vcarve: true,
      engrave: true,
      rapid: true,
      arrows: true,
      markers: true,
      swath: false,
      grid: true
    },
    // Inspector state (hidden by default for clean viewport and fast startup)
    inspectorOpen: false,
    inspectorTab: 'gcode',    // 'gcode' | 'jobjson' | 'paramsjson'
    gcodeSubTab: 'combined',  // 'combined' | 'cut' | 'engrave'
    activeLineIdx: -1,
    // Simulation state
    sim: {
      playing: false,
      progress: 1,            // 0..1 (1 = show full path)
      timeSec: 0,
      speed: 5,
      rafId: 0,
      lastTs: 0
    },
    // Cached DOM refs, geometry batches, virtualized G-code state, and offscreen snapshot
    _dom: { wrap: null, canvas: null, ctx: null, hudCoords: null, jobJsonText: null },
    _canvasRect: null,
    _rectDirty: true,
    _renderCache: null,
    _renderRaf: 0,
    _pendingInteractive: false,
    _crispTimer: 0,
    _lastVectorMs: 0,
    _jobJsonDirty: false,
    _gcodeLines: null,
    _gcodeDirty: true,
    _gcodeHlCache: new Map(),
    _gcodeRange: { start: -1, end: -1 },
    _gcodeScrollRaf: 0,
    _gcodeListEl: null,
    _gcodeWinEl: null,
    _snap: {
      canvas: null,
      ctx: null,
      valid: false,
      zoom: 1,
      panX: 0,
      panY: 0,
      w: 0,
      h: 0,
      dpr: 1,
      padW: 0,
      padH: 0,
      cssW: 0,
      cssH: 0,
      dark: true,
      layerMask: 0
    }
  };

  function lib() {
    return window.KaryaCNCLib;
  }

  function toast(msg) {
    if (_H && typeof _H.toast === 'function') _H.toast(msg);
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function loadStoredState() {
    const L = lib();
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(PARAMS_KEY) || 'null'); } catch (e) { saved = null; }
    cam.params = L.normalizeParams(saved);
    try {
      const p = JSON.parse(localStorage.getItem(PROFILES_KEY) || '{}');
      cam.profiles = (p && typeof p === 'object' && !Array.isArray(p)) ? p : {};
    } catch (e) {
      cam.profiles = {};
    }
    try {
      const v = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null');
      if (v && typeof v === 'object') {
        if (v.viewMode === '2d' || v.viewMode === '3d') cam.viewMode = v.viewMode;
        if (isFinite(Number(v.zoom)) && Number(v.zoom) > 0) cam.zoom = Number(v.zoom);
        if (isFinite(Number(v.panX))) cam.panX = Number(v.panX);
        if (isFinite(Number(v.panY))) cam.panY = Number(v.panY);
        if (isFinite(Number(v.isoYaw))) cam.isoYaw = Number(v.isoYaw);
        if (isFinite(Number(v.isoPitch))) cam.isoPitch = Number(v.isoPitch);
        cam._hasSavedView = true;
      }
    } catch (e) { /* ignore */ }
  }

  let _saveViewTimer = 0;
  function saveStoredView(immediate) {
    cam._hasSavedView = true;
    const write = () => {
      _saveViewTimer = 0;
      try {
        localStorage.setItem(VIEW_KEY, JSON.stringify({
          viewMode: cam.viewMode,
          zoom: cam.zoom,
          panX: cam.panX,
          panY: cam.panY,
          isoYaw: cam.isoYaw,
          isoPitch: cam.isoPitch
        }));
      } catch (e) { /* ignore */ }
    };
    if (immediate) {
      if (_saveViewTimer) { clearTimeout(_saveViewTimer); _saveViewTimer = 0; }
      write();
    } else if (!_saveViewTimer) {
      _saveViewTimer = setTimeout(write, 180);
    }
  }

  function saveStoredParams() {
    try {
      localStorage.setItem(PARAMS_KEY, JSON.stringify(cam.params));
      if (window.MiniKaryaCloud && window.MiniKaryaCloud.scheduleSync) {
        window.MiniKaryaCloud.scheduleSync('prefs');
      }
    } catch (e) { /* storage unavailable */ }
  }

  function loadJobHistory() {
    try {
      const arr = JSON.parse(localStorage.getItem(JOB_HISTORY_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function saveJobHistory(list) {
    try {
      localStorage.setItem(JOB_HISTORY_KEY, JSON.stringify((list || []).slice(0, 10)));
    } catch (e) { /* storage quota */ }
  }

  function refreshHistoryDropdown() {
    const sel = document.getElementById('cam-history-select');
    if (!sel) return;
    const list = loadJobHistory();
    if (!list.length) {
      sel.innerHTML = '<option value="">Job history (empty)</option>';
      return;
    }
    sel.innerHTML = list.map((it, idx) =>
      '<option value="' + idx + '">' + (idx + 1) + '. ' + escHtml(it.name || 'Job') +
      ' (' + escHtml(it.dims || '') + (it.totalCost ? ' · ' + escHtml(it.totalCost) : '') + ')</option>'
    ).join('');
  }

  function pushJobHistory() {
    if (!cam.jobJson || !cam.result || !cam.result.stats) return;
    const L = lib();
    const s = cam.result.stats;
    const q = L ? L.calculatePricing(s, cam.params) : null;
    const name = (cam.params && cam.params.upload && cam.params.upload.jobName) || 'Untitled';
    const dims = s.bbox ? (Math.round(s.bbox.width) + '×' + Math.round(s.bbox.height) + 'mm') : '';
    const totalCost = q && L ? L.formatRupiah(q.totalCost) : '';
    const entry = {
      id: Date.now(),
      name,
      mode: (cam.params && cam.params.machine && cam.params.machine.mode) || 'cnc',
      dims,
      totalCost,
      params: JSON.parse(JSON.stringify(cam.params)),
      jobJson: JSON.parse(JSON.stringify(cam.jobJson))
    };
    const list = loadJobHistory().filter(it => !(it.name === entry.name && it.dims === entry.dims && it.totalCost === entry.totalCost));
    list.unshift(entry);
    saveJobHistory(list.slice(0, 10));
    refreshHistoryDropdown();
  }

  function saveStoredProfiles() {
    try {
      localStorage.setItem(PROFILES_KEY, JSON.stringify(cam.profiles));
      if (window.MiniKaryaCloud && window.MiniKaryaCloud.scheduleSync) {
        window.MiniKaryaCloud.scheduleSync('prefs');
      }
    } catch (e) { /* ignore */ }
  }

  // ---- DOM Construction ----------------------------------------------------
  function buildMarkup(rootEl) {
    rootEl.innerHTML = `
      <aside class="cam-sidebar" id="cam-sidebar" aria-label="KaryaCNC CAM Parameters">
        <div class="cam-side-head">
          <div class="cam-side-top">
            <div class="cam-mode-seg" role="group" aria-label="Machine mode">
              <button type="button" class="cam-mode-btn is-on" data-cam-mode="cnc" id="cam-mode-cnc">Router CNC</button>
              <button type="button" class="cam-mode-btn" data-cam-mode="laser" id="cam-mode-laser">Laser</button>
            </div>
            <button type="button" class="btn ghost small cam-side-close" id="cam-btn-close-params" title="Close parameter panel" aria-label="Close parameter panel">&#10005;</button>
          </div>
          <div class="cam-side-actions">
            <button type="button" class="btn small primary" id="cam-btn-process" title="Regenerate G-code from current JSON and parameters">Process</button>
            <button type="button" class="btn small" id="cam-btn-pull" title="Pull current Sketch geometry via JS API (Alt+Q)">From Sketch</button>
          </div>
        </div>

        <div class="cam-preset-bar">
          <div class="cam-preset-row">
            <select id="cam-preset-select" class="cam-select" aria-label="Material presets and profiles"></select>
            <button type="button" class="btn small" id="cam-preset-save" title="Save current parameters as a custom profile">Save</button>
            <button type="button" class="btn small" id="cam-preset-load" title="Load selected preset or custom profile">Load</button>
            <button type="button" class="btn small danger" id="cam-preset-del" title="Delete selected custom profile" hidden>Del</button>
          </div>
          <div class="cam-preset-row" style="margin-top:4px;">
            <select id="cam-history-select" class="cam-select" aria-label="Job history (last 10)"></select>
            <button type="button" class="btn small" id="cam-history-load" title="Restore job geometry + all settings from history">Job</button>
            <button type="button" class="btn small" id="cam-history-params" title="Apply only settings from this history job to current job">Set</button>
          </div>
          <div class="cam-preset-sub">
            <label class="cam-chk"><input type="checkbox" id="cam-auto-update"><span>Auto-update</span></label>
            <button type="button" class="cam-link-btn" id="cam-btn-reset-params">Reset defaults</button>
          </div>
        </div>

        <div class="cam-param-scroll" id="cam-param-scroll">
          <details class="cam-sec cam-sec-pricing" open>
            <summary class="cam-sec-title">Harga &amp; Tagihan <span class="cam-sec-hint" id="cam-price-hint">Bahan + Jasa</span></summary>
            <div class="cam-sec-body">
              <div class="cam-grid-2">
                <label class="cam-field" title="Harga material per cm² (Rp/cm²)"><span>Material (Rp/cm²)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="1000000" data-param="pricing.matPerCm2"></label>
                <label class="cam-field" title="Harga jasa mesin / laser per menit (Rp/menit)"><span>Jasa / mnt (Rp)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="100" data-min="0" data-max="1000000" data-param="pricing.ratePerMin"></label>
                <label class="cam-field" title="Margin kelonggaran bahan per sisi (mm)"><span>Margin (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="200" data-param="pricing.matMarginMm"></label>
              </div>
              <div class="cam-price-card" id="cam-price-card">
                <div class="cam-price-row"><span>Luas bahan</span><b id="cam-price-area">—</b></div>
                <div class="cam-price-row"><span>Biaya bahan</span><b id="cam-price-mat">Rp 0</b></div>
                <div class="cam-price-row"><span>Biaya jasa</span><b id="cam-price-svc">Rp 0</b></div>
                <div class="cam-price-total"><span>Total Tagihan</span><b id="cam-price-total">Rp 0</b></div>
              </div>
            </div>
          </details>

          <details class="cam-sec" data-cam-sec="cut">
            <summary class="cam-sec-title">Machine &amp; Cut <span class="cam-sec-hint">Black #000</span></summary>
            <div class="cam-sec-body">
              <div class="cam-grid-2">
                <label class="cam-field"><span>Tool Ø (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.05" data-min="0" data-max="50" data-param="machine.toolDiameter"></label>
                <label class="cam-field"><span>Feed (mm/s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="0.5" data-max="1000" data-param="cut.feed"></label>
                <label class="cam-field"><span>Travel (mm/s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="1" data-max="2000" data-param="cut.travel"></label>
                <label class="cam-field"><span>Repeat / Pass</span><input type="text" inputmode="numeric" spellcheck="false" data-num="1" data-int="1" data-step="1" data-min="1" data-max="50" data-param="cut.repeat"></label>
                <label class="cam-field cam-only-cnc"><span>Cut Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="100" data-param="cut.zDown"></label>
                <label class="cam-field cam-only-cnc"><span>Safe Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="0" data-max="100" data-param="machine.safeZ"></label>
                <label class="cam-field cam-only-cnc"><span>Final Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="-50" data-max="100" data-param="machine.finalZ"></label>
                <label class="cam-field"><span>Power (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="100" data-param="cut.powerPct"></label>
                <label class="cam-field"><span>1st Pass ×</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.05" data-min="0.1" data-max="3" data-param="cut.firstPassFactor"></label>
                <label class="cam-field"><span>Dwell (s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="30" data-param="cut.dwellSec"></label>
              </div>
              <div class="cam-chk-row">
                <label class="cam-chk"><input type="checkbox" data-param="machine.flipX"><span>Flip X</span></label>
                <label class="cam-chk cam-only-cnc"><input type="checkbox" data-param="cut.climb"><span>Climb</span></label>
                <label class="cam-chk cam-only-cnc"><input type="checkbox" data-param="cut.rampDown"><span>Ramp Z</span></label>
                <label class="cam-chk"><input type="checkbox" data-param="cut.pauseBeforeCut"><span>Pause</span></label>
              </div>
              <div class="cam-inline-row cam-only-cnc">
                <label class="cam-chk"><input type="checkbox" data-param="cut.useFinish"><span>Finish pass</span></label>
                <input type="text" inputmode="decimal" spellcheck="false" class="cam-num-sm" data-num="1" data-step="0.05" data-min="0" data-max="5" data-param="cut.finishAllowance" title="Finish allowance (mm)">
                <span class="cam-unit">mm</span>
              </div>
              <div class="cam-inline-row">
                <label class="cam-chk"><input type="checkbox" data-param="cut.useSlowSmall"><span>Slow &lt;</span></label>
                <input type="text" inputmode="decimal" spellcheck="false" class="cam-num-sm" data-num="1" data-step="1" data-min="0" data-max="500" data-param="cut.slowSmallLen">
                <span class="cam-unit">mm ×</span>
                <input type="text" inputmode="decimal" spellcheck="false" class="cam-num-xs" data-num="1" data-step="0.05" data-min="0.1" data-max="1" data-param="cut.slowSmallFactor">
              </div>
            </div>
          </details>

          <details class="cam-sec" data-cam-sec="tabs">
            <summary class="cam-sec-title">Cutting Tabs &amp; Dogbone <span class="cam-sec-hint" id="cam-tab-mode-hint">CNC Z-lift · Maroon</span></summary>
            <div class="cam-sec-body">
              <div class="cam-subhead">Cutting Tabs (Maroon #800000)</div>
              <div class="cam-chk-row">
                <label class="cam-chk"><input type="checkbox" data-param="tabs.enabled"><span>Enable tabs</span></label>
                <label class="cam-chk"><input type="checkbox" data-param="tabs.insideTabs"><span>Inside holes</span></label>
              </div>
              <div class="cam-grid-2">
                <label class="cam-field"><span>Tab Len (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0.1" data-max="50" data-param="tabs.length"></label>
                <label class="cam-field cam-only-cnc"><span>Tab H (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="50" data-param="tabs.height"></label>
                <label class="cam-field"><span>Auto Every (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="5" data-min="0" data-max="5000" data-param="tabs.everyMm" title="0 = manual maroon (#800000) lines only"></label>
                <label class="cam-field"><span>Max Tabs</span><input type="text" inputmode="numeric" spellcheck="false" data-num="1" data-int="1" data-step="1" data-min="0" data-max="40" data-param="tabs.maxTabs"></label>
                <label class="cam-field"><span>Offset (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="-500" data-max="500" data-param="tabs.offset"></label>
              </div>
              <div class="cam-note cam-only-laser">Laser mode turns laser OFF (M5) across every tab gap to leave micro-joints.</div>

              <div class="cam-subhead cam-only-cnc">Dogbone / Overcut</div>
              <div class="cam-grid-2 cam-only-cnc">
                <label class="cam-field"><span>Style</span>
                  <select data-param="dogbone.mode">
                    <option value="none">None</option>
                    <option value="line">Line</option>
                    <option value="bezier">Bezier</option>
                  </select>
                </label>
                <label class="cam-field"><span>+Overcut (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.05" data-min="0" data-max="10" data-param="dogbone.overcutExtra"></label>
                <label class="cam-field"><span>Angle &lt; (°)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="10" data-max="175" data-param="dogbone.maxAngleDeg"></label>
                <label class="cam-field"><span>Min Edge (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0.5" data-max="500" data-param="dogbone.minSegLen"></label>
              </div>
            </div>
          </details>

          <details class="cam-sec" data-cam-sec="pocket">
            <summary class="cam-sec-title">Pocket &amp; Auto-Drill <span class="cam-sec-hint">Purple · Small Holes</span></summary>
            <div class="cam-sec-body">
              <div class="cam-subhead">Pocket (Purple #800080)</div>
              <label class="cam-field"><span>Strategy</span>
                <select data-param="pocket.strategy">
                  <option value="wave">Wave Path + Outer (Constant Load)</option>
                  <option value="adaptive">Adaptive (DFS + Multi-Pass Slot)</option>
                </select>
              </label>
              <div class="cam-grid-2">
                <label class="cam-field cam-only-cnc"><span>Pocket Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="100" data-param="pocket.depth"></label>
                <label class="cam-field cam-only-cnc"><span>Pass Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.2" data-min="0.1" data-max="50" data-param="pocket.passDepth"></label>
                <label class="cam-field"><span>Stepover (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="5" data-min="10" data-max="95" data-param="pocket.stepoverPct"></label>
                <label class="cam-field"><span>Feed (mm/s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="0.5" data-max="1000" data-param="pocket.feed"></label>
                <label class="cam-field"><span>Power (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="100" data-param="pocket.powerPct"></label>
              </div>
              <div class="cam-chk-row">
                <label class="cam-chk"><input type="checkbox" data-param="pocket.spiralIn"><span>Inside-out order</span></label>
                <label class="cam-chk" title="Flip pocket cut direction (Climb vs Conventional / Normal)"><input type="checkbox" data-param="pocket.climb"><span>Climb (flip direction)</span></label>
              </div>

              <div class="cam-subhead">Auto-Drill (Small Black Holes)</div>
              <label class="cam-chk"><input type="checkbox" data-param="drill.autoConvert"><span>Auto-drill small closed loops</span></label>
              <div class="cam-grid-2">
                <label class="cam-field"><span>Max Perim (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="0" data-max="200" data-param="drill.maxLength"></label>
                <label class="cam-field"><span>Feed (mm/s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="0.5" data-max="500" data-param="drill.feed"></label>
                <label class="cam-field cam-only-cnc"><span>Drill Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="100" data-param="drill.depth"></label>
                <label class="cam-field cam-only-cnc"><span>Peck (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.2" data-min="0" data-max="50" data-param="drill.peckStep"></label>
                <label class="cam-field cam-only-laser"><span>Power (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="100" data-param="drill.powerPct"></label>
              </div>
            </div>
          </details>

          <details class="cam-sec" data-cam-sec="vcarve">
            <summary class="cam-sec-title">V-Carve <span class="cam-sec-hint">Cyan #00ffff</span></summary>
            <div class="cam-sec-body">
              <div class="cam-grid-2">
                <label class="cam-field"><span>V-Angle (&deg;)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="5" data-min="10" data-max="160" data-param="vcarve.vAngleDeg"></label>
                <label class="cam-field"><span>Max Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.2" data-min="0.1" data-max="50" data-param="vcarve.maxDepth"></label>
                <label class="cam-field"><span>Pass Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.2" data-min="0.1" data-max="50" data-param="vcarve.passDepth"></label>
                <label class="cam-field"><span>Feed (mm/s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0.5" data-max="1000" data-param="vcarve.feed"></label>
                <label class="cam-field"><span>Power (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="100" data-param="vcarve.powerPct"></label>
                <label class="cam-field" title="Max interior angle (°) treated as sharp corner for Z=0 ramp (lower = cleaner curves)"><span>Corner &lt; (&deg;)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="5" data-min="20" data-max="145" data-param="vcarve.cornerAngleDeg"></label>
                <label class="cam-field" title="Max travel gap (mm) to stay down and continue G1 without lifting Z"><span>Stay Down (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="20" data-param="vcarve.stayDownMm"></label>
              </div>
              <label class="cam-chk"><input type="checkbox" data-param="vcarve.cornerSharpen"><span>3D corner sharpening (ramp Z to 0)</span></label>
            </div>
          </details>

          <details class="cam-sec" data-cam-sec="engrave">
            <summary class="cam-sec-title">Engrave &amp; Mark <span class="cam-sec-hint">Blue · Red</span></summary>
            <div class="cam-sec-body">
              <div class="cam-subhead">Engrave (Blue #0000ff)</div>
              <div class="cam-chk-row">
                <label class="cam-chk"><input type="checkbox" data-param="engrave.engraveFirst"><span>Engrave first</span></label>
                <label class="cam-chk"><input type="checkbox" data-param="engrave.bidirectional"><span>Bidirectional</span></label>
                <label class="cam-chk"><input type="checkbox" data-param="engrave.outlinePass"><span>Outline</span></label>
              </div>
              <div class="cam-grid-2">
                <label class="cam-field"><span>Feed (mm/s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="5" data-min="1" data-max="2000" data-param="engrave.feed"></label>
                <label class="cam-field"><span>Power (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="100" data-param="engrave.powerPct"></label>
                <label class="cam-field" title="&le; 50: step in mm; &gt; 50: auto-detected as DPI (25.4 / value)"><span id="cam-engrave-step-lbl">Line Step (mm / &gt;50 DPI)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.05" data-min="0.02" data-max="2540" data-param="engrave.lineSpacingMm"></label>
                <label class="cam-field cam-only-cnc"><span>Engrave Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="50" data-param="engrave.depth"></label>
                <label class="cam-field"><span>Outline Feed</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="1" data-max="1000" data-param="engrave.outlineFeed"></label>
                <label class="cam-field"><span>Outline Pw (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="100" data-param="engrave.outlinePowerPct"></label>
                <label class="cam-field" title="Lead-in/out distance (mm) outside burn area to prevent edge charring"><span>Overshoot (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.2" data-min="0" data-max="20" data-param="engrave.overshotMm"></label>
                <label class="cam-field" title="Bidirectional backlash offset (mm) applied to both blue vector and bitmap engrave"><span>Laser Offset (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.05" data-min="-5" data-max="5" data-param="engrave.laserOffsetMm"></label>
              </div>
              <button type="button" class="btn small" id="cam-btn-bitmap" style="margin-top:6px;width:100%;" title="Bitmap / raster engraving settings (Floyd-Steinberg, Sierra, Gamma, Brightness, Sharpness, #ffff00 clip)">Bitmap Engrave</button>

              <div class="cam-subhead">Mark / Score (Red #ff0000)</div>
              <label class="cam-chk"><input type="checkbox" data-param="mark.enabled"><span>Machine red mark/score paths</span></label>
              <div class="cam-grid-2">
                <label class="cam-field"><span>Feed (mm/s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="1" data-max="1000" data-param="mark.feed"></label>
                <label class="cam-field"><span>Power (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="100" data-param="mark.powerPct"></label>
                <label class="cam-field"><span>Repeat</span><input type="text" inputmode="numeric" spellcheck="false" data-num="1" data-int="1" data-step="1" data-min="1" data-max="50" data-param="mark.repeat"></label>
                <label class="cam-field cam-only-cnc"><span>Mark Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="50" data-param="mark.depth"></label>
              </div>
              <div class="cam-note">Red (#ff0000) scores/marks with its own power. Green (#00ff00) is material/guide only and never becomes G-code.</div>
            </div>
          </details>

          <details class="cam-sec" data-cam-sec="sort">
            <summary class="cam-sec-title">Sort &amp; Custom G-Code</summary>
            <div class="cam-sec-body">
              <label class="cam-chk"><input type="checkbox" data-param="sort.safeInsideOut"><span>Safe inside-out (holes first)</span></label>
              <label class="cam-chk"><input type="checkbox" data-param="sort.finishPerPart"><span>Finish per part</span></label>
              <label class="cam-chk" title="Rotate each finished contour to exit at the point closest to the next cut, so rapid moves do not stride over separated small parts"><input type="checkbox" data-param="sort.safeCut"><span>Safe cut (exit near next part)</span></label>
              <div class="cam-grid-2">
                <label class="cam-field"><span>X weight</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="-100" data-max="100" data-param="sort.xWeight"></label>
                <label class="cam-field"><span>Y weight</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="-100" data-max="100" data-param="sort.yWeight"></label>
                <label class="cam-field"><span>Size weight</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="-100" data-max="100" data-param="sort.sizeWeight"></label>
                <label class="cam-field"><span>Center weight</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="-100" data-max="100" data-param="sort.centerWeight"></label>
                <label class="cam-field"><span>Y slow ratio</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0.1" data-max="10" data-param="sort.ySlowRatio"></label>
              </div>
              <label class="cam-field cam-only-cnc"><span>Tool Up (Z-Up)</span><input type="text" spellcheck="false" data-param="machine.toolUpGcode"></label>
              <label class="cam-field cam-only-cnc"><span>Tool Down (Z=cncz)</span><input type="text" spellcheck="false" data-param="machine.toolDownGcode"></label>
              <label class="cam-field"><span>Start G-code</span><textarea rows="2" spellcheck="false" data-param="machine.startGcode"></textarea></label>
              <label class="cam-field"><span>End G-code</span><textarea rows="2" spellcheck="false" data-param="machine.endGcode"></textarea></label>
              <label class="cam-field" title="Optional LAN Proxy URL for mobile/tablet or HTTPS upload (e.g. http://192.168.1.20:8090). Leave blank to auto-detect."><span>LAN Proxy URL</span><input type="text" id="cam-up-proxy" placeholder="http://192.168.1.20:8090" spellcheck="false" data-param="upload.proxyUrl"></label>
            </div>
          </details>
        </div>
      </aside>

      <div class="cam-drawer-backdrop hidden" id="cam-drawer-backdrop" aria-hidden="true"></div>
      <div class="cam-main">
        <div class="cam-toolbar">
          <div class="cam-toolbar-left">
            <button type="button" class="btn ghost small is-on" id="cam-btn-toggle-params" aria-expanded="true" title="Show / hide parameter panel">Params</button>
            <div class="cam-layer-bar" role="group" aria-label="Overlay layers">
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="json" title="Received JSON vector paths">JSON</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="cut" title="Cut toolpath (G1)">Cut</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="pocket" title="Pocket toolpath">Pocket</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="vcarve" title="V-Carve 3D toolpath (Cyan)">V-Carve</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="engrave" title="Engrave scanlines">Engrave</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="rapid" title="Rapid travel moves (G0)">Rapid</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="arrows" title="Toolpath direction arrows">Arrows</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="markers" title="Tabs, Dogbones &amp; Drills">Tabs/Drill</button>
              <button type="button" class="cam-lyr-btn" data-cam-layer="swath" title="Physical tool / V-bit cut width preview">Bit Width</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="grid" title="Millimetre grid">Grid</button>
            </div>
          </div>
          <div class="cam-toolbar-right">
            <span class="cam-stats-inline" id="cam-stats-inline">No job loaded</span>
            <div class="cam-mode-switch" role="group" aria-label="Preview Projection" style="margin:0;">
              <button type="button" class="cam-mode-btn is-on" id="cam-btn-view2d" title="Top-down 2D view">2D</button>
              <button type="button" class="cam-mode-btn" id="cam-btn-view3d" title="2.5D Isometric view (Right-drag or Alt+drag to orbit Z)">2.5D</button>
            </div>
            <button type="button" class="btn ghost small" id="cam-btn-fit" title="Fit view to job">Fit</button>
            <button type="button" class="btn ghost small" id="cam-btn-1to1" title="Reset zoom 1:1">1:1</button>
            <button type="button" class="btn ghost small" id="cam-btn-inspector" aria-expanded="false" title="Show / hide G-code &amp; JSON inspector">G-Code</button>
          </div>
        </div>

        <div class="cam-viewport-split">
          <div class="cam-canvas-wrap" id="cam-canvas-wrap">
            <canvas id="cam-canvas"></canvas>
            <div class="cam-hud-coords" id="cam-hud-coords">X 0.00  Y 0.00</div>
            <div class="cam-hud-legend" aria-label="Toolpath color legend">
              <span class="cam-leg-item"><i class="cam-leg-dot is-out"></i>Out</span>
              <span class="cam-leg-item"><i class="cam-leg-dot is-in"></i>In</span>
              <span class="cam-leg-item"><i class="cam-leg-dot is-mark"></i>Mark</span>
              <span class="cam-leg-item"><i class="cam-leg-dot is-pocket"></i>Pocket</span>
              <span class="cam-leg-item"><i class="cam-leg-dot is-vcarve"></i>V-Carve</span>
              <span class="cam-leg-item"><i class="cam-leg-dot is-engrave"></i>Engrave</span>
              <span class="cam-leg-item"><i class="cam-leg-dot is-rapid"></i>Rapid</span>
            </div>
            <div class="cam-warnings hidden" id="cam-warnings" role="status"></div>
            <div class="cam-empty" id="cam-empty">
              <div class="cam-empty-title">KaryaCNC CAM Ready</div>
              <p class="cam-empty-desc">Press <kbd>Alt+Q</kbd> in Sketch (with empty Server host) to send vector JSON directly via JavaScript API, pull the current sketch now, or load a standalone JSON file.</p>
              <div class="cam-empty-actions">
                <button type="button" class="btn primary" id="cam-empty-pull">Pull from Sketch</button>
                <button type="button" class="btn" id="cam-empty-load-json">Load Job JSON…</button>
              </div>
            </div>
          </div>

          <section class="cam-inspector hidden" id="cam-inspector" aria-label="G-code and JSON inspector">
            <div class="cam-insp-head">
              <div class="cam-insp-tabs" role="tablist">
                <button type="button" class="cam-insp-tab is-on" data-insp-tab="gcode">G-Code</button>
                <button type="button" class="cam-insp-tab" data-insp-tab="jobjson">Job JSON</button>
                <button type="button" class="cam-insp-tab" data-insp-tab="paramsjson">Params JSON</button>
              </div>
              <div class="cam-insp-sub" id="cam-gcode-subtabs">
                <button type="button" class="cam-sub-btn is-on" data-gcode-sub="combined">Combined</button>
                <button type="button" class="cam-sub-btn" data-gcode-sub="cut">Cut</button>
                <button type="button" class="cam-sub-btn" data-gcode-sub="engrave">Engrave</button>
              </div>
            </div>

            <div class="cam-insp-body" id="cam-pane-gcode">
              <div class="cam-gcode-list" id="cam-gcode-list" tabindex="0" aria-label="Generated G-code lines (click any line to jump simulator)"></div>
            </div>

            <div class="cam-insp-body hidden" id="cam-pane-jobjson">
              <div class="cam-json-actions">
                <button type="button" class="btn small" id="cam-json-load-file">Load .json…</button>
                <button type="button" class="btn small primary" id="cam-json-apply">Apply &amp; Process</button>
                <button type="button" class="btn small" id="cam-json-download">Save .json</button>
              </div>
              <textarea id="cam-jobjson-text" class="cam-json-editor" spellcheck="false" placeholder='{"type":"job","version":1,"units":"mm","paths":[...]}'></textarea>
            </div>

            <div class="cam-insp-body hidden" id="cam-pane-paramsjson">
              <div class="cam-json-actions">
                <button type="button" class="btn small" id="cam-params-load-file">Import .json…</button>
                <button type="button" class="btn small primary" id="cam-params-apply">Apply Params</button>
                <button type="button" class="btn small" id="cam-params-download">Export .json</button>
              </div>
              <textarea id="cam-paramsjson-text" class="cam-json-editor" spellcheck="false"></textarea>
            </div>
          </section>
        </div>

        <div class="cam-sim-bar" aria-label="Toolhead simulation controls">
          <button type="button" class="btn small primary cam-sim-play" id="cam-sim-play" disabled>Play</button>
          <button type="button" class="btn small" id="cam-sim-reset" disabled>Reset</button>
          <input type="range" id="cam-sim-scrub" class="cam-sim-scrub" min="0" max="1000" value="1000" disabled aria-label="Simulation timeline">
          <select id="cam-sim-speed" class="cam-sim-speed" aria-label="Simulation speed">
            <option value="1">1×</option>
            <option value="5" selected>5×</option>
            <option value="20">20×</option>
            <option value="50">50×</option>
            <option value="150">150×</option>
          </select>
          <span class="cam-sim-readout" id="cam-sim-readout">0:00 / 0:00 · X 0.0 Y 0.0 Z 0.0</span>
        </div>

        <div class="cam-output-bar" aria-label="G-code output and KaryaCNC HTTP upload">
          <div class="cam-upload-group">
            <label class="cam-out-field">
              <span>Machine IP</span>
              <input type="text" id="cam-up-ip" class="cam-ip-input" placeholder="192.168.1.50" spellcheck="false" data-param="upload.machineIp">
            </label>
            <label class="cam-out-field">
              <span>Job</span>
              <input type="text" id="cam-up-name" class="cam-job-input" placeholder="minikarya_job" spellcheck="false" data-param="upload.jobName">
            </label>
            <button type="button" class="btn small primary" id="cam-btn-upload" disabled>Upload</button>
            <span class="cam-upload-status" id="cam-upload-status"></span>
          </div>
          <div class="cam-export-group">
            <button type="button" class="btn small" id="cam-btn-copy" disabled>Copy</button>
            <button type="button" class="btn small" id="cam-btn-dl-gcode" disabled>Download .gcode</button>
            <button type="button" class="btn small" id="cam-btn-dl-gx" disabled>Download .gx</button>
          </div>
          <div class="cam-upload-fallback hidden" id="cam-upload-fallback" role="status">
            <span class="cam-fallback-msg" id="cam-fallback-msg"></span>
            <div class="cam-fallback-btns">
              <button type="button" class="btn small primary" id="cam-fb-dl-gx">Download .gx</button>
              <button type="button" class="btn small" id="cam-fb-dl-gcode">Download .gcode</button>
              <button type="button" class="btn small" id="cam-fb-copy-url">Copy Machine URL</button>
            </div>
          </div>
        </div>
      </div>
      <input type="file" id="cam-file-input" accept=".json,application/json" hidden>
      <div id="cam-bitmap-modal" class="modal hidden">
        <div class="modal-box wide-cols" style="max-width:760px;">
          <h3>Bitmap Engraving</h3>
          <div class="modal-cols" style="gap:14px;align-items:flex-start;">
            <div class="opt-col" style="min-width:210px;flex:0 0 220px;">
              <label class="opt">Max res (mm) <input type="number" id="cam-bm-res" value="0.1" min="0.02" max="5" step="0.05"></label>
              <label class="opt">Invert <input type="checkbox" id="cam-bm-inv"></label>
              <label class="opt">Dither <select id="cam-bm-dither">
                <option value="floyd">Floyd steinberg</option>
                <option value="sierra2">Sierra 2 row</option>
                <option value="bw">Black White</option>
                <option value="grayscale">Grayscale</option>
              </select></label>
              <label class="opt">Gamma <input type="number" id="cam-bm-gamma" value="1" min="0.1" max="5" step="0.1"></label>
              <label class="opt">Brightness <input type="number" id="cam-bm-bright" value="0" min="-255" max="255" step="5"></label>
              <label class="opt">Sharpness <input type="number" id="cam-bm-sharp" value="0" min="0" max="5" step="0.2"></label>
              <label class="opt">Sharp Radius <input type="number" id="cam-bm-radius" value="1" min="1" max="10" step="1"></label>
            </div>
            <div style="display:flex;gap:12px;flex:1;min-width:0;align-items:flex-start;">
              <div style="flex:0 0 110px;text-align:center;">
                <div style="font-size:12px;opacity:.8;margin-bottom:4px;">Sample Image</div>
                <img id="cam-bm-sample" alt="Sample" style="width:100px;height:100px;object-fit:contain;border:1px solid var(--border);background:#fff;border-radius:4px;">
                <div id="cam-bm-info" style="font-size:11px;opacity:.7;margin-top:4px;"></div>
              </div>
              <div style="flex:1;min-width:0;text-align:center;">
                <div style="font-size:12px;opacity:.8;margin-bottom:4px;">Output Image</div>
                <canvas id="cam-bm-out" width="240" height="240" style="max-width:100%;max-height:300px;border:1px solid var(--border);background:#fff;border-radius:4px;image-rendering:pixelated;"></canvas>
              </div>
            </div>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" id="cam-bm-close">Close</button>
            <button type="button" class="btn primary" id="cam-bm-apply">Apply &amp; Process</button>
          </div>
        </div>
      </div>
    `;
  }

  // ---- Parameter Binding ---------------------------------------------------
  function getByPath(obj, pathStr) {
    const parts = pathStr.split('.');
    let cur = obj;
    for (const k of parts) {
      if (!cur || typeof cur !== 'object') return undefined;
      cur = cur[k];
    }
    return cur;
  }

  function setByPath(obj, pathStr, value) {
    const parts = pathStr.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }

  function syncFormFromParams() {
    const root = document.getElementById('cam-workspace');
    if (!root || !cam.params) return;
    const isLaser = cam.params.machine.mode === 'laser';
    root.dataset.camMode = cam.params.machine.mode;

    const btnCnc = document.getElementById('cam-mode-cnc');
    const btnLaser = document.getElementById('cam-mode-laser');
    if (btnCnc) btnCnc.classList.toggle('is-on', !isLaser);
    if (btnLaser) btnLaser.classList.toggle('is-on', isLaser);

    const tabHint = document.getElementById('cam-tab-mode-hint');
    if (tabHint) tabHint.textContent = isLaser ? 'Laser OFF gap · Maroon' : 'CNC Z-lift · Maroon';

    const inputs = root.querySelectorAll('[data-param]');
    for (const el of inputs) {
      const path = el.getAttribute('data-param');
      const val = getByPath(cam.params, path);
      if (el.type === 'checkbox') {
        el.checked = !!val;
      } else {
        const s = val == null ? '' : String(val);
        if (document.activeElement !== el) el.value = s;
      }
    }

    updateEngraveStepLabel();

    const pText = document.getElementById('cam-paramsjson-text');
    if (pText && document.activeElement !== pText) {
      pText.value = JSON.stringify(cam.params, null, 2);
    }
  }

  function updateEngraveStepLabel() {
    const lbl = document.getElementById('cam-engrave-step-lbl');
    if (!lbl || !cam.params || !cam.params.engrave) return;
    const raw = Number(cam.params.engrave.lineSpacingMm);
    if (Number.isFinite(raw) && raw > 50) {
      const mm = (25.4 / raw).toFixed(3).replace(/\.?0+$/, '');
      lbl.textContent = 'Line Step (' + Math.round(raw) + ' DPI = ' + mm + 'mm)';
    } else {
      lbl.textContent = 'Line Step (mm / >50 DPI)';
    }
  }

  function refreshPresetDropdown(selectedValue) {
    const sel = document.getElementById('cam-preset-select');
    const delBtn = document.getElementById('cam-preset-del');
    if (!sel) return;
    const L = lib();
    const prev = selectedValue !== undefined ? selectedValue : sel.value;
    sel.innerHTML = '';

    const optEmpty = document.createElement('option');
    optEmpty.value = '';
    optEmpty.textContent = '— Choose Material Preset / Profile —';
    sel.appendChild(optEmpty);

    const grpBuilt = document.createElement('optgroup');
    grpBuilt.label = 'Material Presets';
    for (const pr of L.MATERIAL_PRESETS) {
      const o = document.createElement('option');
      o.value = 'preset:' + pr.id;
      o.textContent = pr.name;
      grpBuilt.appendChild(o);
    }
    sel.appendChild(grpBuilt);

    const customNames = Object.keys(cam.profiles).sort();
    if (customNames.length) {
      const grpCustom = document.createElement('optgroup');
      grpCustom.label = 'Saved Profiles';
      for (const name of customNames) {
        const o = document.createElement('option');
        o.value = 'profile:' + name;
        o.textContent = name;
        grpCustom.appendChild(o);
      }
      sel.appendChild(grpCustom);
    }

    if (prev && Array.prototype.some.call(sel.options, o => o.value === prev)) {
      sel.value = prev;
    }
    if (delBtn) delBtn.hidden = !String(sel.value || '').startsWith('profile:');
  }

  // ---- Core Generation Pipeline --------------------------------------------
  function scheduleRegen() {
    if (!cam.autoUpdate || !cam.jobJson) return;
    if (cam.regenTimer) clearTimeout(cam.regenTimer);
    cam.regenTimer = setTimeout(() => {
      cam.regenTimer = null;
      runGenerate(false);
    }, 180);
  }

  const _imgDecodeCache = new Map();
  function ensureDecodedJobImages(jobJson, onReady) {
    const imgs = (jobJson && Array.isArray(jobJson.images)) ? jobJson.images : [];
    if (!imgs.length) return false;
    let pending = 0;
    for (const im of imgs) {
      if (!im || !im.src) continue;
      const cached = _imgDecodeCache.get(im.src);
      if (cached && cached.complete && cached.naturalWidth > 0) {
        im._img = cached;
        continue;
      }
      if (cached && cached._loading) { pending++; continue; }
      pending++;
      const img = new Image();
      img._loading = true;
      _imgDecodeCache.set(im.src, img);
      img.onload = () => {
        img._loading = false;
        im._img = img;
        if (typeof onReady === 'function') onReady();
      };
      img.onerror = () => { img._loading = false; };
      img.src = im.src;
    }
    return pending > 0;
  }

  function runGenerate(shouldFit) {
    const L = lib();
    if (!L) return null;
    if (!cam.jobJson) {
      updateUiEmpty();
      return null;
    }
    const needDecode = ensureDecodedJobImages(cam.jobJson, () => {
      if (cam.jobJson) runGenerate(false);
    });
    void needDecode;
    stopSim();
    const t0 = performance.now();
    cam.result = L.generate(cam.jobJson, cam.params, { ClipperLib: window.ClipperLib });
    const dtMs = Math.round(performance.now() - t0);

    cam._renderCache = null;
    cam._snap.valid = false;
    cam._lastVectorMs = 0;
    cam.sim.progress = 1;
    cam.sim.timeSec = cam.result.stats.totalTimeSec || 0;
    cam.activeLineIdx = -1;

    updateUiPopulated(dtMs);
    if (shouldFit && !cam._hasSavedView) fitView();
    else renderCanvas(false);
    return cam.result;
  }

  function updateUiEmpty() {
    cam._renderCache = null;
    cam._snap.valid = false;
    cam._lastVectorMs = 0;
    const empty = document.getElementById('cam-empty');
    if (empty) empty.classList.remove('hidden');
    const stats = document.getElementById('cam-stats-inline');
    if (stats) stats.textContent = 'No job loaded';
    const warn = document.getElementById('cam-warnings');
    if (warn) warn.classList.add('hidden');
    cam._gcodeLines = null;
    cam._gcodeDirty = false;
    cam._gcodeHlCache.clear();
    cam._gcodeRange.start = -1;
    cam._gcodeRange.end = -1;
    cam._gcodeWinEl = null;
    const gList = cam._gcodeListEl || (cam._gcodeListEl = document.getElementById('cam-gcode-list'));
    if (gList) gList.innerHTML = '<div class="cam-gcode-empty">Generate G-code to inspect commands here.</div>';
    updatePricingDisplay();
    setActionButtonsEnabled(false);
    syncUsedSections(false);
    renderCanvas(false);
  }

  function updatePricingDisplay() {
    const L = lib();
    const areaEl = document.getElementById('cam-price-area');
    const matEl = document.getElementById('cam-price-mat');
    const svcEl = document.getElementById('cam-price-svc');
    const totEl = document.getElementById('cam-price-total');
    const hintEl = document.getElementById('cam-price-hint');
    if (!L || !cam.result || !cam.result.stats) {
      if (areaEl) areaEl.textContent = '—';
      if (matEl) matEl.textContent = 'Rp 0';
      if (svcEl) svcEl.textContent = 'Rp 0';
      if (totEl) totEl.textContent = 'Rp 0';
      if (hintEl) hintEl.textContent = 'Bahan + Jasa';
      return null;
    }
    const q = L.calculatePricing(cam.result.stats, cam.params);
    const fmtArea = q.wCm.toFixed(1) + ' × ' + q.hCm.toFixed(1) + ' cm (' + q.areaCm2.toFixed(1) + ' cm²)';
    const fmtMin = q.minutes.toFixed(2).replace(/\.?0+$/, '');
    if (areaEl) areaEl.textContent = fmtArea;
    if (matEl) matEl.textContent = L.formatRupiah(q.materialCost);
    if (svcEl) svcEl.textContent = fmtMin + ' mnt · ' + L.formatRupiah(q.serviceCost);
    if (totEl) totEl.textContent = L.formatRupiah(q.totalCost);
    if (hintEl) hintEl.textContent = L.formatRupiah(q.totalCost);
    return q;
  }

  function updateStatsInline(dtMs, quote) {
    const L = lib();
    const res = cam.result;
    const statsEl = document.getElementById('cam-stats-inline');
    if (!statsEl || !res) return;
    const s = res.stats;
    const parts = [
      s.bbox.width.toFixed(1) + ' × ' + s.bbox.height.toFixed(1) + ' mm',
      'Cut ' + Math.round(s.cutMm + s.pocketMm + s.engraveMm + s.markMm) + ' mm',
      'ETA ' + L.formatDuration(s.totalTimeSec),
      s.lineCount + ' lines',
      (s.gxBytesLen / 1024).toFixed(1) + ' KB GX'
    ];
    if (quote) parts.push(L.formatRupiah(quote.totalCost));
    if (s.tabCount > 0) parts.push(s.tabCount + ' tabs');
    if (dtMs != null) parts.push(dtMs + ' ms');
    statsEl.textContent = parts.join('  ·  ');
  }

  function setActionButtonsEnabled(on) {
    const ids = [
      'cam-sim-play', 'cam-sim-reset', 'cam-sim-scrub',
      'cam-btn-copy', 'cam-btn-dl-gcode', 'cam-btn-dl-gx',
      'cam-btn-upload'
    ];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) el.disabled = !on;
    }
  }

  function syncUsedSections(autoOpen) {
    const res = cam.result;
    const s = (res && res.stats) || {};
    const c = s.pathCountsByOp || {};
    const imgs = s.imageCount || 0;
    const hasCut = (c.cut || 0) > 0 || (s.cutMm || 0) > 0;
    const hasTabs = hasCut && (
      (s.tabCount || 0) > 0 ||
      (s.dogboneCount || 0) > 0 ||
      !!(cam.params && cam.params.tabs && cam.params.tabs.enabled) ||
      !!(cam.params && cam.params.dogbone && cam.params.dogbone.mode && cam.params.dogbone.mode !== 'none')
    );
    const usedMap = {
      pricing: false,
      cut: hasCut,
      tabs: hasTabs,
      pocket: (c.pocket || 0) > 0 || (c.drill || 0) > 0 || (s.pocketMm || 0) > 0 || (s.drillMm || 0) > 0,
      vcarve: (c.vcarve || 0) > 0 || (s.vcarveMm || 0) > 0,
      engrave: (c.engrave || 0) > 0 || (c.mark || 0) > 0 || (s.engraveMm || 0) > 0 || (s.markMm || 0) > 0 || imgs > 0,
      sort: false
    };
    document.querySelectorAll('.cam-sec[data-cam-sec]').forEach(det => {
      const key = det.getAttribute('data-cam-sec');
      const isUsed = !!usedMap[key];
      det.classList.toggle('is-used', isUsed);
      if (autoOpen) det.open = isUsed;
    });
  }

  function updateUiPopulated(dtMs) {
    const res = cam.result;
    const isNewJob = cam._lastJobJsonRef !== cam.jobJson;
    cam._lastJobJsonRef = cam.jobJson;
    syncUsedSections(isNewJob);
    const empty = document.getElementById('cam-empty');
    if (empty) empty.classList.add('hidden');

    cam._lastGenMs = dtMs;
    const quote = updatePricingDisplay();
    updateStatsInline(dtMs, quote);

    const warnEl = document.getElementById('cam-warnings');
    if (warnEl) {
      if (res.warnings && res.warnings.length) {
        warnEl.textContent = res.warnings.join(' · ');
        warnEl.classList.remove('hidden');
      } else {
        warnEl.classList.add('hidden');
      }
    }

    cam._jobJsonDirty = true;
    if (cam.inspectorTab === 'jobjson') syncJobJsonEditor();

    renderGcodeViewer();
    setActionButtonsEnabled(true);
    updateSimReadout();
  }

  function syncJobJsonEditor() {
    if (!cam._jobJsonDirty) return;
    const jText = cam._dom.jobJsonText || (cam._dom.jobJsonText = document.getElementById('cam-jobjson-text'));
    if (!jText || document.activeElement === jText || !cam.jobJson) return;
    cam._jobJsonDirty = false;
    try {
      // Keep preview fast even if job has thousands of points
      const jsonStr = JSON.stringify(cam.jobJson, null, 2);
      jText.value = jsonStr.length > 250000
        ? JSON.stringify(cam.jobJson)
        : jsonStr;
    } catch (e) { /* ignore */ }
  }

  // ---- G-code Syntax Highlighted Viewer (no line numbers, rich token colors)
  function highlightGcodeLine(line) {
    const semi = line.indexOf(';');
    const code = semi >= 0 ? line.slice(0, semi) : line;
    const comment = semi >= 0 ? line.slice(semi) : '';
    const hlCode = escHtml(code).replace(
      /\([^)]*\)|\b(G\d+(?:\.\d+)?|M\d+(?:\.\d+)?)\b|\b([XYZIJFSP])(-?\d*\.?\d+)/gi,
      (match, cmd, letter, num) => {
        if (match.charCodeAt(0) === 40) {
          return '<span class="cg-com">' + match + '</span>';
        }
        if (cmd) {
          const u = cmd.toUpperCase();
          if (u === 'G0' || u === 'G00') return '<span class="cg-rapid">' + cmd + '</span>';
          if (u.charCodeAt(0) === 71) return '<span class="cg-gcmd">' + cmd + '</span>';
          if (u === 'M5' || u === 'M05') return '<span class="cg-moff">' + cmd + '</span>';
          return '<span class="cg-mcmd">' + cmd + '</span>';
        }
        const ul = letter.toUpperCase();
        if (ul === 'Z') {
          return '<span class="cg-axis-z">' + letter + '</span><span class="cg-num-z">' + num + '</span>';
        }
        if (ul === 'F' || ul === 'S' || ul === 'P') {
          return '<span class="cg-param">' + letter + '</span><span class="cg-pnum">' + num + '</span>';
        }
        return '<span class="cg-axis">' + letter + '</span><span class="cg-num">' + num + '</span>';
      }
    );
    const hlCom = comment ? '<span class="cg-com">' + escHtml(comment) + '</span>' : '';
    return hlCode + hlCom;
  }

  function currentGcodeText() {
    if (!cam.result) return '';
    if (cam.gcodeSubTab === 'cut') return cam.result.gcode || '';
    if (cam.gcodeSubTab === 'engrave') return cam.result.engraveGcode || '';
    return cam.result.combinedGcode || '';
  }

  function renderGcodeVirtualSlice(force) {
    if (!cam.inspectorOpen || cam.inspectorTab !== 'gcode') return;
    const lines = cam._gcodeLines;
    const listEl = cam._gcodeListEl || (cam._gcodeListEl = document.getElementById('cam-gcode-list'));
    const winEl = cam._gcodeWinEl;
    if (!listEl || !winEl || !lines || !lines.length) return;

    const viewH = listEl.clientHeight || 400;
    const scrollTop = listEl.scrollTop || 0;
    const start = Math.max(0, Math.floor(scrollTop / GCODE_ROW_H) - GCODE_OVERSCAN);
    const visCount = Math.ceil(viewH / GCODE_ROW_H) + GCODE_OVERSCAN * 2;
    const end = Math.min(lines.length, start + visCount);
    if (!force && cam._gcodeRange.start === start && cam._gcodeRange.end === end) return;

    cam._gcodeRange.start = start;
    cam._gcodeRange.end = end;
    winEl.style.transform = 'translateY(' + (start * GCODE_ROW_H) + 'px)';

    const isCombined = cam.gcodeSubTab === 'combined';
    const cache = cam._gcodeHlCache;
    const chunks = new Array(end - start);
    for (let i = start; i < end; i++) {
      let hl = cache.get(i);
      if (hl === undefined) {
        hl = highlightGcodeLine(lines[i]);
        cache.set(i, hl);
      }
      const cls = isCombined && i === cam.activeLineIdx ? 'cam-gl is-active' : 'cam-gl';
      chunks[i - start] =
        '<div class="' + cls + '" data-ln="' + i + '">' +
        '<span class="cam-gl-t">' + hl + '</span>' +
        '</div>';
    }
    winEl.innerHTML = chunks.join('');
  }

  function scheduleGcodeVirtualScroll() {
    if (cam._gcodeScrollRaf) return;
    cam._gcodeScrollRaf = requestAnimationFrame(() => {
      cam._gcodeScrollRaf = 0;
      renderGcodeVirtualSlice(false);
    });
  }

  function renderGcodeViewer() {
    cam._gcodeHlCache.clear();
    cam._gcodeRange.start = -1;
    cam._gcodeRange.end = -1;
    if (!cam.inspectorOpen || cam.inspectorTab !== 'gcode') {
      cam._gcodeLines = null;
      cam._gcodeWinEl = null;
      cam._gcodeDirty = true;
      return;
    }
    cam._gcodeDirty = false;
    const listEl = cam._gcodeListEl || (cam._gcodeListEl = document.getElementById('cam-gcode-list'));
    if (!listEl) return;
    const text = currentGcodeText();
    if (!text || !text.trim()) {
      cam._gcodeLines = [];
      cam._gcodeWinEl = null;
      listEl.innerHTML = '<div class="cam-gcode-empty">No commands in this section.</div>';
      return;
    }
    const lines = text.split('\n');
    cam._gcodeLines = lines;
    const totalH = lines.length * GCODE_ROW_H + 8;
    listEl.innerHTML = '<div class="cam-gcode-spacer" style="height:' + totalH + 'px"><div class="cam-gcode-win"></div></div>';
    cam._gcodeWinEl = listEl.firstChild && listEl.firstChild.firstChild ? listEl.firstChild.firstChild : null;
    listEl.scrollTop = 0;
    renderGcodeVirtualSlice(true);
  }

  function highlightActiveGcodeLine(lineIdx) {
    if (lineIdx === cam.activeLineIdx) return;
    if (cam.gcodeSubTab !== 'combined' || !cam.inspectorOpen || cam.inspectorTab !== 'gcode') {
      cam.activeLineIdx = lineIdx;
      return;
    }
    const listEl = cam._gcodeListEl || (cam._gcodeListEl = document.getElementById('cam-gcode-list'));
    const winEl = cam._gcodeWinEl;
    if (winEl) {
      const prevIdx = cam.activeLineIdx;
      if (prevIdx >= cam._gcodeRange.start && prevIdx < cam._gcodeRange.end) {
        const prevEl = winEl.children[prevIdx - cam._gcodeRange.start];
        if (prevEl) prevEl.classList.remove('is-active');
      }
    }
    cam.activeLineIdx = lineIdx;
    if (lineIdx >= 0 && listEl) {
      const viewH = listEl.clientHeight || 360;
      const top = lineIdx * GCODE_ROW_H;
      if (top < listEl.scrollTop) {
        listEl.scrollTop = Math.max(0, top - GCODE_ROW_H * 2);
      } else if (top + GCODE_ROW_H > listEl.scrollTop + viewH) {
        listEl.scrollTop = Math.max(0, top - viewH + GCODE_ROW_H * 3);
      }
      if (winEl && lineIdx >= cam._gcodeRange.start && lineIdx < cam._gcodeRange.end) {
        const curEl = winEl.children[lineIdx - cam._gcodeRange.start];
        if (curEl) curEl.classList.add('is-active');
      } else {
        renderGcodeVirtualSlice(true);
      }
    }
  }

  // ---- Canvas Camera & High-DPI Batched Rendering --------------------------
  const HAS_PATH2D = typeof Path2D === 'function';
  const _dashEmpty = [];
  const _dash2 = [0, 0];
  const _dash44 = [4, 4];
  const _moveDrawOrder = ['rapid', 'engrave', 'pocket', 'vcarve', 'cut_in', 'cut_out', 'cut', 'mark', 'drill'];
  const _palDark = {
    cut_out: '#38bdf8',
    cut_in: '#fb923c',
    cut: '#38bdf8',
    pocket: '#c084fc',
    vcarve: '#22d3ee',
    engrave: '#60a5fa',
    mark: '#f87171',
    drill: '#f472b6',
    rapid: 'rgba(251,191,36,0.34)'
  };
  const _palLight = {
    cut_out: '#0284c7',
    cut_in: '#ea580c',
    cut: '#0284c7',
    pocket: '#9333ea',
    vcarve: '#0891b2',
    engrave: '#2563eb',
    mark: '#dc2626',
    drill: '#db2777',
    rapid: 'rgba(180,83,9,0.36)'
  };

  function getLayerMask() {
    const L = cam.layers;
    return (L.json ? 1 : 0) |
      (L.cut ? 2 : 0) |
      (L.pocket ? 4 : 0) |
      (L.engrave ? 8 : 0) |
      (L.rapid ? 16 : 0) |
      (L.arrows ? 32 : 0) |
      (L.markers ? 64 : 0) |
      (L.vcarve ? 128 : 0) |
      (L.swath ? 256 : 0);
  }

  function getCanvasMetrics() {
    const dom = cam._dom;
    const wrap = dom.wrap || (dom.wrap = document.getElementById('cam-canvas-wrap'));
    const canvas = dom.canvas || (dom.canvas = document.getElementById('cam-canvas'));
    if (!wrap || !canvas) return null;
    const rect = wrap.getBoundingClientRect();
    cam._canvasRect = rect;
    cam._rectDirty = false;
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.floor(w * dpr);
    const ph = Math.floor(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      cam._snap.valid = false;
    }
    const ctx = dom.ctx || (dom.ctx = canvas.getContext('2d'));
    return { canvas, ctx, w, h, dpr };
  }

  function getIsoOrigin() {
    const b = cam.result && cam.result.stats && cam.result.stats.bbox;
    if (b && (b.width > 0 || b.height > 0)) {
      return { cx: (b.minX + b.maxX) * 0.5, cy: (b.minY + b.maxY) * 0.5 };
    }
    return { cx: 0, cy: 0 };
  }

  function project3D(x, y, z, out) {
    const orig = getIsoOrigin();
    const yaw = cam.isoYaw * Math.PI / 180;
    const pitch = cam.isoPitch * Math.PI / 180;
    const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
    const sp = Math.sin(pitch), cp = Math.cos(pitch);
    const dx = x - orig.cx, dy = y - orig.cy;
    const rx = dx * cyaw - dy * syaw;
    const ry = dx * syaw + dy * cyaw;
    const wx = orig.cx + rx;
    const wy = orig.cy + ry * sp - z * cp;
    const sx = cam.panX + wx * cam.zoom;
    const sy = cam.panY + wy * cam.zoom;
    if (out) { out.x = sx; out.y = sy; return out; }
    return { x: sx, y: sy };
  }

  function getGridStepMm() {
    let step = 10;
    const px10 = 10 * cam.zoom;
    if (px10 < 14) step = 50;
    if (50 * cam.zoom < 14) step = 100;
    if (px10 > 120) step = 1;
    return step;
  }

  function updateHudCoords(wx, wy) {
    const hud = cam._dom.hudCoords || (cam._dom.hudCoords = document.getElementById('cam-hud-coords'));
    if (!hud) return;
    const gridTxt = 'Grid ' + getGridStepMm() + 'mm';
    if (cam.viewMode === '3d') {
      hud.textContent = gridTxt + ' · 2.5D Yaw ' + Math.round(cam.isoYaw) + '°  Pitch ' + Math.round(cam.isoPitch) + '°';
    } else {
      const xStr = isFinite(wx) ? wx.toFixed(2) : '0.00';
      const yStr = isFinite(wy) ? wy.toFixed(2) : '0.00';
      hud.textContent = gridTxt + ' · X ' + xStr + '  Y ' + yStr;
    }
  }

  function setViewMode(mode) {
    cam.viewMode = mode === '3d' ? '3d' : '2d';
    const b2 = document.getElementById('cam-btn-view2d');
    const b3 = document.getElementById('cam-btn-view3d');
    if (b2) b2.classList.toggle('is-on', cam.viewMode === '2d');
    if (b3) b3.classList.toggle('is-on', cam.viewMode === '3d');
    saveStoredView(true);
    renderCanvas(false);
  }

  function fitView() {
    const m = getCanvasMetrics();
    if (!m) return;
    if (cam.viewMode === '3d') {
      cam.isoYaw = -35;
      cam.isoPitch = 35;
    }
    if (!cam.result || !cam.result.stats || (cam.result.stats.bbox.width <= 0 && cam.result.stats.bbox.height <= 0)) {
      cam.zoom = 3;
      cam.panX = m.w * 0.15;
      cam.panY = m.h * 0.15;
      renderCanvas(false);
      return;
    }
    const b = cam.result.stats.bbox;
    const pad = 56;
    if (cam.viewMode === '3d') {
      const orig = getIsoOrigin();
      const yaw = cam.isoYaw * Math.PI / 180;
      const pitch = cam.isoPitch * Math.PI / 180;
      const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
      const sp = Math.sin(pitch), cp = Math.cos(pitch);
      let zMin = 0, zMax = (cam.params && cam.params.machine ? cam.params.machine.safeZ : 5) || 5;
      const moves = cam.result.moves || [];
      for (let i = 0; i < moves.length; i++) {
        if (moves[i].z1 < zMin) zMin = moves[i].z1;
        if (moves[i].z2 < zMin) zMin = moves[i].z2;
        if (moves[i].z1 > zMax) zMax = moves[i].z1;
        if (moves[i].z2 > zMax) zMax = moves[i].z2;
      }
      let pMinX = Infinity, pMinY = Infinity, pMaxX = -Infinity, pMaxY = -Infinity;
      const xs = [b.minX, b.maxX], ys = [b.minY, b.maxY], zs = [zMin, zMax];
      for (let ix = 0; ix < 2; ix++) {
        for (let iy = 0; iy < 2; iy++) {
          for (let iz = 0; iz < 2; iz++) {
            const dx = xs[ix] - orig.cx, dy = ys[iy] - orig.cy;
            const rx = dx * cyaw - dy * syaw;
            const ry = dx * syaw + dy * cyaw;
            const wx = orig.cx + rx;
            const wy = orig.cy + ry * sp - zs[iz] * cp;
            if (wx < pMinX) pMinX = wx; if (wx > pMaxX) pMaxX = wx;
            if (wy < pMinY) pMinY = wy; if (wy > pMaxY) pMaxY = wy;
          }
        }
      }
      const bw = Math.max(1, pMaxX - pMinX);
      const bh = Math.max(1, pMaxY - pMinY);
      cam.zoom = Math.max(0.05, Math.min(80, Math.min((m.w - pad * 2) / bw, (m.h - pad * 2) / bh)));
      cam.panX = m.w * 0.5 - ((pMinX + pMaxX) * 0.5) * cam.zoom;
      cam.panY = m.h * 0.5 - ((pMinY + pMaxY) * 0.5) * cam.zoom;
      saveStoredView(true);
      renderCanvas(false);
      return;
    }
    const bw = Math.max(1, b.width);
    const bh = Math.max(1, b.height);
    const zx = (m.w - pad * 2) / bw;
    const zy = (m.h - pad * 2) / bh;
    cam.zoom = Math.max(0.05, Math.min(80, Math.min(zx, zy)));
    const cx = (b.minX + b.maxX) * 0.5;
    const cy = (b.minY + b.maxY) * 0.5;
    cam.panX = m.w * 0.5 - cx * cam.zoom;
    cam.panY = m.h * 0.5 - cy * cam.zoom;
    saveStoredView(true);
    renderCanvas(false);
  }

  function isDarkTheme() {
    return document.documentElement.getAttribute('data-theme') !== 'light';
  }

  function getSimSnapshot() {
    const moves = (cam.result && cam.result.moves) || [];
    if (!moves.length) return null;
    const total = cam.result.stats.totalTimeSec || 0;
    const done = cam.sim.progress >= 0.9999;
    const targetT = done ? total : (cam.sim.progress * total);

    // Binary search for active move
    let lo = 0, hi = moves.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (moves[mid].cumTimeSec < targetT) lo = mid + 1;
      else hi = mid;
    }
    const mv = moves[lo];
    const prevT = lo > 0 ? moves[lo - 1].cumTimeSec : 0;
    const span = Math.max(1e-6, mv.cumTimeSec - prevT);
    const frac = done ? 1 : Math.max(0, Math.min(1, (targetT - prevT) / span));
    return {
      moveIdx: lo,
      frac,
      x: mv.x1 + (mv.x2 - mv.x1) * frac,
      y: mv.y1 + (mv.y2 - mv.y1) * frac,
      z: mv.z1 + (mv.z2 - mv.z1) * frac,
      feed: mv.feed,
      power: mv.power,
      isRapid: mv.isRapid,
      lineIndex: mv.lineIndex,
      timeSec: targetT,
      totalSec: total
    };
  }

  // Build spatial Path2D render cache once per cam.result
  function buildRenderCache(res) {
    const cache = {
      res,
      overlayCells: [],
      overlayStyleKeys: [],
      overlayStyleMeta: Object.create(null),
      moveCells: [],
      hasMoveStyle: Object.create(null),
      maxArrowLen: 0,
      seqChunks: null,
      totalSegments: 0
    };
    if (!HAS_PATH2D || !res) return cache;

    // 1. Source Overlay spatial Path2D buckets
    const overlay = res.sourceOverlay;
    let totalOverlayPts = 0;
    if (overlay && overlay.length) {
      let oMinX = Infinity, oMinY = Infinity, oMaxX = -Infinity, oMaxY = -Infinity;
      for (let i = 0; i < overlay.length; i++) {
        const pts = overlay[i].pts;
        if (!pts || pts.length < 2) continue;
        totalOverlayPts += pts.length;
        for (let k = 0; k < pts.length; k++) {
          const px = pts[k][0], py = pts[k][1];
          if (px < oMinX) oMinX = px;
          if (py < oMinY) oMinY = py;
          if (px > oMaxX) oMaxX = px;
          if (py > oMaxY) oMaxY = py;
        }
      }
      if (oMinX <= oMaxX) {
        const oGrid = totalOverlayPts > 2500 ? 8 : 1;
        const spanX = Math.max(1e-3, oMaxX - oMinX);
        const spanY = Math.max(1e-3, oMaxY - oMinY);
        const gridCells = new Array(oGrid * oGrid);

        for (let i = 0; i < overlay.length; i++) {
          const item = overlay[i];
          const pts = item.pts;
          if (!pts || pts.length < 2) continue;

          let ix0 = Infinity, iy0 = Infinity, ix1 = -Infinity, iy1 = -Infinity;
          for (let k = 0; k < pts.length; k++) {
            const px = pts[k][0], py = pts[k][1];
            if (px < ix0) ix0 = px;
            if (py < iy0) iy0 = py;
            if (px > ix1) ix1 = px;
            if (py > iy1) iy1 = py;
          }

          let cellIdx = 0;
          if (oGrid > 1) {
            const mx = (ix0 + ix1) * 0.5;
            const my = (iy0 + iy1) * 0.5;
            const gx = Math.max(0, Math.min(oGrid - 1, Math.floor(((mx - oMinX) / spanX) * oGrid)));
            const gy = Math.max(0, Math.min(oGrid - 1, Math.floor(((my - oMinY) / spanY) * oGrid)));
            cellIdx = gy * oGrid + gx;
          }
          let cell = gridCells[cellIdx];
          if (!cell) {
            cell = {
              minX: ix0, minY: iy0, maxX: ix1, maxY: iy1,
              fillGray: null, fillYellow: null,
              strokes: Object.create(null)
            };
            gridCells[cellIdx] = cell;
          } else {
            if (ix0 < cell.minX) cell.minX = ix0;
            if (iy0 < cell.minY) cell.minY = iy0;
            if (ix1 > cell.maxX) cell.maxX = ix1;
            if (iy1 > cell.maxY) cell.maxY = iy1;
          }

          if (item.closed) {
            if (item.fill === '#808000' || item.fill === '#808080' || item.fill === 'gray') {
              if (!cell.fillGray) cell.fillGray = new Path2D();
              cell.fillGray.moveTo(pts[0][0], pts[0][1]);
              for (let k = 1; k < pts.length; k++) cell.fillGray.lineTo(pts[k][0], pts[k][1]);
              cell.fillGray.closePath();
            } else if (item.fill === '#ffff00' || item.fill === 'yellow') {
              if (!cell.fillYellow) cell.fillYellow = new Path2D();
              cell.fillYellow.moveTo(pts[0][0], pts[0][1]);
              for (let k = 1; k < pts.length; k++) cell.fillYellow.lineTo(pts[k][0], pts[k][1]);
              cell.fillYellow.closePath();
            }
          }

          const c = (item.color || '#000000').toLowerCase();
          let styleKey;
          if (!cache.overlayStyleMeta[styleKey = (
            c === '#000000' ? 'black' :
            item.op === 'guide' ? 'guide' :
            item.op === 'cuttab' ? 'cuttab' :
            item.op === 'startpoint' ? 'startpoint' :
            ('c:' + c)
          )]) {
            cache.overlayStyleKeys.push(styleKey);
            if (styleKey === 'black') {
              cache.overlayStyleMeta[styleKey] = { kind: 'black', color: '', lineWidth: 1.15, dashA: 0, dashB: 0 };
            } else if (styleKey === 'guide') {
              cache.overlayStyleMeta[styleKey] = { kind: 'guide', color: '', lineWidth: 1.15, dashA: 6, dashB: 4 };
            } else if (styleKey === 'cuttab') {
              cache.overlayStyleMeta[styleKey] = { kind: 'cuttab', color: '', lineWidth: 2, dashA: 3, dashB: 2 };
            } else if (styleKey === 'startpoint') {
              cache.overlayStyleMeta[styleKey] = { kind: 'startpoint', color: '', lineWidth: 2, dashA: 0, dashB: 0 };
            } else {
              cache.overlayStyleMeta[styleKey] = { kind: 'color', color: c, lineWidth: 1.15, dashA: 0, dashB: 0 };
            }
          }

          let sp = cell.strokes[styleKey];
          if (!sp) sp = cell.strokes[styleKey] = new Path2D();
          sp.moveTo(pts[0][0], pts[0][1]);
          for (let k = 1; k < pts.length; k++) sp.lineTo(pts[k][0], pts[k][1]);
          if (item.closed) sp.closePath();
        }

        for (let i = 0; i < gridCells.length; i++) {
          if (gridCells[i]) cache.overlayCells.push(gridCells[i]);
        }
      }
    }

    // 2. Moves spatial Path2D buckets (polyline-chained) + Arrow candidates
    const moves = res.moves || [];
    if (moves.length) {
      let mMinX = Infinity, mMinY = Infinity, mMaxX = -Infinity, mMaxY = -Infinity;
      for (let i = 0; i < moves.length; i++) {
        const mv = moves[i];
        const dx = mv.x2 - mv.x1, dy = mv.y2 - mv.y1;
        if (dx * dx + dy * dy < 1e-10) continue;
        if (mv.x1 < mMinX) mMinX = mv.x1;
        if (mv.y1 < mMinY) mMinY = mv.y1;
        if (mv.x1 > mMaxX) mMaxX = mv.x1;
        if (mv.y1 > mMaxY) mMaxY = mv.y1;
        if (mv.x2 < mMinX) mMinX = mv.x2;
        if (mv.y2 < mMinY) mMinY = mv.y2;
        if (mv.x2 > mMaxX) mMaxX = mv.x2;
        if (mv.y2 > mMaxY) mMaxY = mv.y2;
      }

      if (mMinX <= mMaxX) {
        const mGrid = moves.length > 1500 ? 8 : 1;
        const spanX = Math.max(1e-3, mMaxX - mMinX);
        const spanY = Math.max(1e-3, mMaxY - mMinY);
        const gridCells = new Array(mGrid * mGrid);

        for (let i = 0; i < moves.length; i++) {
          const mv = moves[i];
          const dx = mv.x2 - mv.x1, dy = mv.y2 - mv.y1;
          const lenSq = dx * dx + dy * dy;
          if (lenSq < 1e-10) continue;

          let cellIdx = 0;
          if (mGrid > 1) {
            const mx = (mv.x1 + mv.x2) * 0.5;
            const my = (mv.y1 + mv.y2) * 0.5;
            const gx = Math.max(0, Math.min(mGrid - 1, Math.floor(((mx - mMinX) / spanX) * mGrid)));
            const gy = Math.max(0, Math.min(mGrid - 1, Math.floor(((my - mMinY) / spanY) * mGrid)));
            cellIdx = gy * mGrid + gx;
          }

          let cell = gridCells[cellIdx];
          if (!cell) {
            cell = {
              minX: Math.min(mv.x1, mv.x2),
              minY: Math.min(mv.y1, mv.y2),
              maxX: Math.max(mv.x1, mv.x2),
              maxY: Math.max(mv.y1, mv.y2),
              paths: Object.create(null),
              lastPt: Object.create(null),
              arrows: [],
              maxArrowLen: 0
            };
            gridCells[cellIdx] = cell;
          } else {
            if (mv.x1 < cell.minX) cell.minX = mv.x1;
            if (mv.y1 < cell.minY) cell.minY = mv.y1;
            if (mv.x1 > cell.maxX) cell.maxX = mv.x1;
            if (mv.y1 > cell.maxY) cell.maxY = mv.y1;
            if (mv.x2 < cell.minX) cell.minX = mv.x2;
            if (mv.y2 < cell.minY) cell.minY = mv.y2;
            if (mv.x2 > cell.maxX) cell.maxX = mv.x2;
            if (mv.y2 > cell.maxY) cell.maxY = mv.y2;
          }

          const styleKey = mv.isRapid ? 'rapid' : (mv.type || 'cut');
          cache.hasMoveStyle[styleKey] = true;
          let path = cell.paths[styleKey];
          if (!path) {
            path = cell.paths[styleKey] = new Path2D();
            cell.lastPt[styleKey] = { x: NaN, y: NaN };
          }
          const lp = cell.lastPt[styleKey];
          // Use a loose geometric epsilon (world units), not bit-precision. With a
          // tight 1e-6 threshold, consecutive segments that should connect get split
          // into separate subpaths; stroking many subpaths with a thick lineJoin
          // leaves visible gaps — the missing cut_in/cut_out lines with many objects.
          if (!(Math.abs(mv.x1 - lp.x) <= 1e-4 && Math.abs(mv.y1 - lp.y) <= 1e-4)) {
            path.moveTo(mv.x1, mv.y1);
          }
          path.lineTo(mv.x2, mv.y2);
          lp.x = mv.x2;
          lp.y = mv.y2;

          if (!mv.isRapid && mv.type !== 'engrave') {
            const len = Math.sqrt(lenSq);
            if (len >= 0.15) {
              cell.arrows.push({
                mx: (mv.x1 + mv.x2) * 0.5,
                my: (mv.y1 + mv.y2) * 0.5,
                len,
                cos: dx / len,
                sin: dy / len,
                styleKey,
                moveIdx: i
              });
              if (len > cell.maxArrowLen) cell.maxArrowLen = len;
              if (len > cache.maxArrowLen) cache.maxArrowLen = len;
            }
          }
        }

        for (let i = 0; i < gridCells.length; i++) {
          const c = gridCells[i];
          if (c) {
            c.lastPt = null; // free build-only cursor state
            cache.moveCells.push(c);
          }
        }
      }
    }

    cache.totalSegments = moves.length + totalOverlayPts;
    return cache;
  }

  function ensureSeqChunks(cache, moves) {
    if (cache.seqChunks || !HAS_PATH2D) return cache.seqChunks;
    const CHUNK_SIZE = 512;
    const chunks = [];
    for (let start = 0; start < moves.length; start += CHUNK_SIZE) {
      const end = Math.min(moves.length, start + CHUNK_SIZE);
      const chunk = {
        startIdx: start,
        endIdx: end,
        minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
        paths: Object.create(null)
      };
      const lastPt = Object.create(null);
      let hasAny = false;
      for (let i = start; i < end; i++) {
        const mv = moves[i];
        const dx = mv.x2 - mv.x1, dy = mv.y2 - mv.y1;
        if (dx * dx + dy * dy < 1e-10) continue;
        hasAny = true;
        if (mv.x1 < chunk.minX) chunk.minX = mv.x1;
        if (mv.y1 < chunk.minY) chunk.minY = mv.y1;
        if (mv.x1 > chunk.maxX) chunk.maxX = mv.x1;
        if (mv.y1 > chunk.maxY) chunk.maxY = mv.y1;
        if (mv.x2 < chunk.minX) chunk.minX = mv.x2;
        if (mv.y2 < chunk.minY) chunk.minY = mv.y2;
        if (mv.x2 > chunk.maxX) chunk.maxX = mv.x2;
        if (mv.y2 > chunk.maxY) chunk.maxY = mv.y2;

        const styleKey = mv.isRapid ? 'rapid' : (mv.type || 'cut');
        let path = chunk.paths[styleKey];
        if (!path) {
          path = chunk.paths[styleKey] = new Path2D();
          lastPt[styleKey] = { x: NaN, y: NaN };
        }
        const lp = lastPt[styleKey];
        if (!(Math.abs(mv.x1 - lp.x) <= 1e-4 && Math.abs(mv.y1 - lp.y) <= 1e-4)) {
          path.moveTo(mv.x1, mv.y1);
        }
        path.lineTo(mv.x2, mv.y2);
        lp.x = mv.x2;
        lp.y = mv.y2;
      }
      if (hasAny) chunks.push(chunk);
      else chunks.push(null);
    }
    cache.seqChunks = chunks;
    return chunks;
  }

  function isMoveStyleVisible(styleKey) {
    if (styleKey === 'rapid') return cam.layers.rapid;
    if (styleKey === 'pocket') return cam.layers.pocket;
    if (styleKey === 'vcarve') return cam.layers.vcarve;
    if (styleKey === 'engrave') return cam.layers.engrave;
    return cam.layers.cut;
  }

  function layerVisibleForMove(mv) {
    if (mv.isRapid) return cam.layers.rapid;
    if (mv.type === 'pocket') return cam.layers.pocket;
    if (mv.type === 'vcarve') return cam.layers.vcarve;
    if (mv.type === 'engrave') return cam.layers.engrave;
    return cam.layers.cut;
  }

  function drawBitWidthSwath(ctx, res, snap, isScrubbing, dark, palette) {
    if (!cam.layers.swath || !res || !Array.isArray(res.moves) || !res.moves.length) return;
    const moves = res.moves;
    const activeMoveIdx = snap ? snap.moveIdx : moves.length;
    const limit = isScrubbing ? Math.min(moves.length, activeMoveIdx) : moves.length;
    const dia = Math.max(0.1, Number(cam.params && cam.params.machine && cam.params.machine.toolDiameter) || 0.2);
    const vAng = (cam.params && cam.params.vcarve && Number(cam.params.vcarve.vAngleDeg)) || 90;
    const tanHalf = Math.max(0.05, Math.tan((vAng * 0.5) * Math.PI / 180));
    const isLaser = !!(cam.params && cam.params.machine && cam.params.machine.mode === 'laser');

    ctx.save();
    ctx.globalAlpha = dark ? 0.26 : 0.22;

    // 1. V-Carve tapered capsules (width = 2 * |Z| * tan(vAngle/2))
    if (cam.layers.vcarve) {
      ctx.fillStyle = palette.vcarve;
      ctx.beginPath();
      let anyVc = false;
      for (let i = 0; i < limit; i++) {
        const mv = moves[i];
        if (mv.isRapid || mv.type !== 'vcarve') continue;
        const r1 = isLaser ? dia * 0.5 : (mv.z1 < 0 ? Math.max(0.04, -mv.z1 * tanHalf) : 0);
        const r2 = isLaser ? dia * 0.5 : (mv.z2 < 0 ? Math.max(0.04, -mv.z2 * tanHalf) : 0);
        if (r1 <= 0.01 && r2 <= 0.01) continue;
        const dx = mv.x2 - mv.x1, dy = mv.y2 - mv.y1;
        const len = Math.hypot(dx, dy);
        if (len > 1e-4) {
          const dr = r1 - r2;
          if (Math.abs(dr) < len - 1e-5) {
            const ux = dx / len, uy = dy / len;
            const nx = -uy, ny = ux;
            const sinA = dr / len;
            const cosA = Math.sqrt(Math.max(0, 1 - sinA * sinA));
            const t1x = ux * sinA + nx * cosA, t1y = uy * sinA + ny * cosA;
            const t2x = ux * sinA - nx * cosA, t2y = uy * sinA - ny * cosA;
            ctx.moveTo(mv.x1 + r1 * t1x, mv.y1 + r1 * t1y);
            ctx.lineTo(mv.x2 + r2 * t1x, mv.y2 + r2 * t1y);
            ctx.lineTo(mv.x2 + r2 * t2x, mv.y2 + r2 * t2y);
            ctx.lineTo(mv.x1 + r1 * t2x, mv.y1 + r1 * t2y);
            ctx.closePath();
          }
          if (r1 > 0.02) {
            ctx.moveTo(mv.x1 + r1, mv.y1);
            ctx.arc(mv.x1, mv.y1, r1, 0, Math.PI * 2);
          }
          if (r2 > 0.02) {
            ctx.moveTo(mv.x2 + r2, mv.y2);
            ctx.arc(mv.x2, mv.y2, r2, 0, Math.PI * 2);
          }
          anyVc = true;
        } else {
          const rm = Math.max(r1, r2);
          if (rm > 0.02) {
            ctx.moveTo(mv.x2 + rm, mv.y2);
            ctx.arc(mv.x2, mv.y2, rm, 0, Math.PI * 2);
            anyVc = true;
          }
        }
      }
      if (anyVc) ctx.fill();
    }

    // 2. Constant-diameter tool/kerf swaths (Cut, Pocket, Mark, Engrave, Drill)
    const groups = new Map();
    for (let i = 0; i < limit; i++) {
      const mv = moves[i];
      if (mv.isRapid || mv.type === 'vcarve' || !layerVisibleForMove(mv)) continue;
      if (!isLaser && mv.z1 >= 0 && mv.z2 >= 0) continue;
      const sk = mv.type || 'cut';
      let arr = groups.get(sk);
      if (!arr) { arr = []; groups.set(sk, arr); }
      arr.push(mv);
    }
    ctx.lineWidth = dia;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(_dashEmpty);
    for (const [sk, arr] of groups) {
      ctx.strokeStyle = palette[sk] || palette.cut;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const mv = arr[i];
        ctx.moveTo(mv.x1, mv.y1);
        ctx.lineTo(mv.x2, mv.y2);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawVectorLayers(ctx, res, cache, w, h, dpr, zoom, panX, panY, dark, palette, snap, isScrubbing) {
    const padWorld = 6 / zoom;
    const wx0 = -panX / zoom - padWorld;
    const wy0 = -panY / zoom - padWorld;
    const wx1 = (w - panX) / zoom + padWorld;
    const wy1 = (h - panY) / zoom + padWorld;

    // World-space transform for Path2D layers
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * panX, dpr * panY);

    // 2a. Physical Tool / V-Bit Cut Width Swath (underneath crisp CAD & toolpath lines)
    drawBitWidthSwath(ctx, res, snap, isScrubbing, dark, palette);

    // 2b. Bitmap Engrave raster overlays (clipped to #ffff00 yellow boundary)
    if (cam.layers.engrave && res && Array.isArray(res.bitmapOverlays) && res.bitmapOverlays.length) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      for (const ov of res.bitmapOverlays) {
        if (ov && ov.canvas) {
          ctx.drawImage(ov.canvas, ov.x, ov.y, ov.w, ov.h);
        }
      }
      ctx.restore();
    }

    // 3. Overlay Layer 1: Received JSON Vector Paths (batched by style)
    if (cam.layers.json && cache.overlayCells.length) {
      const oCells = cache.overlayCells;

      // Pass 1: Fills
      ctx.fillStyle = dark ? 'rgba(148,163,184,0.10)' : 'rgba(100,116,139,0.10)';
      for (let i = 0; i < oCells.length; i++) {
        const c = oCells[i];
        if (!c.fillGray || c.maxX < wx0 || c.minX > wx1 || c.maxY < wy0 || c.minY > wy1) continue;
        ctx.fill(c.fillGray);
      }
      ctx.fillStyle = 'rgba(250,204,21,0.13)';
      for (let i = 0; i < oCells.length; i++) {
        const c = oCells[i];
        if (!c.fillYellow || c.maxX < wx0 || c.minX > wx1 || c.maxY < wy0 || c.minY > wy1) continue;
        ctx.fill(c.fillYellow);
      }

      // Pass 2: Strokes grouped by style
      const sKeys = cache.overlayStyleKeys;
      for (let s = 0; s < sKeys.length; s++) {
        const key = sKeys[s];
        const meta = cache.overlayStyleMeta[key];
        if (meta.kind === 'black') {
          ctx.strokeStyle = dark ? 'rgba(226,232,240,0.42)' : 'rgba(15,23,42,0.36)';
          ctx.globalAlpha = 1;
        } else if (meta.kind === 'guide') {
          ctx.strokeStyle = dark ? 'rgba(34,197,94,0.45)' : 'rgba(22,163,74,0.48)';
          ctx.globalAlpha = 1;
        } else if (meta.kind === 'cuttab') {
          ctx.strokeStyle = 'rgba(245,158,11,0.85)';
          ctx.globalAlpha = 1;
        } else if (meta.kind === 'startpoint') {
          ctx.strokeStyle = 'rgba(20,184,166,0.9)';
          ctx.globalAlpha = 1;
        } else {
          ctx.strokeStyle = meta.color;
          ctx.globalAlpha = dark ? 0.55 : 0.45;
        }
        ctx.lineWidth = meta.lineWidth / zoom;
        if (meta.dashA > 0) {
          _dash2[0] = meta.dashA / zoom;
          _dash2[1] = meta.dashB / zoom;
          ctx.setLineDash(_dash2);
        } else {
          ctx.setLineDash(_dashEmpty);
        }

        for (let i = 0; i < oCells.length; i++) {
          const c = oCells[i];
          if (c.maxX < wx0 || c.minX > wx1 || c.maxY < wy0 || c.minY > wy1) continue;
          const p = c.strokes[key];
          if (p) ctx.stroke(p);
        }
      }
      ctx.globalAlpha = 1;
      ctx.setLineDash(_dashEmpty);
    }

    // 4. Overlay Layer 2: Generated G-Code Toolpaths
    const moves = res.moves || [];
    const activeMoveIdx = snap ? snap.moveIdx : moves.length;

    if (!isScrubbing) {
      const mCells = cache.moveCells;
      for (let s = 0; s < _moveDrawOrder.length; s++) {
        const styleKey = _moveDrawOrder[s];
        if (!cache.hasMoveStyle[styleKey] || !isMoveStyleVisible(styleKey)) continue;
        ctx.strokeStyle = palette[styleKey] || palette.cut;
        if (styleKey === 'rapid') {
          ctx.lineWidth = 1 / zoom;
          _dash2[0] = 4 / zoom;
          _dash2[1] = 4 / zoom;
          ctx.setLineDash(_dash2);
        } else {
          ctx.lineWidth = 1.85 / zoom;
          ctx.setLineDash(_dashEmpty);
        }
        for (let i = 0; i < mCells.length; i++) {
          const c = mCells[i];
          if (c.maxX < wx0 || c.minX > wx1 || c.maxY < wy0 || c.minY > wy1) continue;
          const p = c.paths[styleKey];
          if (p) ctx.stroke(p);
        }
      }
      ctx.setLineDash(_dashEmpty);
    } else {
      const chunks = ensureSeqChunks(cache, moves);
      const activeChunkIdx = activeMoveIdx >> 9;
      if (chunks) {
        // Draw completed and future chunks batched by style
        for (let phase = 0; phase < 2; phase++) {
          const isFuturePhase = phase === 1;
          const cStart = isFuturePhase ? activeChunkIdx + 1 : 0;
          const cEnd = isFuturePhase ? chunks.length : activeChunkIdx;
          if (cStart >= cEnd) continue;
          ctx.globalAlpha = isFuturePhase ? 0.2 : 1;
          for (let s = 0; s < _moveDrawOrder.length; s++) {
            const styleKey = _moveDrawOrder[s];
            if (!cache.hasMoveStyle[styleKey] || !isMoveStyleVisible(styleKey)) continue;
            ctx.strokeStyle = palette[styleKey] || palette.cut;
            if (styleKey === 'rapid') {
              ctx.lineWidth = 1 / zoom;
              _dash2[0] = 4 / zoom;
              _dash2[1] = 4 / zoom;
              ctx.setLineDash(_dash2);
            } else {
              ctx.lineWidth = 1.85 / zoom;
              ctx.setLineDash(_dashEmpty);
            }
            for (let ci = cStart; ci < cEnd; ci++) {
              const ch = chunks[ci];
              if (!ch || ch.maxX < wx0 || ch.minX > wx1 || ch.maxY < wy0 || ch.minY > wy1) continue;
              const p = ch.paths[styleKey];
              if (p) ctx.stroke(p);
            }
          }
        }
      }

      // Draw active chunk (<= 512 moves) individually so active move splits cleanly
      const mStart = activeChunkIdx << 9;
      const mEnd = Math.min(moves.length, mStart + 512);
      for (let i = mStart; i < mEnd; i++) {
        const mv = moves[i];
        if (!layerVisibleForMove(mv)) continue;
        const dx = mv.x2 - mv.x1, dy = mv.y2 - mv.y1;
        if (dx * dx + dy * dy < 1e-10) continue;

        ctx.strokeStyle = mv.isRapid ? palette.rapid : (palette[mv.type] || palette.cut);
        if (mv.isRapid) {
          _dash2[0] = 4 / zoom;
          _dash2[1] = 4 / zoom;
          ctx.setLineDash(_dash2);
        } else {
          ctx.setLineDash(_dashEmpty);
        }

        if (i === activeMoveIdx) {
          const mx = mv.x1 + dx * snap.frac;
          const my = mv.y1 + dy * snap.frac;
          ctx.globalAlpha = 1;
          ctx.lineWidth = (mv.isRapid ? 1 : 2.2) / zoom;
          ctx.beginPath();
          ctx.moveTo(mv.x1, mv.y1);
          ctx.lineTo(mx, my);
          ctx.stroke();

          ctx.globalAlpha = 0.22;
          ctx.lineWidth = (mv.isRapid ? 1 : 1.4) / zoom;
          ctx.beginPath();
          ctx.moveTo(mx, my);
          ctx.lineTo(mv.x2, mv.y2);
          ctx.stroke();
        } else {
          ctx.globalAlpha = i > activeMoveIdx ? 0.2 : 1;
          ctx.lineWidth = (mv.isRapid ? 1 : 1.85) / zoom;
          ctx.beginPath();
          ctx.moveTo(mv.x1, mv.y1);
          ctx.lineTo(mv.x2, mv.y2);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.setLineDash(_dashEmpty);
    }

    // Screen-pixel space for fixed-pixel arrowheads & markers
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Directional arrowheads (culled by viewport & min pixel length, batched per color)
    if (cam.layers.arrows && cache.maxArrowLen >= 18 / zoom) {
      const minWorldLen = 18 / zoom;
      const mCells = cache.moveCells;
      const arrowPaths = Object.create(null);
      let anyArrows = false;

      for (let ci = 0; ci < mCells.length; ci++) {
        const c = mCells[ci];
        if (c.maxArrowLen < minWorldLen) continue;
        if (c.maxX < wx0 || c.minX > wx1 || c.maxY < wy0 || c.minY > wy1) continue;
        const arr = c.arrows;
        let arrowAccPx = 0;
        for (let j = 0; j < arr.length; j++) {
          const a = arr[j];
          if (isScrubbing && a.moveIdx > activeMoveIdx) break;
          if (!isMoveStyleVisible(a.styleKey)) continue;
          arrowAccPx += a.len * zoom;
          if (a.len >= minWorldLen && arrowAccPx >= 64) {
            arrowAccPx = 0;
            if (a.mx < wx0 || a.mx > wx1 || a.my < wy0 || a.my > wy1) continue;
            let p = arrowPaths[a.styleKey];
            if (!p) p = arrowPaths[a.styleKey] = new Path2D();
            const sx = panX + a.mx * zoom;
            const sy = panY + a.my * zoom;
            const cs = a.cos, sn = a.sin;
            p.moveTo(sx + cs * 4.5, sy + sn * 4.5);
            p.lineTo(sx - cs * 3.5 + sn * 3, sy - sn * 3.5 - cs * 3);
            p.lineTo(sx - cs * 2.2, sy - sn * 2.2);
            p.lineTo(sx - cs * 3.5 - sn * 3, sy - sn * 3.5 + cs * 3);
            p.closePath();
            anyArrows = true;
          }
        }
      }
      if (anyArrows) {
        for (const styleKey in arrowPaths) {
          ctx.fillStyle = palette[styleKey] || palette.cut;
          ctx.fill(arrowPaths[styleKey]);
        }
      }
    }

    // 5. Markers: Cutting Tabs, Dogbones, Drills (viewport-culled & batched)
    if (cam.layers.markers && res.markers) {
      const tabs = res.markers.tabs;
      if (tabs && tabs.length) {
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        let any = false;
        for (let i = 0; i < tabs.length; i++) {
          const tb = tabs[i];
          if ((tb.x1 < wx0 && tb.x2 < wx0) || (tb.x1 > wx1 && tb.x2 > wx1) ||
              (tb.y1 < wy0 && tb.y2 < wy0) || (tb.y1 > wy1 && tb.y2 > wy1)) continue;
          ctx.moveTo(panX + tb.x1 * zoom, panY + tb.y1 * zoom);
          ctx.lineTo(panX + tb.x2 * zoom, panY + tb.y2 * zoom);
          any = true;
        }
        if (any) ctx.stroke();
        ctx.lineCap = 'butt';
      }

      const dogbones = res.markers.dogbones;
      if (dogbones && dogbones.length) {
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let any = false;
        for (let i = 0; i < dogbones.length; i++) {
          const db = dogbones[i];
          if (db.x < wx0 || db.x > wx1 || db.y < wy0 || db.y > wy1) continue;
          const sx = panX + db.x * zoom;
          const sy = panY + db.y * zoom;
          ctx.moveTo(sx + 4, sy);
          ctx.arc(sx, sy, 4, 0, Math.PI * 2);
          any = true;
        }
        if (any) ctx.stroke();
      }

      const drills = res.markers.drills;
      if (drills && drills.length) {
        const padD = 18 / zoom;
        const dx0 = wx0 - padD, dx1 = wx1 + padD, dy0 = wy0 - padD, dy1 = wy1 + padD;
        ctx.strokeStyle = palette.drill;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        let any = false;
        for (let i = 0; i < drills.length; i++) {
          const dr = drills[i];
          if (dr.x < dx0 || dr.x > dx1 || dr.y < dy0 || dr.y > dy1) continue;
          const sx = panX + dr.x * zoom;
          const sy = panY + dr.y * zoom;
          const rad = Math.max(4.5, Math.min(14, dr.r * zoom));
          ctx.moveTo(sx + rad, sy);
          ctx.arc(sx, sy, rad, 0, Math.PI * 2);
          ctx.moveTo(sx - rad - 3, sy);
          ctx.lineTo(sx + rad + 3, sy);
          ctx.moveTo(sx, sy - rad - 3);
          ctx.lineTo(sx, sy + rad + 3);
          any = true;
        }
        if (any) ctx.stroke();
      }
    }
  }

  function scheduleCrispRedraw() {
    if (cam._crispTimer) clearTimeout(cam._crispTimer);
    cam._crispTimer = setTimeout(() => {
      cam._crispTimer = 0;
      if (isCamVisible()) renderCanvas(false);
    }, 90);
  }

  function scheduleRender(interactive) {
    if (interactive) cam._pendingInteractive = true;
    if (cam._renderRaf) return;
    cam._renderRaf = requestAnimationFrame(() => {
      cam._renderRaf = 0;
      const isInt = cam._pendingInteractive;
      cam._pendingInteractive = false;
      renderCanvas(isInt);
    });
  }

  function renderCanvas3D(ctx, w, h, dpr, dark) {
    const res = cam.result;
    const palette = dark ? _palDark : _palLight;
    const snap = getSimSnapshot();
    const isScrubbing = !!(snap && cam.sim.progress < 0.9999);
    const pA = { x: 0, y: 0 }, pB = { x: 0, y: 0 };

    // 1. 3D Grid on Z=0 plane around job bounds (or origin)
    if (cam.layers.grid) {
      const step = getGridStepMm();
      const bb = res && res.stats && res.stats.bbox;
      const gx0 = bb && bb.width > 0 ? Math.floor((bb.minX - 20) / step) * step : -50;
      const gx1 = bb && bb.width > 0 ? Math.ceil((bb.maxX + 20) / step) * step : 150;
      const gy0 = bb && bb.height > 0 ? Math.floor((bb.minY - 20) / step) * step : -50;
      const gy1 = bb && bb.height > 0 ? Math.ceil((bb.maxY + 20) / step) * step : 150;
      ctx.lineWidth = 1;
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.065)';
      ctx.beginPath();
      for (let x = gx0; x <= gx1; x += step) {
        project3D(x, gy0, 0, pA); project3D(x, gy1, 0, pB);
        ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y);
      }
      for (let y = gy0; y <= gy1; y += step) {
        project3D(gx0, y, 0, pA); project3D(gx1, y, 0, pB);
        ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y);
      }
      ctx.stroke();

      // 3D XYZ Origin Axes
      const axLen = Math.max(15, Math.min(40, step * 2));
      const o0 = project3D(0, 0, 0);
      const px = project3D(axLen, 0, 0);
      const py = project3D(0, axLen, 0);
      const pz = project3D(0, 0, axLen * 0.65);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = dark ? 'rgba(239,68,68,0.75)' : 'rgba(220,38,38,0.75)';
      ctx.beginPath(); ctx.moveTo(o0.x, o0.y); ctx.lineTo(px.x, px.y); ctx.stroke();
      ctx.strokeStyle = dark ? 'rgba(34,197,94,0.75)' : 'rgba(22,163,74,0.75)';
      ctx.beginPath(); ctx.moveTo(o0.x, o0.y); ctx.lineTo(py.x, py.y); ctx.stroke();
      ctx.strokeStyle = dark ? 'rgba(56,189,248,0.85)' : 'rgba(2,132,199,0.85)';
      ctx.beginPath(); ctx.moveTo(o0.x, o0.y); ctx.lineTo(pz.x, pz.y); ctx.stroke();
      ctx.font = '600 10px ui-monospace, monospace';
      ctx.fillStyle = dark ? 'rgba(239,68,68,0.9)' : '#dc2626'; ctx.fillText('X', px.x + 3, px.y + 3);
      ctx.fillStyle = dark ? 'rgba(34,197,94,0.9)' : '#16a34a'; ctx.fillText('Y', py.x + 3, py.y + 3);
      ctx.fillStyle = dark ? 'rgba(56,189,248,0.95)' : '#0284c7'; ctx.fillText('Z+', pz.x + 3, pz.y - 3);
    }

    if (!res) return;

    // 2. 3D Stock Bounding Box Wireframe (Z=0 top surface + Z=minZ bottom)
    const bb = res.stats && res.stats.bbox;
    if (bb && (bb.width > 0 || bb.height > 0)) {
      let minZ = 0;
      const moves = res.moves || [];
      for (let i = 0; i < moves.length; i++) {
        if (moves[i].z1 < minZ) minZ = moves[i].z1;
        if (moves[i].z2 < minZ) minZ = moves[i].z2;
      }
      const c00 = project3D(bb.minX, bb.minY, 0);
      const c10 = project3D(bb.maxX, bb.minY, 0);
      const c11 = project3D(bb.maxX, bb.maxY, 0);
      const c01 = project3D(bb.minX, bb.maxY, 0);
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.38)' : 'rgba(100,116,139,0.45)';
      ctx.setLineDash(_dash44);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(c00.x, c00.y); ctx.lineTo(c10.x, c10.y); ctx.lineTo(c11.x, c11.y); ctx.lineTo(c01.x, c01.y); ctx.closePath();
      if (minZ < -0.05) {
        const b00 = project3D(bb.minX, bb.minY, minZ);
        const b10 = project3D(bb.maxX, bb.minY, minZ);
        const b11 = project3D(bb.maxX, bb.maxY, minZ);
        const b01 = project3D(bb.minX, bb.maxY, minZ);
        ctx.moveTo(b00.x, b00.y); ctx.lineTo(b10.x, b10.y); ctx.lineTo(b11.x, b11.y); ctx.lineTo(b01.x, b01.y); ctx.closePath();
        ctx.moveTo(c00.x, c00.y); ctx.lineTo(b00.x, b00.y);
        ctx.moveTo(c10.x, c10.y); ctx.lineTo(b10.x, b10.y);
        ctx.moveTo(c11.x, c11.y); ctx.lineTo(b11.x, b11.y);
        ctx.moveTo(c01.x, c01.y); ctx.lineTo(b01.x, b01.y);
      }
      ctx.stroke();
      ctx.setLineDash(_dashEmpty);
    }

    // 3. Affine-projected Z=0 plane for Bitmap Overlays & JSON Source Overlay
    const pO = project3D(0, 0, 0);
    const pX = project3D(1, 0, 0);
    const pY = project3D(0, 1, 0);
    const ax = pX.x - pO.x, ay = pX.y - pO.y;
    const bx = pY.x - pO.x, by = pY.y - pO.y;

    if (cam.layers.swath) {
      ctx.save();
      ctx.setTransform(dpr * ax, dpr * ay, dpr * bx, dpr * by, dpr * pO.x, dpr * pO.y);
      drawBitWidthSwath(ctx, res, snap, isScrubbing, dark, palette);
      ctx.restore();
    }

    if (cam.layers.engrave && Array.isArray(res.bitmapOverlays) && res.bitmapOverlays.length) {
      ctx.save();
      ctx.setTransform(dpr * ax, dpr * ay, dpr * bx, dpr * by, dpr * pO.x, dpr * pO.y);
      ctx.imageSmoothingEnabled = false;
      for (const ov of res.bitmapOverlays) {
        if (ov && ov.canvas) ctx.drawImage(ov.canvas, ov.x, ov.y, ov.w, ov.h);
      }
      ctx.restore();
    }

    if (cam.layers.json && Array.isArray(res.sourceOverlay) && res.sourceOverlay.length) {
      ctx.save();
      ctx.lineWidth = 1;
      for (let i = 0; i < res.sourceOverlay.length; i++) {
        const it = res.sourceOverlay[i];
        const pts = it.pts;
        if (!pts || pts.length < 2) continue;
        ctx.strokeStyle = it.color === '#00ff00'
          ? (dark ? 'rgba(34,197,94,0.4)' : 'rgba(22,163,74,0.45)')
          : (it.color === '#000000' ? (dark ? 'rgba(226,232,240,0.32)' : 'rgba(15,23,42,0.28)') : it.color);
        ctx.globalAlpha = it.color === '#000000' || it.color === '#00ff00' ? 1 : (dark ? 0.5 : 0.45);
        ctx.beginPath();
        project3D(pts[0][0], pts[0][1], 0, pA);
        ctx.moveTo(pA.x, pA.y);
        for (let k = 1; k < pts.length; k++) {
          project3D(pts[k][0], pts[k][1], 0, pB);
          ctx.lineTo(pB.x, pB.y);
        }
        if (it.closed) ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. 3D G-Code Moves (projected with Z elevation)
    const moves = res.moves || [];
    const activeMoveIdx = snap ? snap.moveIdx : moves.length;
    const byStyle = new Map();
    for (let s = 0; s < _moveDrawOrder.length; s++) byStyle.set(_moveDrawOrder[s], []);
    const limit = isScrubbing ? Math.min(moves.length, activeMoveIdx) : moves.length;
    for (let i = 0; i < limit; i++) {
      const mv = moves[i];
      const sk = mv.isRapid ? 'rapid' : (mv.type || 'cut');
      if (!isMoveStyleVisible(sk)) continue;
      let arr = byStyle.get(sk);
      if (!arr) { arr = []; byStyle.set(sk, arr); }
      arr.push(mv);
    }

    for (let s = 0; s < _moveDrawOrder.length; s++) {
      const sk = _moveDrawOrder[s];
      const arr = byStyle.get(sk);
      if (!arr || !arr.length) continue;
      ctx.strokeStyle = palette[sk] || palette.cut;
      if (sk === 'rapid') {
        ctx.lineWidth = 1;
        ctx.setLineDash(_dash44);
      } else {
        ctx.lineWidth = sk === 'engrave' ? 1.15 : (sk === 'vcarve' ? 1.85 : 1.75);
        ctx.setLineDash(_dashEmpty);
      }
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const mv = arr[i];
        project3D(mv.x1, mv.y1, mv.z1, pA);
        project3D(mv.x2, mv.y2, mv.z2, pB);
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
      }
      ctx.stroke();
    }
    ctx.setLineDash(_dashEmpty);

    // Partial active move during scrubbing
    if (isScrubbing && snap && activeMoveIdx < moves.length) {
      const am = moves[activeMoveIdx];
      if (layerVisibleForMove(am)) {
        ctx.strokeStyle = am.isRapid ? palette.rapid : (palette[am.type] || palette.cut);
        ctx.lineWidth = am.isRapid ? 1.2 : 2.2;
        if (am.isRapid) ctx.setLineDash(_dash44);
        project3D(am.x1, am.y1, am.z1, pA);
        project3D(snap.x, snap.y, snap.z, pB);
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();
        ctx.setLineDash(_dashEmpty);
      }
    }

    // 5. 3D Toolhead Reticle + vertical drop line to Z=0
    if (snap) {
      const ptTool = project3D(snap.x, snap.y, snap.z);
      const ptBase = project3D(snap.x, snap.y, 0);
      const activeCut = !snap.isRapid && (cam.params.machine.mode === 'laser' ? snap.power > 0 : snap.z < -0.01);
      const col = activeCut ? '#ef4444' : '#4f8cff';
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.55)' : 'rgba(71,85,105,0.55)';
      ctx.setLineDash(_dash2);
      _dash2[0] = 3; _dash2[1] = 3;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ptBase.x, ptBase.y);
      ctx.lineTo(ptTool.x, ptTool.y);
      ctx.stroke();
      ctx.setLineDash(_dashEmpty);

      ctx.beginPath();
      ctx.arc(ptBase.x, ptBase.y, 3, 0, Math.PI * 2);
      ctx.fillStyle = dark ? 'rgba(148,163,184,0.45)' : 'rgba(71,85,105,0.45)';
      ctx.fill();

      const toolRpx = Math.max(5, (cam.params.machine.toolDiameter * 0.5) * cam.zoom);
      ctx.beginPath();
      ctx.arc(ptTool.x, ptTool.y, toolRpx, 0, Math.PI * 2);
      ctx.fillStyle = activeCut ? 'rgba(239,68,68,0.22)' : 'rgba(79,140,255,0.18)';
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(ptTool.x, ptTool.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
    }
  }

  function renderCanvas(interactive) {
    const m = getCanvasMetrics();
    if (!m) return;
    const { ctx, w, h, dpr } = m;
    const dark = isDarkTheme();

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = dark ? '#11161d' : '#ffffff';
    ctx.fillRect(0, 0, w, h);

    if (cam.viewMode === '3d') {
      renderCanvas3D(ctx, w, h, dpr, dark);
      ctx.restore();
      updateHudCoords(cam.mouseWorld ? cam.mouseWorld[0] : 0, cam.mouseWorld ? cam.mouseWorld[1] : 0);
      return;
    }

    // 1. Adaptive metric grid
    if (cam.layers.grid) {
      const step = getGridStepMm();
      const wx0 = -cam.panX / cam.zoom;
      const wy0 = -cam.panY / cam.zoom;
      const wx1 = (w - cam.panX) / cam.zoom;
      const wy1 = (h - cam.panY) / cam.zoom;
      const xStart = Math.floor(wx0 / step) * step;
      const yStart = Math.floor(wy0 / step) * step;

      ctx.lineWidth = 1;
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.045)' : 'rgba(15,23,42,0.06)';
      ctx.beginPath();
      for (let x = xStart; x <= wx1; x += step) {
        const sx = Math.round(cam.panX + x * cam.zoom) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, h);
      }
      for (let y = yStart; y <= wy1; y += step) {
        const sy = Math.round(cam.panY + y * cam.zoom) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(w, sy);
      }
      ctx.stroke();

      // Origin axes (0,0) — X+ right (red), Y+ down (green)
      const ox = cam.panX;
      const oy = cam.panY;
      ctx.strokeStyle = dark ? 'rgba(239,68,68,0.45)' : 'rgba(220,38,38,0.45)';
      ctx.beginPath();
      ctx.moveTo(0, oy); ctx.lineTo(w, oy);
      ctx.stroke();
      ctx.strokeStyle = dark ? 'rgba(34,197,94,0.45)' : 'rgba(22,163,74,0.45)';
      ctx.beginPath();
      ctx.moveTo(ox, 0); ctx.lineTo(ox, h);
      ctx.stroke();
    }

    const res = cam.result;
    if (!res) {
      ctx.restore();
      return;
    }

    if (!cam._renderCache || cam._renderCache.res !== res) {
      cam._renderCache = buildRenderCache(res);
    }
    const cache = cam._renderCache;
    const snap = getSimSnapshot();
    // At progress=1 the sim is fully played: render the complete path instead of
    // running scrub logic. Scrub logic dims moves after activeMoveIdx, but when the
    // active move is a trailing rapid/return, preceding cut segments get caught in
    // the dim sweep (activeChunkIdx boundary) and vanish. Full render avoids that.
    const isScrubbing = !!(snap && cam.sim.progress < 0.9999);
    const palette = dark ? _palDark : _palLight;
    const layerMask = getLayerMask();
    const heavy = cache.totalSegments > 4000 || cam._lastVectorMs > 14;

    // 2. Job Bounding Box + Dimension Callouts (always crisp)
    const bb = res.stats.bbox;
    if (bb && (bb.width > 0 || bb.height > 0)) {
      const x1 = cam.panX + bb.minX * cam.zoom;
      const y1 = cam.panY + bb.minY * cam.zoom;
      const x2 = cam.panX + bb.maxX * cam.zoom;
      const y2 = cam.panY + bb.maxY * cam.zoom;
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.32)' : 'rgba(100,116,139,0.42)';
      ctx.setLineDash(_dash44);
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.setLineDash(_dashEmpty);
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = dark ? '#9aa4b2' : '#4b5563';
      ctx.textAlign = 'center';
      ctx.fillText(bb.width.toFixed(1) + ' mm', (x1 + x2) * 0.5, y1 - 7);
      ctx.textAlign = 'left';
      ctx.fillText(bb.height.toFixed(1) + ' mm', x2 + 7, (y1 + y2) * 0.5 + 4);
    }

    // 3-5. Vector Overlays, Toolpaths, Arrows & Markers
    const sc = cam._snap;
    if (interactive && !isScrubbing && heavy && sc.valid && sc.dark === dark && sc.layerMask === layerMask) {
      // Fast 60fps interactive pan/zoom preview using cached high-DPI offscreen snapshot
      const scale = cam.zoom / sc.zoom;
      const dx = cam.panX - (sc.panX + sc.padW) * scale;
      const dy = cam.panY - (sc.panY + sc.padH) * scale;
      ctx.drawImage(
        sc.canvas,
        0, 0, sc.canvas.width, sc.canvas.height,
        dx, dy, sc.cssW * scale, sc.cssH * scale
      );
      scheduleCrispRedraw();
    } else if (!isScrubbing && heavy && typeof document !== 'undefined') {
      if (cam._crispTimer) {
        clearTimeout(cam._crispTimer);
        cam._crispTimer = 0;
      }
      const padW = (w * 1.5 * dpr <= 4096 && h * 1.5 * dpr <= 4096) ? Math.round(w * 0.25) : 0;
      const padH = (w * 1.5 * dpr <= 4096 && h * 1.5 * dpr <= 4096) ? Math.round(h * 0.25) : 0;
      const cssW = w + padW * 2;
      const cssH = h + padH * 2;
      const physW = Math.floor(cssW * dpr);
      const physH = Math.floor(cssH * dpr);
      if (!sc.canvas) {
        sc.canvas = document.createElement('canvas');
        sc.ctx = sc.canvas.getContext('2d');
      }
      if (sc.canvas.width !== physW || sc.canvas.height !== physH) {
        sc.canvas.width = physW;
        sc.canvas.height = physH;
      }
      const sctx = sc.ctx;
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.clearRect(0, 0, physW, physH);

      const t0 = performance.now();
      drawVectorLayers(
        sctx, res, cache, cssW, cssH, dpr,
        cam.zoom, cam.panX + padW, cam.panY + padH,
        dark, palette, snap, false
      );
      cam._lastVectorMs = performance.now() - t0;

      sc.valid = true;
      sc.zoom = cam.zoom;
      sc.panX = cam.panX;
      sc.panY = cam.panY;
      sc.w = w;
      sc.h = h;
      sc.dpr = dpr;
      sc.padW = padW;
      sc.padH = padH;
      sc.cssW = cssW;
      sc.cssH = cssH;
      sc.dark = dark;
      sc.layerMask = layerMask;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.drawImage(
        sc.canvas,
        padW * dpr, padH * dpr, w * dpr, h * dpr,
        0, 0, w, h
      );
    } else {
      if (cam._crispTimer) {
        clearTimeout(cam._crispTimer);
        cam._crispTimer = 0;
      }
      const t0 = performance.now();
      drawVectorLayers(
        ctx, res, cache, w, h, dpr,
        cam.zoom, cam.panX, cam.panY,
        dark, palette, snap, isScrubbing
      );
      if (!isScrubbing) cam._lastVectorMs = performance.now() - t0;
    }

    // 6. Animated Toolhead Reticle (always crisp in CSS pixel space)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (snap) {
      const tx = cam.panX + snap.x * cam.zoom;
      const ty = cam.panY + snap.y * cam.zoom;
      const toolRpx = Math.max(5, (cam.params.machine.toolDiameter * 0.5) * cam.zoom);
      const activeCut = !snap.isRapid && (cam.params.machine.mode === 'laser' ? snap.power > 0 : snap.z < -0.01);
      ctx.beginPath();
      ctx.arc(tx, ty, toolRpx, 0, Math.PI * 2);
      ctx.fillStyle = activeCut ? 'rgba(239,68,68,0.22)' : 'rgba(79,140,255,0.18)';
      ctx.fill();
      ctx.strokeStyle = activeCut ? '#ef4444' : '#4f8cff';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(tx - toolRpx - 5, ty); ctx.lineTo(tx + toolRpx + 5, ty);
      ctx.moveTo(tx, ty - toolRpx - 5); ctx.lineTo(tx, ty + toolRpx + 5);
      ctx.lineWidth = 1.25;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(tx, ty, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = activeCut ? '#ef4444' : '#4f8cff';
      ctx.fill();
    }

    ctx.restore();
    updateHudCoords(cam.mouseWorld ? cam.mouseWorld[0] : 0, cam.mouseWorld ? cam.mouseWorld[1] : 0);
  }

  // ---- Simulation Playback -------------------------------------------------
  function updateSimReadout() {
    const L = lib();
    const el = document.getElementById('cam-sim-readout');
    const scrub = document.getElementById('cam-sim-scrub');
    const playBtn = document.getElementById('cam-sim-play');
    if (playBtn) playBtn.textContent = cam.sim.playing ? 'Pause' : 'Play';
    if (scrub && document.activeElement !== scrub) {
      scrub.value = String(Math.round(cam.sim.progress * 1000));
    }
    const snap = getSimSnapshot();
    if (!el) return;
    if (!snap) {
      el.textContent = '0:00 / 0:00 · X 0.0 Y 0.0 Z 0.0';
      return;
    }
    el.textContent =
      L.formatDuration(snap.timeSec) + ' / ' + L.formatDuration(snap.totalSec) +
      '  ·  X ' + snap.x.toFixed(1) + '  Y ' + snap.y.toFixed(1) + '  Z ' + snap.z.toFixed(1) +
      '  ·  F' + snap.feed + '  S' + snap.power + '  ·  L#' + (snap.lineIndex + 1);
    if (cam.sim.playing || cam.sim.progress < 0.9999) {
      highlightActiveGcodeLine(snap.lineIndex);
    }
  }

  function stopSim() {
    cam.sim.playing = false;
    if (cam.sim.rafId) {
      cancelAnimationFrame(cam.sim.rafId);
      cam.sim.rafId = 0;
    }
    const playBtn = document.getElementById('cam-sim-play');
    if (playBtn) playBtn.textContent = 'Play';
  }

  function simTick(ts) {
    if (!cam.sim.playing || !cam.result) return;
    const total = cam.result.stats.totalTimeSec || 0;
    if (total <= 0) {
      stopSim();
      return;
    }
    if (!cam.sim.lastTs) cam.sim.lastTs = ts;
    const dt = Math.min(0.1, (ts - cam.sim.lastTs) / 1000);
    cam.sim.lastTs = ts;
    cam.sim.timeSec += dt * cam.sim.speed;
    if (cam.sim.timeSec >= total) {
      cam.sim.timeSec = total;
      cam.sim.progress = 1;
      stopSim();
      // Render one final frame now that playing=false and progress=1: the last
      // scrub frame left future moves dimmed, which read as "missing" gcode lines.
      renderCanvas(false);
    } else {
      cam.sim.progress = cam.sim.timeSec / total;
    }
    updateSimReadout();
    renderCanvas(false);
    if (cam.sim.playing) {
      cam.sim.rafId = requestAnimationFrame(simTick);
    }
  }

  function toggleSim() {
    if (!cam.result || !cam.result.moves.length) return;
    if (cam.sim.playing) {
      stopSim();
      return;
    }
    if (cam.sim.progress >= 0.999) {
      cam.sim.progress = 0;
      cam.sim.timeSec = 0;
    }
    cam.sim.playing = true;
    cam.sim.lastTs = 0;
    updateSimReadout();
    cam.sim.rafId = requestAnimationFrame(simTick);
  }

  function seekSimToLine(lineIdx) {
    if (!cam.result || !cam.result.moves.length) return;
    const moves = cam.result.moves;
    let found = null;
    for (let i = 0; i < moves.length; i++) {
      if (moves[i].lineIndex >= lineIdx) { found = moves[i]; break; }
    }
    if (!found) found = moves[moves.length - 1];
    const total = cam.result.stats.totalTimeSec || 1;
    stopSim();
    cam.sim.timeSec = found.cumTimeSec;
    cam.sim.progress = Math.max(0, Math.min(1, found.cumTimeSec / total));
    highlightActiveGcodeLine(found.lineIndex);
    updateSimReadout();
    renderCanvas(false);
  }

  // ---- HTTP Upload to KaryaCNC Firmware Machine ----------------------------
  function hideUploadFallback() {
    const box = document.getElementById('cam-upload-fallback');
    if (box) box.classList.add('hidden');
  }

  function showUploadFallback(ip, reason) {
    const box = document.getElementById('cam-upload-fallback');
    const msgEl = document.getElementById('cam-fallback-msg');
    if (!box || !msgEl) return;
    const isHttps = typeof location !== 'undefined' && location.protocol === 'https:';
    const lang = (window.MiniKaryaI18n && window.MiniKaryaI18n.getLang) ? window.MiniKaryaI18n.getLang() : 'en';
    let hint;
    if (lang === 'id') {
      hint = isHttps
        ? 'Browser HTTPS memblokir upload ke http://' + ip + '. Jalankan launcher lokal / isi LAN Proxy URL, atau unduh file untuk transfer manual:'
        : 'Mesin/proxy tidak terjangkau (' + reason + '). Unduh .gx/.gcode untuk transfer manual ke ' + (ip || 'mesin') + ':';
    } else {
      hint = isHttps
        ? 'HTTPS browser blocked upload to http://' + ip + '. Run the local launcher / set LAN Proxy URL, or download manually:'
        : 'Machine/proxy unreachable (' + reason + '). Download .gx/.gcode for manual transfer to ' + (ip || 'machine') + ':';
    }
    msgEl.textContent = hint;
    const copyUrlBtn = document.getElementById('cam-fb-copy-url');
    if (copyUrlBtn) copyUrlBtn.classList.toggle('hidden', !ip);
    box.classList.remove('hidden');
  }

  function setUploadStatus(text, kind) {
    const el = document.getElementById('cam-upload-status');
    if (!el) return;
    el.textContent = text || '';
    el.dataset.kind = kind || '';
    if (kind === 'ok' || kind === 'busy' || !kind) hideUploadFallback();
  }

  // Complete a SHORT machine IP against the local LAN prefix (taken from the
  // browser's own hostname, e.g. 192.168.1.x). Only 1- and 2-octet shorthand is
  // expanded, which is the unambiguous case:
  //   "50"   -> 192.168.1.50   (last octet only)
  //   "1.50" -> 192.168.1.50   (last two octets)
  // A 3-octet entry ("192.168.1") is left alone — whether it is missing its
  // last octet or already typing a different prefix is ambiguous, so we do not
  // guess. Full addresses and non-numeric input pass through untouched.
  // The prefix comes from the browser's own hostname when it is a LAN address
  // (192.168 / 10 / 172.16-31). A loopback host (127.0.0.1 / localhost) is NOT
  // a LAN the machine can be on, so it is ignored and we fall back to the
  // common 192.168.1 prefix rather than completing against 127.0.0.x.
  const DEFAULT_LAN_PREFIX = '192.168.1';
  function lanPrefix() {
    const host = (location.hostname || '').trim().toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || /^127\./.test(host)) {
      return DEFAULT_LAN_PREFIX;
    }
    const parts = host.split('.');
    if (parts.length !== 4 || parts.some(p => p === '' || isNaN(+p))) {
      return DEFAULT_LAN_PREFIX;
    }
    const [a, b] = parts.map(Number);
    const isPrivate = (a === 192 && b === 168) || a === 10 ||
      (a === 172 && b >= 16 && b <= 31);
    if (!isPrivate) return DEFAULT_LAN_PREFIX;
    return a + '.' + b + '.' + parts[2];
  }
  function completeMachineIp(raw) {
    const s = String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (!s || !/^[0-9.]+$/.test(s)) return s;
    if (s.indexOf('..') >= 0) return s; // malformed (double dot), leave alone
    const typed = s.split('.').filter(Boolean).length;
    if (typed === 0 || typed > 2) return s;
    // Total must be 4 octets: take the first (4 - typed) octets of the 3-octet
    // LAN prefix, then append what the user typed.
    //   typed 1 ("50")   -> 192.168.1     + .50   = 192.168.1.50
    //   typed 2 ("1.50") -> 192.168       + .1.50 = 192.168.1.50
    const prefix = lanPrefix().split('.').slice(0, 4 - typed).join('.');
    return prefix + '.' + s;
  }

  function normalizeMachineIp(raw) {
    return completeMachineIp(raw);
  }

  function isLocalOrLanHost(h) {
    return h === 'localhost' || h === '127.0.0.1' || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(h);
  }

  function normalizeProxyUrl(raw) {
    let s = String(raw || '').trim().replace(/\/+$/, '');
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    if (/^https?:\/\/[^/:]+$/i.test(s)) s += ':8090';
    return s;
  }

  function getKaryaProxyBases() {
    if (typeof location === 'undefined') return [];
    const bases = [];
    const curOrigin = location.origin || '';
    const addBase = (u) => {
      if (bases.indexOf(u) < 0) bases.push(u);
    };
    const custom = normalizeProxyUrl(cam.params && cam.params.upload && cam.params.upload.proxyUrl);
    if (custom) {
      addBase(custom === curOrigin ? '' : custom);
    }
    const proto = location.protocol;
    const host = location.hostname || '';
    if ((proto === 'http:' || proto === 'https:') && isLocalOrLanHost(host)) {
      addBase('');
    }
    if (proto === 'http:' || proto === 'https:') {
      if ('http://127.0.0.1:8090' !== curOrigin) addBase('http://127.0.0.1:8090');
      if ('http://localhost:8090' !== curOrigin) addBase('http://localhost:8090');
    }
    return bases;
  }

  async function uploadToKaryaMachine() {
    if (!cam.result || !cam.result.combinedGcode) {
      toast('Generate G-code first');
      return;
    }
    const ip = normalizeMachineIp(cam.params.upload.machineIp);
    if (!ip) {
      setUploadStatus('Enter machine IP (e.g. 192.168.1.50)', 'error');
      const ipEl = document.getElementById('cam-up-ip');
      if (ipEl) ipEl.focus();
      return;
    }
    const jobBase = (cam.params.upload.jobName || 'minikarya_job').replace(/\.gcode$/i, '').replace(/\.gx$/i, '');
    const filename = jobBase + '.gcode';
    const useGx = !!cam.params.upload.compressGx;
    const payloadBlob = useGx
      ? new Blob([cam.result.gxBytes], { type: 'application/octet-stream' })
      : new Blob([cam.result.combinedGcode], { type: 'text/plain;charset=utf-8' });

    const btn = document.getElementById('cam-btn-upload');
    if (btn) btn.disabled = true;
    setUploadStatus('Uploading ' + filename + ' (' + (payloadBlob.size / 1024).toFixed(1) + ' KB) to ' + ip + '…', 'busy');

    try {
      // 1. Prefer MiniKarya local Node server proxy (same-origin or local :8090) to bypass ESP CORS
      const proxyBases = getKaryaProxyBases();
      for (let i = 0; i < proxyBases.length; i++) {
        const base = proxyBases[i];
        try {
          const proxyUrl = base + '/api/karyacnc/upload?ip=' + encodeURIComponent(ip) + '&filename=' + encodeURIComponent(filename);
          const resp = await fetch(proxyUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: payloadBlob
          });
          if (resp.status === 404 || resp.status === 405) continue;
          const j = await resp.json().catch(() => ({}));
          if (resp.ok) {
            pushJobHistory();
            setUploadStatus('Uploaded ' + filename + ' → ' + ip, 'ok');
            toast('Uploaded ' + filename + ' to ' + ip);
            return;
          }
          throw new Error(j.error || ('Proxy HTTP ' + resp.status));
        } catch (proxyErr) {
          // Only fall through to next proxy candidate / direct upload on connection/404 errors;
          // if the proxy explicitly reported reaching/failing the target IP, surface that error.
          const msg = String((proxyErr && proxyErr.message) || '');
          if (msg && !/failed to fetch|networkerror|404|405/i.test(msg)) {
            throw proxyErr;
          }
        }
      }

      // 2. Direct browser HTTP multipart POST to KaryaCNC firmware (POST http://<ip>/upload, field "file1")
      if (location.protocol === 'https:') {
        throw new Error('HTTPS browser blocks http://' + ip + ' upload — run "node server/serve.js" and open http://127.0.0.1:8090 or download .gx');
      }
      const fd = new FormData();
      fd.append('file1', payloadBlob, filename);
      try {
        const res = await fetch('http://' + ip + '/upload', { method: 'POST', body: fd });
        if (!res.ok) throw new Error('Machine returned HTTP ' + res.status);
        setUploadStatus('Uploaded ' + filename + ' → ' + ip, 'ok');
        toast('Uploaded ' + filename + ' to ' + ip);
      } catch (corsErr) {
        // ESP8266WebServer often lacks Access-Control-Allow-Origin; retry with no-cors multipart POST
        await fetch('http://' + ip + '/upload', { method: 'POST', mode: 'no-cors', body: fd });
        setUploadStatus('Sent ' + filename + ' → ' + ip + ' (no-cors)', 'ok');
        toast('Sent ' + filename + ' to ' + ip);
      }
    } catch (err) {
      const msg = (err && err.message) ? err.message : 'Upload failed';
      setUploadStatus(msg, 'error');
      showUploadFallback(ip, msg);
      toast('Upload error: ' + msg);
    } finally {
      if (btn) btn.disabled = !cam.result;
    }
  }

  // (startJobOnMachine removed — the Start Job button was taken out to avoid an
  // accidental press sending a run command to the machine.)

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 300);
  }

  // ---- Event Wiring --------------------------------------------------------
  function wireEvents(rootEl) {
    const L = lib();

    // Machine Mode toggle
    rootEl.querySelectorAll('[data-cam-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-cam-mode');
        if (cam.params.machine.mode === mode) return;
        cam.params.machine.mode = mode;
        if (mode === 'laser') {
          cam.params.machine.safeZ = 0;
          if (cam.params.cut.repeat > 2) cam.params.cut.repeat = 1;
          if (cam.params.machine.toolDiameter >= 1) cam.params.machine.toolDiameter = 0.15;
          if (cam.params.tabs.length >= 2) cam.params.tabs.length = 0.6;
        } else {
          if (cam.params.machine.safeZ === 0) cam.params.machine.safeZ = 5;
          if (cam.params.machine.toolDiameter < 0.5) cam.params.machine.toolDiameter = 3.175;
          if (cam.params.cut.zDown <= 0) cam.params.cut.zDown = 3.2;
          if (cam.params.tabs.length < 1) cam.params.tabs.length = 2.5;
        }
        cam.params = L.normalizeParams(cam.params);
        saveStoredParams();
        syncFormFromParams();
        scheduleRegen();
      });
    });

    // All parameter inputs (dot-decimal parsing matching MiniKarya — never locale comma)
    function parseDotNumber(raw) {
      const cleaned = String(raw == null ? '' : raw).trim().replace(/,/g, '.');
      if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') return NaN;
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : NaN;
    }

    rootEl.querySelectorAll('[data-param]').forEach(el => {
      const path = el.getAttribute('data-param');
      const isNum = el.getAttribute('data-num') === '1' || el.type === 'number';
      const evt = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
      el.addEventListener(evt, () => {
        let val;
        if (el.type === 'checkbox') {
          val = el.checked;
        } else if (isNum) {
          // Immediately convert any typed comma to a dot so display stays "." like MiniKarya
          if (el.value.indexOf(',') >= 0) {
            const pos = el.selectionStart;
            el.value = el.value.replace(/,/g, '.');
            try { if (pos != null) el.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
          }
          const n = parseDotNumber(el.value);
          if (!Number.isFinite(n)) return;
          val = el.getAttribute('data-int') === '1' ? Math.round(n) : n;
        } else {
          val = el.value;
        }
        setByPath(cam.params, path, val);
        cam.params = L.normalizeParams(cam.params);
        if (path === 'engrave.lineSpacingMm') updateEngraveStepLabel();
        saveStoredParams();
        const pText = document.getElementById('cam-paramsjson-text');
        if (pText && document.activeElement !== pText) {
          pText.value = JSON.stringify(cam.params, null, 2);
        }
        if (path.startsWith('pricing.')) {
          const quote = updatePricingDisplay();
          if (cam.result) updateStatsInline(cam._lastGenMs, quote);
        } else if (!path.startsWith('upload.')) {
          scheduleRegen();
        }
      });

      if (isNum) {
        // Normalize displayed value with "." on blur (and clamp to normalized param)
        el.addEventListener('blur', () => {
          const curVal = getByPath(cam.params, path);
          if (curVal != null) el.value = String(curVal);
        });
        // Keyboard ArrowUp / ArrowDown stepping while keeping "." decimal format
        el.addEventListener('keydown', (ev) => {
          if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
          ev.preventDefault();
          const step = parseFloat(el.getAttribute('data-step')) || 1;
          const cur = parseDotNumber(el.value);
          const base = Number.isFinite(cur) ? cur : (Number(getByPath(cam.params, path)) || 0);
          const dir = ev.key === 'ArrowUp' ? 1 : -1;
          const mult = ev.shiftKey ? 10 : 1;
          let next = Math.round((base + dir * step * mult) * 1e6) / 1e6;
          const minAttr = el.getAttribute('data-min');
          const maxAttr = el.getAttribute('data-max');
          if (minAttr != null && minAttr !== '') next = Math.max(parseFloat(minAttr), next);
          if (maxAttr != null && maxAttr !== '') next = Math.min(parseFloat(maxAttr), next);
          if (el.getAttribute('data-int') === '1') next = Math.round(next);
          el.value = String(next);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
    });

    // Presets & Custom Profiles
    const presetSel = document.getElementById('cam-preset-select');
    const loadProfBtn = document.getElementById('cam-preset-load');
    const delBtn = document.getElementById('cam-preset-del');
    const applyPresetOrProfile = (v) => {
      if (delBtn) delBtn.hidden = !v.startsWith('profile:');
      try { localStorage.setItem(ACTIVE_PRESET_KEY, v || ''); } catch (e) { /* ignore */ }
      if (v.startsWith('preset:')) {
        const id = v.slice(7);
        const pr = L.MATERIAL_PRESETS.find(p => p.id === id);
        if (pr) {
          const keepUpload = Object.assign({}, cam.params.upload);
          cam.params = L.normalizeParams(Object.assign({}, cam.params, {
            machine: Object.assign({}, cam.params.machine, pr.patch.machine || {}),
            cut: Object.assign({}, cam.params.cut, pr.patch.cut || {}),
            tabs: Object.assign({}, cam.params.tabs, pr.patch.tabs || {}),
            pocket: Object.assign({}, cam.params.pocket, pr.patch.pocket || {}),
            drill: Object.assign({}, cam.params.drill, pr.patch.drill || {}),
            engrave: Object.assign({}, cam.params.engrave, pr.patch.engrave || {}),
            mark: Object.assign({}, cam.params.mark, pr.patch.mark || {}),
            pricing: Object.assign({}, cam.params.pricing, pr.patch.pricing || {}),
            upload: keepUpload
          }));
          saveStoredParams();
          syncFormFromParams();
          runGenerate(false);
          toast('Applied preset: ' + pr.name);
        }
      } else if (v.startsWith('profile:')) {
        const name = v.slice(8);
        if (cam.profiles[name]) {
          const keepUpload = Object.assign({}, cam.params.upload);
          cam.params = L.normalizeParams(cam.profiles[name]);
          cam.params.upload = Object.assign({}, cam.params.upload, keepUpload);
          saveStoredParams();
          syncFormFromParams();
          runGenerate(false);
          toast('Loaded profile: ' + name);
        }
      }
    };
    if (presetSel) {
      presetSel.addEventListener('change', () => applyPresetOrProfile(presetSel.value));
    }
    if (loadProfBtn) {
      loadProfBtn.addEventListener('click', () => {
        if (!presetSel || !presetSel.value) {
          toast('Select a preset or profile first');
          return;
        }
        applyPresetOrProfile(presetSel.value);
      });
    }

    const saveProfBtn = document.getElementById('cam-preset-save');
    if (saveProfBtn) {
      saveProfBtn.addEventListener('click', async () => {
        const name = _H && typeof _H.uiPrompt === 'function'
          ? await _H.uiPrompt('Save CAM parameter profile', 'Profile name (e.g. Plywood 4mm Router)', '')
          : '';
        const clean = String(name || '').trim();
        if (!clean) return;
        cam.profiles[clean] = JSON.parse(JSON.stringify(cam.params));
        saveStoredProfiles();
        try { localStorage.setItem(ACTIVE_PRESET_KEY, 'profile:' + clean); } catch (e) { /* ignore */ }
        refreshPresetDropdown('profile:' + clean);
        toast('Saved profile: ' + clean);
      });
    }

    if (delBtn) {
      delBtn.addEventListener('click', () => {
        const v = presetSel ? presetSel.value : '';
        if (!v.startsWith('profile:')) return;
        const name = v.slice(8);
        delete cam.profiles[name];
        saveStoredProfiles();
        try { localStorage.setItem(ACTIVE_PRESET_KEY, ''); } catch (e) { /* ignore */ }
        refreshPresetDropdown('');
        toast('Deleted profile: ' + name);
      });
    }

    const histSel = document.getElementById('cam-history-select');
    const histJobBtn = document.getElementById('cam-history-load');
    const histSetBtn = document.getElementById('cam-history-params');
    if (histJobBtn) {
      histJobBtn.addEventListener('click', () => {
        const idx = histSel ? parseInt(histSel.value, 10) : -1;
        const list = loadJobHistory();
        const it = list[idx];
        if (!it || !it.jobJson) { toast('No job in history'); return; }
        cam.params = L.normalizeParams(it.params);
        saveStoredParams();
        syncFormFromParams();
        cam.jobJson = JSON.parse(JSON.stringify(it.jobJson));
        runGenerate(true);
        toast('Loaded job: ' + (it.name || 'History'));
      });
    }
    if (histSetBtn) {
      histSetBtn.addEventListener('click', () => {
        const idx = histSel ? parseInt(histSel.value, 10) : -1;
        const list = loadJobHistory();
        const it = list[idx];
        if (!it || !it.params) { toast('No settings in history'); return; }
        cam.params = L.normalizeParams(it.params);
        saveStoredParams();
        syncFormFromParams();
        runGenerate(false);
        toast('Applied settings from: ' + (it.name || 'History'));
      });
    }

    const autoChk = document.getElementById('cam-auto-update');
    if (autoChk) {
      autoChk.addEventListener('change', () => { cam.autoUpdate = autoChk.checked; });
    }

    const resetBtn = document.getElementById('cam-btn-reset-params');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        const keepUpload = Object.assign({}, cam.params.upload);
        cam.params = L.normalizeParams({ upload: keepUpload });
        saveStoredParams();
        syncFormFromParams();
        runGenerate(false);
        toast('CAM parameters reset to defaults');
      });
    }

    const procBtn = document.getElementById('cam-btn-process');
    if (procBtn) procBtn.addEventListener('click', () => {
      if (!cam.jobJson) pullFromSketch();
      else runGenerate(false);
    });

    const bmModal = document.getElementById('cam-bitmap-modal');
    const bmBtn = document.getElementById('cam-btn-bitmap');
    const bmClose = document.getElementById('cam-bm-close');
    const bmApply = document.getElementById('cam-bm-apply');
    const bmIds = ['cam-bm-res', 'cam-bm-inv', 'cam-bm-dither', 'cam-bm-gamma', 'cam-bm-bright', 'cam-bm-sharp', 'cam-bm-radius'];
    const syncBmForm = () => {
      const bm = (cam.params && cam.params.bitmap) || {};
      const s = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
      s('cam-bm-res', bm.maxResMm != null ? bm.maxResMm : 0.1);
      const invEl = document.getElementById('cam-bm-inv');
      if (invEl) invEl.checked = !!bm.invert;
      s('cam-bm-dither', bm.dither || 'floyd');
      s('cam-bm-gamma', bm.gamma != null ? bm.gamma : 1);
      s('cam-bm-bright', bm.brightness != null ? bm.brightness : 0);
      s('cam-bm-sharp', bm.sharpness != null ? bm.sharpness : 0);
      s('cam-bm-radius', bm.sharpRadius != null ? bm.sharpRadius : 1);
    };
    const readBmForm = () => {
      const g = (id, d) => { const el = document.getElementById(id); const v = el ? Number(el.value) : NaN; return isFinite(v) ? v : d; };
      const invEl = document.getElementById('cam-bm-inv');
      const ditEl = document.getElementById('cam-bm-dither');
      cam.params.bitmap = {
        ...(cam.params.bitmap || {}),
        maxResMm: Math.max(0.02, Math.min(5, g('cam-bm-res', 0.1))),
        invert: !!(invEl && invEl.checked),
        dither: ditEl ? ditEl.value : 'floyd',
        gamma: Math.max(0.1, Math.min(5, g('cam-bm-gamma', 1))),
        brightness: Math.max(-255, Math.min(255, g('cam-bm-bright', 0))),
        sharpness: Math.max(0, Math.min(5, g('cam-bm-sharp', 0))),
        sharpRadius: Math.max(1, Math.min(10, Math.round(g('cam-bm-radius', 1))))
      };
      saveStoredParams();
    };
    const renderBmModalPreview = () => {
      const L = lib();
      const outCanv = document.getElementById('cam-bm-out');
      const sampleEl = document.getElementById('cam-bm-sample');
      const infoEl = document.getElementById('cam-bm-info');
      if (!outCanv || !L || !L.processBitmapPreview) return;
      const imgs = (cam.jobJson && Array.isArray(cam.jobJson.images)) ? cam.jobJson.images : [];
      const firstIm = imgs[0] || null;
      if (firstIm && firstIm._img) {
        if (sampleEl) sampleEl.src = firstIm.src || '';
        const bounds = ((cam.result && cam.result.sourceOverlay) || [])
          .filter(it => it && it.op === 'engravebound' && Array.isArray(it.pts) && it.pts.length >= 3)
          .map(it => it.pts);
        const ov0 = (cam.result && cam.result.bitmapOverlays && cam.result.bitmapOverlays[0]) || null;
        const meta = ov0 ? { x: ov0.x, y: ov0.y, w: ov0.w, h: ov0.h } : firstIm;
        const res = L.processBitmapPreview(firstIm._img, cam.params, bounds, meta);
        if (res && res.canvas) {
          outCanv.width = res.canvas.width;
          outCanv.height = res.canvas.height;
          const ctx = outCanv.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, outCanv.width, outCanv.height);
          ctx.drawImage(res.canvas, 0, 0);
          if (infoEl) infoEl.textContent = res.width + '×' + res.height + ' px';
        }
      } else {
        const ctx = outCanv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outCanv.width, outCanv.height);
        ctx.fillStyle = '#64748b';
        ctx.font = '12px sans-serif';
        ctx.fillText('No bitmap image in current job', 20, 120);
        if (infoEl) infoEl.textContent = '0 images';
      }
    };
    if (bmBtn && bmModal) {
      bmBtn.addEventListener('click', () => {
        syncBmForm();
        bmModal.classList.remove('hidden');
        if (cam.jobJson) ensureDecodedJobImages(cam.jobJson, renderBmModalPreview);
        renderBmModalPreview();
      });
    }
    if (bmClose && bmModal) bmClose.addEventListener('click', () => bmModal.classList.add('hidden'));
    if (bmApply && bmModal) bmApply.addEventListener('click', () => {
      readBmForm();
      bmModal.classList.add('hidden');
      if (cam.jobJson) runGenerate(false);
    });
    for (const bid of bmIds) {
      const el = document.getElementById(bid);
      if (el) el.addEventListener('change', () => { readBmForm(); renderBmModalPreview(); });
    }

    const isCompactViewport = () => window.innerWidth <= 760;

    const syncDrawerBackdrop = () => {
      const sb = document.getElementById('cam-sidebar');
      const bd = document.getElementById('cam-drawer-backdrop');
      if (!bd || !sb) return;
      const open = !sb.classList.contains('is-collapsed');
      bd.classList.toggle('hidden', !(open && isCompactViewport()));
    };

    const setParamsOpen = (open, opts) => {
      const sb = document.getElementById('cam-sidebar');
      const btn = document.getElementById('cam-btn-toggle-params');
      if (sb) sb.classList.toggle('is-collapsed', !open);
      if (btn) {
        btn.classList.toggle('is-on', !!open);
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      }
      syncDrawerBackdrop();
      cam._rectDirty = true;
      if (!opts || !opts.silent) scheduleRender(false);
    };

    const setInspectorOpen = (open, opts) => {
      cam.inspectorOpen = !!open;
      const panel = document.getElementById('cam-inspector');
      const btn = document.getElementById('cam-btn-inspector');
      if (panel) panel.classList.toggle('hidden', !cam.inspectorOpen);
      if (btn) {
        btn.classList.toggle('is-on', cam.inspectorOpen);
        btn.setAttribute('aria-expanded', cam.inspectorOpen ? 'true' : 'false');
      }
      if (cam.inspectorOpen) {
        if (cam.inspectorTab === 'gcode') {
          if (cam._gcodeDirty) renderGcodeViewer();
          else renderGcodeVirtualSlice(true);
          requestAnimationFrame(() => renderGcodeVirtualSlice(true));
        } else if (cam.inspectorTab === 'jobjson') {
          syncJobJsonEditor();
        }
      }
      cam._rectDirty = true;
      if (!opts || !opts.silent) scheduleRender(false);
    };

    cam._setParamsOpen = setParamsOpen;
    cam._setInspectorOpen = setInspectorOpen;
    cam._syncDrawerBackdrop = syncDrawerBackdrop;

    if (procBtn) {
      procBtn.addEventListener('click', () => {
        if (isCompactViewport()) setParamsOpen(false, { silent: true });
      });
    }

    const pullBtn = document.getElementById('cam-btn-pull');
    if (pullBtn) {
      pullBtn.addEventListener('click', () => {
        pullFromSketch();
        if (isCompactViewport()) setParamsOpen(false, { silent: true });
      });
    }

    const emptyPull = document.getElementById('cam-empty-pull');
    if (emptyPull) emptyPull.addEventListener('click', () => pullFromSketch());

    const toggleParamsBtn = document.getElementById('cam-btn-toggle-params');
    if (toggleParamsBtn) {
      toggleParamsBtn.addEventListener('click', () => {
        const sb = document.getElementById('cam-sidebar');
        const currentlyCollapsed = !!(sb && sb.classList.contains('is-collapsed'));
        setParamsOpen(currentlyCollapsed);
      });
    }

    const closeParamsBtn = document.getElementById('cam-btn-close-params');
    if (closeParamsBtn) {
      closeParamsBtn.addEventListener('click', () => setParamsOpen(false));
    }

    const drawerBackdrop = document.getElementById('cam-drawer-backdrop');
    if (drawerBackdrop) {
      drawerBackdrop.addEventListener('click', () => setParamsOpen(false));
    }

    // Layer toggles
    rootEl.querySelectorAll('[data-cam-layer]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-cam-layer');
        cam.layers[key] = !cam.layers[key];
        btn.classList.toggle('is-on', cam.layers[key]);
        if (key !== 'grid') cam._snap.valid = false;
        renderCanvas(false);
      });
    });

    // Fit & 1:1 & 2D/2.5D & Inspector toggle
    const v2Btn = document.getElementById('cam-btn-view2d');
    const v3Btn = document.getElementById('cam-btn-view3d');
    if (v2Btn) {
      v2Btn.classList.toggle('is-on', cam.viewMode === '2d');
      v2Btn.addEventListener('click', () => setViewMode('2d'));
    }
    if (v3Btn) {
      v3Btn.classList.toggle('is-on', cam.viewMode === '3d');
      v3Btn.addEventListener('click', () => setViewMode('3d'));
    }
    const fitBtn = document.getElementById('cam-btn-fit');
    if (fitBtn) fitBtn.addEventListener('click', fitView);
    const oneBtn = document.getElementById('cam-btn-1to1');
    if (oneBtn) oneBtn.addEventListener('click', () => {
      const m = getCanvasMetrics();
      if (!m) return;
      cam.zoom = 4;
      cam.panX = 60;
      cam.panY = 60;
      renderCanvas(false);
    });

    const inspToggleBtn = document.getElementById('cam-btn-inspector');
    if (inspToggleBtn) {
      inspToggleBtn.addEventListener('click', () => setInspectorOpen(!cam.inspectorOpen));
    }

    // Inspector tabs
    rootEl.querySelectorAll('[data-insp-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        cam.inspectorTab = btn.getAttribute('data-insp-tab');
        rootEl.querySelectorAll('[data-insp-tab]').forEach(b => b.classList.toggle('is-on', b === btn));
        document.getElementById('cam-pane-gcode').classList.toggle('hidden', cam.inspectorTab !== 'gcode');
        document.getElementById('cam-pane-jobjson').classList.toggle('hidden', cam.inspectorTab !== 'jobjson');
        document.getElementById('cam-pane-paramsjson').classList.toggle('hidden', cam.inspectorTab !== 'paramsjson');
        document.getElementById('cam-gcode-subtabs').classList.toggle('hidden', cam.inspectorTab !== 'gcode');
        if (cam.inspectorTab === 'jobjson') syncJobJsonEditor();
        else if (cam.inspectorTab === 'gcode' && cam.inspectorOpen) {
          if (cam._gcodeDirty) renderGcodeViewer();
          else renderGcodeVirtualSlice(true);
          requestAnimationFrame(() => renderGcodeVirtualSlice(true));
        }
      });
    });

    rootEl.querySelectorAll('[data-gcode-sub]').forEach(btn => {
      btn.addEventListener('click', () => {
        cam.gcodeSubTab = btn.getAttribute('data-gcode-sub');
        rootEl.querySelectorAll('[data-gcode-sub]').forEach(b => b.classList.toggle('is-on', b === btn));
        renderGcodeViewer();
      });
    });

    // Click G-code line -> jump simulator to that line + virtual scroll handler
    const gList = document.getElementById('cam-gcode-list');
    if (gList) {
      cam._gcodeListEl = gList;
      gList.addEventListener('scroll', scheduleGcodeVirtualScroll, { passive: true });
      gList.addEventListener('click', (ev) => {
        const row = ev.target.closest('.cam-gl[data-ln]');
        if (!row || cam.gcodeSubTab !== 'combined') return;
        const ln = parseInt(row.getAttribute('data-ln'), 10);
        if (Number.isFinite(ln)) seekSimToLine(ln);
      });
    }

    // Load JSON / Apply JSON / Export JSON
    const fileInput = document.getElementById('cam-file-input');
    let fileMode = 'job';
    const openFile = (mode) => {
      fileMode = mode;
      if (fileInput) { fileInput.value = ''; fileInput.click(); }
    };
    const btnEmptyLoad = document.getElementById('cam-empty-load-json');
    if (btnEmptyLoad) btnEmptyLoad.addEventListener('click', () => openFile('job'));
    const btnJobLoad = document.getElementById('cam-json-load-file');
    if (btnJobLoad) btnJobLoad.addEventListener('click', () => openFile('job'));
    const btnParamsLoad = document.getElementById('cam-params-load-file');
    if (btnParamsLoad) btnParamsLoad.addEventListener('click', () => openFile('params'));

    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const f = fileInput.files && fileInput.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const parsed = JSON.parse(String(reader.result || '{}'));
            if (fileMode === 'params') {
              cam.params = L.normalizeParams(parsed);
              saveStoredParams();
              syncFormFromParams();
              runGenerate(false);
              toast('Loaded parameters from ' + f.name);
            } else {
              if (!Array.isArray(parsed.paths)) throw new Error('JSON must contain a "paths" array');
              cam.jobJson = parsed;
              // Job name is left as the user typed it (not taken from f.name);
              // it is remembered across loads via data-param/localStorage.
              runGenerate(true);
              toast('Loaded job JSON: ' + f.name + ' (' + parsed.paths.length + ' paths)');
            }
          } catch (err) {
            toast('Invalid JSON: ' + err.message);
          }
        };
        reader.readAsText(f);
      });
    }

    const btnJobApply = document.getElementById('cam-json-apply');
    if (btnJobApply) {
      btnJobApply.addEventListener('click', () => {
        try {
          const txt = document.getElementById('cam-jobjson-text').value;
          const parsed = JSON.parse(txt);
          if (!Array.isArray(parsed.paths)) throw new Error('JSON must contain a "paths" array');
          cam.jobJson = parsed;
          runGenerate(true);
          toast('Applied Job JSON (' + parsed.paths.length + ' paths)');
        } catch (err) {
          toast('Invalid Job JSON: ' + err.message);
        }
      });
    }

    const btnJobDl = document.getElementById('cam-json-download');
    if (btnJobDl) {
      btnJobDl.addEventListener('click', () => {
        if (!cam.jobJson) return;
        const name = (cam.params.upload.jobName || 'minikarya_job') + '.json';
        downloadBlob(new Blob([JSON.stringify(cam.jobJson, null, 2)], { type: 'application/json' }), name);
      });
    }

    const btnParamsApply = document.getElementById('cam-params-apply');
    if (btnParamsApply) {
      btnParamsApply.addEventListener('click', () => {
        try {
          const parsed = JSON.parse(document.getElementById('cam-paramsjson-text').value);
          cam.params = L.normalizeParams(parsed);
          saveStoredParams();
          syncFormFromParams();
          runGenerate(false);
          toast('Applied Parameter JSON');
        } catch (err) {
          toast('Invalid Params JSON: ' + err.message);
        }
      });
    }

    const btnParamsDl = document.getElementById('cam-params-download');
    if (btnParamsDl) {
      btnParamsDl.addEventListener('click', () => {
        downloadBlob(new Blob([JSON.stringify(cam.params, null, 2)], { type: 'application/json' }), 'karyacnc-params.json');
      });
    }

    // Simulation controls
    const playBtn = document.getElementById('cam-sim-play');
    if (playBtn) playBtn.addEventListener('click', toggleSim);

    const resetSimBtn = document.getElementById('cam-sim-reset');
    if (resetSimBtn) resetSimBtn.addEventListener('click', () => {
      stopSim();
      cam.sim.progress = 0;
      cam.sim.timeSec = 0;
      updateSimReadout();
      renderCanvas(false);
    });

    const scrubEl = document.getElementById('cam-sim-scrub');
    if (scrubEl) {
      scrubEl.addEventListener('input', () => {
        if (!cam.result) return;
        stopSim();
        cam.sim.progress = Math.max(0, Math.min(1, Number(scrubEl.value) / 1000));
        cam.sim.timeSec = cam.sim.progress * (cam.result.stats.totalTimeSec || 0);
        updateSimReadout();
        scheduleRender(false);
      });
    }

    const speedEl = document.getElementById('cam-sim-speed');
    if (speedEl) {
      speedEl.addEventListener('change', () => {
        cam.sim.speed = Math.max(0.25, Number(speedEl.value) || 5);
      });
    }

    // Output & Upload buttons
    const upBtn = document.getElementById('cam-btn-upload');
    if (upBtn) upBtn.addEventListener('click', uploadToKaryaMachine);

    // Machine IP: on blur, expand a partial entry ("50", "1.50") to the full
    // local-LAN address ("192.168.1.50") so the field shows what will be used.
    const ipInput = document.getElementById('cam-up-ip');
    if (ipInput) {
      ipInput.addEventListener('blur', () => {
        const raw = ipInput.value;
        const full = normalizeMachineIp(raw);
        if (full && full !== raw) {
          ipInput.value = full;
          cam.params.upload.machineIp = full;
          saveStoredParams();
          const pText = document.getElementById('cam-paramsjson-text');
          if (pText && document.activeElement !== pText) {
            pText.value = JSON.stringify(cam.params, null, 2);
          }
        }
      });
    }

    const copyBtn = document.getElementById('cam-btn-copy');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        if (!cam.result || !cam.result.combinedGcode) return;
        try {
          await navigator.clipboard.writeText(cam.result.combinedGcode);
          toast('Copied G-code (' + cam.result.stats.lineCount + ' lines)');
        } catch (err) {
          toast('Clipboard copy blocked by browser');
        }
      });
    }

    const dlGcodeBtn = document.getElementById('cam-btn-dl-gcode');
    if (dlGcodeBtn) {
      dlGcodeBtn.addEventListener('click', () => {
        if (!cam.result) return;
        const base = (cam.params.upload.jobName || 'minikarya_job').replace(/\.gcode$/i, '');
        downloadBlob(new Blob([cam.result.combinedGcode], { type: 'text/plain;charset=utf-8' }), base + '.gcode');
      });
    }

    const dlGxBtn = document.getElementById('cam-btn-dl-gx');
    if (dlGxBtn) {
      dlGxBtn.addEventListener('click', () => {
        if (!cam.result) return;
        const base = (cam.params.upload.jobName || 'minikarya_job').replace(/\.(gx|gcode)$/i, '');
        downloadBlob(new Blob([cam.result.gxBytes], { type: 'application/octet-stream' }), base + '.gx');
      });
    }

    const fbDlGx = document.getElementById('cam-fb-dl-gx');
    if (fbDlGx && dlGxBtn) fbDlGx.addEventListener('click', () => dlGxBtn.click());
    const fbDlGcode = document.getElementById('cam-fb-dl-gcode');
    if (fbDlGcode && dlGcodeBtn) fbDlGcode.addEventListener('click', () => dlGcodeBtn.click());
    const fbCopyUrl = document.getElementById('cam-fb-copy-url');
    if (fbCopyUrl) {
      fbCopyUrl.addEventListener('click', async () => {
        const ip = normalizeMachineIp(cam.params.upload.machineIp);
        if (!ip) return;
        const url = 'http://' + ip + '/';
        try {
          await navigator.clipboard.writeText(url);
          toast('Copied ' + url);
        } catch (err) {
          toast(url);
        }
      });
    }

    // Canvas Pan / Pinch-Zoom / Wheel-Zoom / Coordinates
    const canvas = document.getElementById('cam-canvas');
    if (canvas) {
      cam._dom.canvas = canvas;
      cam._dom.wrap = document.getElementById('cam-canvas-wrap');
      cam._dom.hudCoords = document.getElementById('cam-hud-coords');
      const activePtrs = new Map();
      let pinchState = null;

      const getRect = () => {
        if (cam._rectDirty || !cam._canvasRect) {
          cam._canvasRect = canvas.getBoundingClientRect();
          cam._rectDirty = false;
        }
        return cam._canvasRect;
      };

      const getPinchMetrics = () => {
        const pts = Array.from(activePtrs.values());
        if (pts.length < 2) return null;
        const a = pts[0], b = pts[1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        return {
          dist: Math.hypot(dx, dy) || 1,
          midX: (a.x + b.x) * 0.5,
          midY: (a.y + b.y) * 0.5
        };
      };

      canvas.addEventListener('contextmenu', (ev) => {
        if (cam.viewMode === '3d') ev.preventDefault();
      });

      canvas.addEventListener('pointerdown', (ev) => {
        activePtrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        cam._rectDirty = true;
        if (activePtrs.size === 1) {
          pinchState = null;
          if (cam.viewMode === '3d' && (ev.button === 2 || ev.altKey)) {
            cam.orbiting = true;
            cam.dragging = false;
            cam.dragStartX = ev.clientX;
            cam.dragStartY = ev.clientY;
            cam.dragOriginYaw = cam.isoYaw;
            cam.dragOriginPitch = cam.isoPitch;
          } else {
            cam.orbiting = false;
            cam.dragging = true;
            cam.dragStartX = ev.clientX;
            cam.dragStartY = ev.clientY;
            cam.dragOriginPanX = cam.panX;
            cam.dragOriginPanY = cam.panY;
          }
        } else if (activePtrs.size >= 2) {
          cam.dragging = false;
          cam.orbiting = false;
          const m = getPinchMetrics();
          const rect = getRect();
          if (m) {
            const sx = m.midX - rect.left;
            const sy = m.midY - rect.top;
            pinchState = {
              startDist: m.dist,
              startZoom: cam.zoom,
              worldX: (sx - cam.panX) / cam.zoom,
              worldY: (sy - cam.panY) / cam.zoom
            };
          }
        }
      });

      canvas.addEventListener('pointermove', (ev) => {
        const rect = getRect();
        if (activePtrs.has(ev.pointerId)) {
          activePtrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        }
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const wx = (sx - cam.panX) / cam.zoom;
        const wy = (sy - cam.panY) / cam.zoom;
        if (!cam.mouseWorld) cam.mouseWorld = [wx, wy];
        else { cam.mouseWorld[0] = wx; cam.mouseWorld[1] = wy; }
        updateHudCoords(wx, wy);

        if (activePtrs.size >= 2 && pinchState) {
          const m = getPinchMetrics();
          if (m) {
            const ratio = m.dist / pinchState.startDist;
            cam.zoom = Math.max(0.05, Math.min(120, pinchState.startZoom * ratio));
            const curSx = m.midX - rect.left;
            const curSy = m.midY - rect.top;
            cam.panX = curSx - pinchState.worldX * cam.zoom;
            cam.panY = curSy - pinchState.worldY * cam.zoom;
            saveStoredView(false);
            scheduleRender(true);
          }
        } else if (cam.orbiting && activePtrs.size === 1) {
          cam.isoYaw = cam.dragOriginYaw + (ev.clientX - cam.dragStartX) * 0.45;
          cam.isoPitch = Math.max(8, Math.min(88, cam.dragOriginPitch + (ev.clientY - cam.dragStartY) * 0.35));
          saveStoredView(false);
          scheduleRender(true);
        } else if (cam.dragging && activePtrs.size === 1) {
          cam.panX = cam.dragOriginPanX + (ev.clientX - cam.dragStartX);
          cam.panY = cam.dragOriginPanY + (ev.clientY - cam.dragStartY);
          saveStoredView(false);
          scheduleRender(true);
        }
      });

      const endDrag = (ev) => {
        activePtrs.delete(ev.pointerId);
        try { canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        if (activePtrs.size === 1) {
          const remaining = Array.from(activePtrs.values())[0];
          pinchState = null;
          cam.orbiting = false;
          cam.dragging = true;
          cam.dragStartX = remaining.x;
          cam.dragStartY = remaining.y;
          cam.dragOriginPanX = cam.panX;
          cam.dragOriginPanY = cam.panY;
        } else if (activePtrs.size === 0) {
          const wasInteractive = cam.dragging || cam.orbiting || !!pinchState;
          pinchState = null;
          cam.dragging = false;
          cam.orbiting = false;
          if (wasInteractive && cam._crispTimer) {
            clearTimeout(cam._crispTimer);
            cam._crispTimer = 0;
            scheduleRender(false);
          }
        }
      };
      canvas.addEventListener('pointerup', endDrag);
      canvas.addEventListener('pointercancel', endDrag);

      canvas.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        const rect = getRect();
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const wx = (sx - cam.panX) / cam.zoom;
        const wy = (sy - cam.panY) / cam.zoom;
        const dy = Math.max(-120, Math.min(120, ev.deltaY || 0));
        const factor = (ev.deltaMode === 1 || (!ev.ctrlKey && Math.abs(dy) >= 48))
          ? (dy < 0 ? 1.15 : (1 / 1.15))
          : Math.exp(-dy * (ev.ctrlKey ? 0.009 : 0.003));
        cam.zoom = Math.max(0.05, Math.min(120, cam.zoom * factor));
        cam.panX = sx - wx * cam.zoom;
        cam.panY = sy - wy * cam.zoom;
        saveStoredView(false);
        scheduleRender(true);
      }, { passive: false });

      canvas.addEventListener('dblclick', fitView);
    }

    window.addEventListener('resize', () => {
      cam._rectDirty = true;
      if (cam._syncDrawerBackdrop) cam._syncDrawerBackdrop();
      if (isCamVisible()) scheduleRender(false);
    });
  }

  async function pullFromSketch() {
    if (window.MiniKaryaCNC && typeof window.MiniKaryaCNC.exportJsonFromSketch === 'function') {
      const frame = await window.MiniKaryaCNC.exportJsonFromSketch();
      if (!frame || ((!frame.paths || !frame.paths.length) && (!frame.images || !frame.images.length))) {
        toast('Nothing to process from Sketch (draw or select objects first)');
        return null;
      }
      const fnameEl = document.getElementById('stage-file-name');
      // Job name is intentionally NOT auto-filled from the sketch file name:
      // the user types it by hand and the value is remembered (data-param).
      void fnameEl;
      return receiveJob(frame);
    }
    return null;
  }

  function mount() {
    const rootEl = document.getElementById('cam-workspace');
    if (!rootEl) return;
    if (cam.mounted) {
      cam._rectDirty = true;
      if (cam._syncDrawerBackdrop) cam._syncDrawerBackdrop();
      renderCanvas(false);
      return;
    }
    loadStoredState();
    buildMarkup(rootEl);
    let savedPreset = '';
    try { savedPreset = localStorage.getItem(ACTIVE_PRESET_KEY) || ''; } catch (e) { savedPreset = ''; }
    refreshPresetDropdown(savedPreset);
    refreshHistoryDropdown();
    syncFormFromParams();
    wireEvents(rootEl);
    const compact = window.innerWidth <= 760;
    if (cam._setParamsOpen) cam._setParamsOpen(!compact, { silent: true });
    if (cam._setInspectorOpen) cam._setInspectorOpen(false, { silent: true });
    cam.autoUpdate = false;
    const autoChkEl = document.getElementById('cam-auto-update');
    if (autoChkEl) autoChkEl.checked = false;
    cam.mounted = true;
    if (cam.jobJson) runGenerate(true);
    else updateUiEmpty();
  }

  function receiveJob(jobJson, opts) {
    mount();
    cam.jobJson = jobJson;
    // Job name is deliberately left alone here: the user types it by hand and
    // edits are remembered (data-param). Incoming jobs no longer overwrite it.
    void opts;
    setUploadStatus('', '');
    const r = runGenerate(true);
    pushJobHistory();
    return r;
  }

  function isCamVisible() {
    const ws = document.getElementById('cam-workspace');
    return !!(ws && !ws.classList.contains('hidden') && !ws.hidden);
  }

  function onActivate() {
    mount();
    requestAnimationFrame(() => {
      if (!isCamVisible()) return;
      cam._rectDirty = true;
      if (cam.result && !cam._hasSavedView) fitView();
      else renderCanvas(false);
    });
  }

  function onDeactivate() {
    stopSim();
    if (cam._renderRaf) {
      cancelAnimationFrame(cam._renderRaf);
      cam._renderRaf = 0;
    }
    if (cam._gcodeScrollRaf) {
      cancelAnimationFrame(cam._gcodeScrollRaf);
      cam._gcodeScrollRaf = 0;
    }
    if (cam._crispTimer) {
      clearTimeout(cam._crispTimer);
      cam._crispTimer = 0;
    }
  }

  function onThemeChange() {
    cam._snap.valid = false;
    if (cam.mounted && isCamVisible()) renderCanvas(false);
  }

  return {
    mount,
    onActivate,
    onDeactivate,
    onThemeChange,
    receiveJob,
    pullFromSketch,
    runGenerate,
    fitView,
    getParams: () => cam.params ? JSON.parse(JSON.stringify(cam.params)) : null,
    setParams: (patch) => {
      const L = lib();
      if (!L) return;
      cam.params = L.normalizeParams(Object.assign({}, cam.params || {}, patch || {}));
      saveStoredParams();
      syncFormFromParams();
      runGenerate(false);
    },
    getLastResult: () => cam.result,
	getJobJson: () => cam.jobJson,
    _buildRenderCache: buildRenderCache,
    _ensureSeqChunks: ensureSeqChunks
  };
};

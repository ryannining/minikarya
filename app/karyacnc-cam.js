// MiniSketch lazy feature module: karyacnc-cam
// Provides the built-in KaryaCNC CAM Workspace (Tab 2):
//   • Left parameter panel (Router CNC & Laser, presets, custom profiles, JSON params)
//   • Center high-DPI interactive overlay canvas (JSON vectors + G-code toolpaths)
//   • Animated toolhead simulator (Play/Pause/Scrub/Speed synced with G-code lines)
//   • Collapsible G-code / Job JSON / Params JSON inspector
//   • Pure HTTP upload (POST /upload with KaryaCNC GX binary or plain G-code + Start Job)
window.MiniSketchModules = window.MiniSketchModules || Object.create(null);
window.MiniSketchModules['karyacnc-cam'] = function init_karyacnc_cam(_H) {
  'use strict';

  const PARAMS_KEY = 'minisketch.karyacnc.params.v1';
  const PROFILES_KEY = 'minisketch.karyacnc.profiles.v1';
  const MAX_RENDER_LINES = 8000; // cap DOM line nodes for huge raster jobs

  const cam = {
    mounted: false,
    jobJson: null,
    params: null,
    profiles: {},
    result: null,
    autoUpdate: true,
    regenTimer: null,
    // Viewport camera (screen = offset + world * zoom; Y+ down matching MiniSketch & KaryaCNC)
    zoom: 3,
    panX: 80,
    panY: 60,
    dragging: false,
    dragStartX: 0,
    dragStartY: 0,
    dragOriginPanX: 0,
    dragOriginPanY: 0,
    mouseWorld: null,
    // Overlay layer toggles
    layers: {
      json: true,
      cut: true,
      pocket: true,
      engrave: true,
      rapid: true,
      arrows: true,
      markers: true,
      grid: true
    },
    // Inspector state
    inspectorOpen: true,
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
  }

  function saveStoredParams() {
    try {
      localStorage.setItem(PARAMS_KEY, JSON.stringify(cam.params));
      if (window.MiniSketchCloud && window.MiniSketchCloud.scheduleSync) {
        window.MiniSketchCloud.scheduleSync('prefs');
      }
    } catch (e) { /* storage unavailable */ }
  }

  function saveStoredProfiles() {
    try {
      localStorage.setItem(PROFILES_KEY, JSON.stringify(cam.profiles));
      if (window.MiniSketchCloud && window.MiniSketchCloud.scheduleSync) {
        window.MiniSketchCloud.scheduleSync('prefs');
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
            <button type="button" class="btn small danger" id="cam-preset-del" title="Delete selected custom profile" hidden>Del</button>
          </div>
          <div class="cam-preset-sub">
            <label class="cam-chk"><input type="checkbox" id="cam-auto-update" checked><span>Auto-update</span></label>
            <button type="button" class="cam-link-btn" id="cam-btn-reset-params">Reset defaults</button>
          </div>
        </div>

        <div class="cam-param-scroll" id="cam-param-scroll">
          <details class="cam-sec" open>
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

          <details class="cam-sec" open>
            <summary class="cam-sec-title">Cutting Tabs <span class="cam-sec-hint" id="cam-tab-mode-hint">CNC Z-lift · Maroon</span></summary>
            <div class="cam-sec-body">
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
            </div>
          </details>

          <details class="cam-sec cam-only-cnc">
            <summary class="cam-sec-title">Dogbone / Overcut</summary>
            <div class="cam-sec-body">
              <div class="cam-grid-2">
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

          <details class="cam-sec">
            <summary class="cam-sec-title">Pocket &amp; Auto-Drill <span class="cam-sec-hint">Purple · Small Holes</span></summary>
            <div class="cam-sec-body">
              <div class="cam-subhead">Pocket (Purple #800080)</div>
              <div class="cam-grid-2">
                <label class="cam-field cam-only-cnc"><span>Pocket Z (mm)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.1" data-min="0" data-max="100" data-param="pocket.depth"></label>
                <label class="cam-field"><span>Stepover (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="5" data-min="10" data-max="95" data-param="pocket.stepoverPct"></label>
                <label class="cam-field"><span>Feed (mm/s)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="0.5" data-min="0.5" data-max="1000" data-param="pocket.feed"></label>
                <label class="cam-field"><span>Power (%)</span><input type="text" inputmode="decimal" spellcheck="false" data-num="1" data-step="1" data-min="0" data-max="100" data-param="pocket.powerPct"></label>
              </div>
              <label class="cam-chk"><input type="checkbox" data-param="pocket.spiralIn"><span>Inside-out clearing order</span></label>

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

          <details class="cam-sec" open>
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
              </div>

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

          <details class="cam-sec">
            <summary class="cam-sec-title">Sort &amp; Custom G-Code</summary>
            <div class="cam-sec-body">
              <label class="cam-chk"><input type="checkbox" data-param="sort.safeInsideOut"><span>Safe inside-out (holes first)</span></label>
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
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="engrave" title="Engrave scanlines">Engrave</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="rapid" title="Rapid travel moves (G0)">Rapid</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="arrows" title="Toolpath direction arrows">Arrows</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="markers" title="Tabs, Dogbones &amp; Drills">Tabs/Drill</button>
              <button type="button" class="cam-lyr-btn is-on" data-cam-layer="grid" title="Millimetre grid">Grid</button>
            </div>
          </div>
          <div class="cam-toolbar-right">
            <span class="cam-stats-inline" id="cam-stats-inline">No job loaded</span>
            <button type="button" class="btn ghost small" id="cam-btn-fit" title="Fit view to job">Fit</button>
            <button type="button" class="btn ghost small" id="cam-btn-1to1" title="Reset zoom 1:1">1:1</button>
            <button type="button" class="btn ghost small is-on" id="cam-btn-inspector" title="Show / hide G-code &amp; JSON inspector">G-Code</button>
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

          <section class="cam-inspector" id="cam-inspector" aria-label="G-code and JSON inspector">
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
              <input type="text" id="cam-up-name" class="cam-job-input" placeholder="minisketch_job" spellcheck="false" data-param="upload.jobName">
            </label>
            <label class="cam-chk" title="Compress to KaryaCNC GX binary format before HTTP upload (required by KaryaCNC ESP firmware)">
              <input type="checkbox" id="cam-up-gx" data-param="upload.compressGx" checked>
              <span>GX bin</span>
            </label>
            <button type="button" class="btn small primary" id="cam-btn-upload" disabled>Upload HTTP</button>
            <button type="button" class="btn small" id="cam-btn-startjob" disabled title="Send GET /startjob?jobname=/<job>.gcode to KaryaCNC machine">Start Job</button>
            <span class="cam-upload-status" id="cam-upload-status"></span>
          </div>
          <div class="cam-export-group">
            <button type="button" class="btn small" id="cam-btn-copy" disabled>Copy</button>
            <button type="button" class="btn small" id="cam-btn-dl-gcode" disabled>Download .gcode</button>
            <button type="button" class="btn small" id="cam-btn-dl-gx" disabled>Download .gx</button>
          </div>
        </div>
      </div>
      <input type="file" id="cam-file-input" accept=".json,application/json" hidden>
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

  function runGenerate(shouldFit) {
    const L = lib();
    if (!L) return null;
    if (!cam.jobJson) {
      updateUiEmpty();
      return null;
    }
    stopSim();
    const t0 = performance.now();
    cam.result = L.generate(cam.jobJson, cam.params, { ClipperLib: window.ClipperLib });
    const dtMs = Math.round(performance.now() - t0);

    cam.sim.progress = 1;
    cam.sim.timeSec = cam.result.stats.totalTimeSec || 0;
    cam.activeLineIdx = -1;

    updateUiPopulated(dtMs);
    if (shouldFit) fitView();
    else renderCanvas();
    return cam.result;
  }

  function updateUiEmpty() {
    const empty = document.getElementById('cam-empty');
    if (empty) empty.classList.remove('hidden');
    const stats = document.getElementById('cam-stats-inline');
    if (stats) stats.textContent = 'No job loaded';
    const warn = document.getElementById('cam-warnings');
    if (warn) warn.classList.add('hidden');
    const gList = document.getElementById('cam-gcode-list');
    if (gList) gList.innerHTML = '<div class="cam-gcode-empty">Generate G-code to inspect commands here.</div>';
    setActionButtonsEnabled(false);
    renderCanvas();
  }

  function setActionButtonsEnabled(on) {
    const ids = [
      'cam-sim-play', 'cam-sim-reset', 'cam-sim-scrub',
      'cam-btn-copy', 'cam-btn-dl-gcode', 'cam-btn-dl-gx',
      'cam-btn-upload', 'cam-btn-startjob'
    ];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) el.disabled = !on;
    }
  }

  function updateUiPopulated(dtMs) {
    const L = lib();
    const res = cam.result;
    const empty = document.getElementById('cam-empty');
    if (empty) empty.classList.add('hidden');

    const s = res.stats;
    const statsEl = document.getElementById('cam-stats-inline');
    if (statsEl) {
      const parts = [
        s.bbox.width.toFixed(1) + ' × ' + s.bbox.height.toFixed(1) + ' mm',
        'Cut ' + Math.round(s.cutMm + s.pocketMm + s.engraveMm + s.markMm) + ' mm',
        'ETA ' + L.formatDuration(s.totalTimeSec),
        s.lineCount + ' lines',
        (s.gxBytesLen / 1024).toFixed(1) + ' KB GX'
      ];
      if (s.tabCount > 0) parts.push(s.tabCount + ' tabs');
      if (dtMs != null) parts.push(dtMs + ' ms');
      statsEl.textContent = parts.join('  ·  ');
    }

    const warnEl = document.getElementById('cam-warnings');
    if (warnEl) {
      if (res.warnings && res.warnings.length) {
        warnEl.textContent = res.warnings.join(' · ');
        warnEl.classList.remove('hidden');
      } else {
        warnEl.classList.add('hidden');
      }
    }

    const jText = document.getElementById('cam-jobjson-text');
    if (jText && document.activeElement !== jText) {
      try {
        // Keep preview fast even if job has thousands of points
        const jsonStr = JSON.stringify(cam.jobJson, null, 2);
        jText.value = jsonStr.length > 250000
          ? JSON.stringify(cam.jobJson)
          : jsonStr;
      } catch (e) { /* ignore */ }
    }

    renderGcodeViewer();
    setActionButtonsEnabled(true);
    updateSimReadout();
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

  function renderGcodeViewer() {
    const listEl = document.getElementById('cam-gcode-list');
    if (!listEl) return;
    const text = currentGcodeText();
    if (!text.trim()) {
      listEl.innerHTML = '<div class="cam-gcode-empty">No commands in this section.</div>';
      return;
    }
    const lines = text.split('\n');
    const limit = Math.min(lines.length, MAX_RENDER_LINES);
    const isCombined = cam.gcodeSubTab === 'combined';
    const chunks = [];
    for (let i = 0; i < limit; i++) {
      const cls = isCombined && i === cam.activeLineIdx ? 'cam-gl is-active' : 'cam-gl';
      chunks.push(
        '<div class="' + cls + '" data-ln="' + i + '">' +
        '<span class="cam-gl-t">' + highlightGcodeLine(lines[i]) + '</span>' +
        '</div>'
      );
    }
    if (lines.length > limit) {
      chunks.push('<div class="cam-gcode-trunc">Showing first ' + limit + ' of ' + lines.length + ' lines (Download / Copy includes all lines).</div>');
    }
    listEl.innerHTML = chunks.join('');
  }

  function highlightActiveGcodeLine(lineIdx) {
    if (cam.gcodeSubTab !== 'combined' || !cam.inspectorOpen || cam.inspectorTab !== 'gcode') return;
    if (lineIdx === cam.activeLineIdx) return;
    const listEl = document.getElementById('cam-gcode-list');
    if (!listEl) return;
    if (cam.activeLineIdx >= 0) {
      const prev = listEl.querySelector('.cam-gl[data-ln="' + cam.activeLineIdx + '"]');
      if (prev) prev.classList.remove('is-active');
    }
    cam.activeLineIdx = lineIdx;
    if (lineIdx >= 0) {
      const cur = listEl.querySelector('.cam-gl[data-ln="' + lineIdx + '"]');
      if (cur) {
        cur.classList.add('is-active');
        cur.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  // ---- Canvas Camera & High-DPI Rendering ----------------------------------
  function getCanvasMetrics() {
    const wrap = document.getElementById('cam-canvas-wrap');
    const canvas = document.getElementById('cam-canvas');
    if (!wrap || !canvas) return null;
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
    }
    return { canvas, ctx: canvas.getContext('2d'), w, h, dpr };
  }

  // Y+ DOWN machine coordinate mapping (matches MiniSketch & KaryaCNC firmware)
  function w2s(wx, wy) {
    return [cam.panX + wx * cam.zoom, cam.panY + wy * cam.zoom];
  }

  function s2w(sx, sy) {
    return [(sx - cam.panX) / cam.zoom, (sy - cam.panY) / cam.zoom];
  }

  function fitView() {
    const m = getCanvasMetrics();
    if (!m) return;
    if (!cam.result || !cam.result.stats || (cam.result.stats.bbox.width <= 0 && cam.result.stats.bbox.height <= 0)) {
      cam.zoom = 3;
      cam.panX = m.w * 0.15;
      cam.panY = m.h * 0.15;
      renderCanvas();
      return;
    }
    const b = cam.result.stats.bbox;
    const pad = 56;
    const bw = Math.max(1, b.width);
    const bh = Math.max(1, b.height);
    const zx = (m.w - pad * 2) / bw;
    const zy = (m.h - pad * 2) / bh;
    cam.zoom = Math.max(0.05, Math.min(80, Math.min(zx, zy)));
    const cx = (b.minX + b.maxX) * 0.5;
    const cy = (b.minY + b.maxY) * 0.5;
    cam.panX = m.w * 0.5 - cx * cam.zoom;
    cam.panY = m.h * 0.5 - cy * cam.zoom;
    renderCanvas();
  }

  function isDarkTheme() {
    return document.documentElement.getAttribute('data-theme') !== 'light';
  }

  function getSimSnapshot() {
    const moves = (cam.result && cam.result.moves) || [];
    if (!moves.length) return null;
    const total = cam.result.stats.totalTimeSec || 0;
    const targetT = cam.sim.progress >= 0.9999 ? total : (cam.sim.progress * total);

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
    const frac = cam.sim.progress >= 0.9999 ? 1 : Math.max(0, Math.min(1, (targetT - prevT) / span));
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

  function renderCanvas() {
    const m = getCanvasMetrics();
    if (!m) return;
    const { ctx, w, h, dpr } = m;
    const dark = isDarkTheme();

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = dark ? '#11161d' : '#ffffff';
    ctx.fillRect(0, 0, w, h);

    // 1. Adaptive metric grid
    if (cam.layers.grid) {
      let step = 10;
      const px10 = 10 * cam.zoom;
      if (px10 < 14) step = 50;
      if (50 * cam.zoom < 14) step = 100;
      if (px10 > 120) step = 1;
      const [wx0, wy0] = s2w(0, 0);
      const [wx1, wy1] = s2w(w, h);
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
      const [ox, oy] = w2s(0, 0);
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

    // 2. Job Bounding Box + Dimension Callouts (Y+ down: minY at top, maxY at bottom)
    const bb = res.stats.bbox;
    if (bb && (bb.width > 0 || bb.height > 0)) {
      const [x1, y1] = w2s(bb.minX, bb.minY);
      const [x2, y2] = w2s(bb.maxX, bb.maxY);
      ctx.save();
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.32)' : 'rgba(100,116,139,0.42)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.setLineDash([]);
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = dark ? '#9aa4b2' : '#4b5563';
      ctx.textAlign = 'center';
      ctx.fillText(bb.width.toFixed(1) + ' mm', (x1 + x2) * 0.5, y1 - 7);
      ctx.textAlign = 'left';
      ctx.fillText(bb.height.toFixed(1) + ' mm', x2 + 7, (y1 + y2) * 0.5 + 4);
      ctx.restore();
    }

    // 3. Overlay Layer 1: Received JSON Vector Paths
    if (cam.layers.json && res.sourceOverlay && res.sourceOverlay.length) {
      ctx.save();
      for (const item of res.sourceOverlay) {
        const pts = item.pts;
        if (!pts || pts.length < 2) continue;
        ctx.beginPath();
        const [sx0, sy0] = w2s(pts[0][0], pts[0][1]);
        ctx.moveTo(sx0, sy0);
        for (let i = 1; i < pts.length; i++) {
          const [sx, sy] = w2s(pts[i][0], pts[i][1]);
          ctx.lineTo(sx, sy);
        }
        if (item.closed) ctx.closePath();

        // Subtle fill indicator for Gray container / Yellow flip
        if (item.closed && (item.fill === '#808000' || item.fill === '#808080' || item.fill === 'gray')) {
          ctx.fillStyle = dark ? 'rgba(148,163,184,0.10)' : 'rgba(100,116,139,0.10)';
          ctx.fill();
        } else if (item.closed && (item.fill === '#ffff00' || item.fill === 'yellow')) {
          ctx.fillStyle = 'rgba(250,204,21,0.13)';
          ctx.fill();
        }

        const c = (item.color || '#000000').toLowerCase();
        if (c === '#000000') {
          ctx.strokeStyle = dark ? 'rgba(226,232,240,0.42)' : 'rgba(15,23,42,0.36)';
        } else if (item.op === 'guide') {
          ctx.strokeStyle = dark ? 'rgba(34,197,94,0.45)' : 'rgba(22,163,74,0.48)';
        } else if (item.op === 'cuttab') {
          ctx.strokeStyle = 'rgba(245,158,11,0.85)';
        } else if (item.op === 'startpoint') {
          ctx.strokeStyle = 'rgba(20,184,166,0.9)';
        } else {
          ctx.strokeStyle = c;
          ctx.globalAlpha = dark ? 0.55 : 0.45;
        }
        ctx.lineWidth = item.op === 'cuttab' || item.op === 'startpoint' ? 2 : 1.15;
        ctx.setLineDash(item.op === 'cuttab' ? [3, 2] : (item.op === 'guide' ? [6, 4] : []));
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }

    // 4. Overlay Layer 2: Generated G-Code Toolpaths (with simulation progress split!)
    const moves = res.moves || [];
    const snap = getSimSnapshot();
    const isScrubbing = snap && cam.sim.progress < 0.9999;
    const activeMoveIdx = snap ? snap.moveIdx : moves.length;

    const palette = dark
      ? {
          cut_out: '#38bdf8',
          cut_in: '#fb923c',
          cut: '#38bdf8',
          pocket: '#c084fc',
          engrave: '#60a5fa',
          mark: '#f87171',
          drill: '#f472b6',
          rapid: 'rgba(251,191,36,0.34)'
        }
      : {
          cut_out: '#0284c7',
          cut_in: '#ea580c',
          cut: '#0284c7',
          pocket: '#9333ea',
          engrave: '#2563eb',
          mark: '#dc2626',
          drill: '#db2777',
          rapid: 'rgba(180,83,9,0.36)'
        };

    function layerVisibleForMove(mv) {
      if (mv.isRapid) return cam.layers.rapid;
      if (mv.type === 'pocket') return cam.layers.pocket;
      if (mv.type === 'engrave') return cam.layers.engrave;
      return cam.layers.cut;
    }

    let arrowAccPx = 0;
    const arrowHeads = [];

    for (let i = 0; i < moves.length; i++) {
      const mv = moves[i];
      if (!layerVisibleForMove(mv)) continue;
      // Ignore pure Z-only plunges in 2D XY line draw (drill markers show them cleanly)
      if (Math.hypot(mv.x2 - mv.x1, mv.y2 - mv.y1) < 1e-5) continue;

      const [x1, y1] = w2s(mv.x1, mv.y1);
      const [x2, y2] = w2s(mv.x2, mv.y2);

      const isFuture = isScrubbing && i > activeMoveIdx;
      const isCurrent = isScrubbing && i === activeMoveIdx;

      ctx.beginPath();
      if (isCurrent) {
        const mx = x1 + (x2 - x1) * snap.frac;
        const my = y1 + (y2 - y1) * snap.frac;
        // Draw completed portion of active move
        ctx.moveTo(x1, y1);
        ctx.lineTo(mx, my);
        ctx.strokeStyle = mv.isRapid ? palette.rapid : (palette[mv.type] || palette.cut);
        ctx.lineWidth = mv.isRapid ? 1 : 2.2;
        ctx.setLineDash(mv.isRapid ? [4, 4] : []);
        ctx.stroke();

        // Draw remaining portion dimmed
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(x2, y2);
        ctx.globalAlpha = 0.22;
        ctx.lineWidth = mv.isRapid ? 1 : 1.4;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
        continue;
      }

      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = mv.isRapid ? palette.rapid : (palette[mv.type] || palette.cut);
      ctx.lineWidth = mv.isRapid ? 1 : 1.85;
      ctx.globalAlpha = isFuture ? 0.2 : 1;
      ctx.setLineDash(mv.isRapid ? [4, 4] : []);
      ctx.stroke();

      // Collect sparse directional arrows on non-rapid cut/pocket paths
      if (cam.layers.arrows && !mv.isRapid && mv.type !== 'engrave' && !isFuture) {
        const segPx = Math.hypot(x2 - x1, y2 - y1);
        arrowAccPx += segPx;
        if (segPx >= 18 && arrowAccPx >= 64) {
          arrowAccPx = 0;
          arrowHeads.push({
            mx: (x1 + x2) * 0.5,
            my: (y1 + y2) * 0.5,
            ang: Math.atan2(y2 - y1, x2 - x1),
            color: palette[mv.type] || palette.cut
          });
        }
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // Draw directional arrowheads
    if (arrowHeads.length) {
      for (const a of arrowHeads) {
        ctx.save();
        ctx.translate(a.mx, a.my);
        ctx.rotate(a.ang);
        ctx.fillStyle = a.color;
        ctx.beginPath();
        ctx.moveTo(4.5, 0);
        ctx.lineTo(-3.5, -3);
        ctx.lineTo(-2.2, 0);
        ctx.lineTo(-3.5, 3);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // 5. Markers: Cutting Tabs (CNC & Laser), Dogbones, Drills, Start Points
    if (cam.layers.markers && res.markers) {
      // Tabs (bright amber bridge segment)
      for (const tb of res.markers.tabs || []) {
        const [tx1, ty1] = w2s(tb.x1, tb.y1);
        const [tx2, ty2] = w2s(tb.x2, tb.y2);
        ctx.save();
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx1, ty1);
        ctx.lineTo(tx2, ty2);
        ctx.stroke();
        ctx.restore();
      }

      // Dogbone corners
      for (const db of res.markers.dogbones || []) {
        const [dx, dy] = w2s(db.x, db.y);
        ctx.save();
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(dx, dy, 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Drills
      for (const dr of res.markers.drills || []) {
        const [dx, dy] = w2s(dr.x, dr.y);
        const rad = Math.max(4.5, Math.min(14, dr.r * cam.zoom));
        ctx.save();
        ctx.strokeStyle = palette.drill;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(dx, dy, rad, 0, Math.PI * 2);
        ctx.moveTo(dx - rad - 3, dy); ctx.lineTo(dx + rad + 3, dy);
        ctx.moveTo(dx, dy - rad - 3); ctx.lineTo(dx, dy + rad + 3);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 6. Animated Toolhead Reticle
    if (snap) {
      const [tx, ty] = w2s(snap.x, snap.y);
      const toolRpx = Math.max(5, (cam.params.machine.toolDiameter * 0.5) * cam.zoom);
      const activeCut = !snap.isRapid && (cam.params.machine.mode === 'laser' ? snap.power > 0 : snap.z < -0.01);
      ctx.save();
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
      ctx.restore();
    }

    ctx.restore();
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
    } else {
      cam.sim.progress = cam.sim.timeSec / total;
    }
    updateSimReadout();
    renderCanvas();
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
    renderCanvas();
  }

  // ---- HTTP Upload to KaryaCNC Firmware Machine ----------------------------
  function setUploadStatus(text, kind) {
    const el = document.getElementById('cam-upload-status');
    if (!el) return;
    el.textContent = text || '';
    el.dataset.kind = kind || '';
  }

  function normalizeMachineIp(raw) {
    let s = String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (/^\d{1,3}$/.test(s)) {
      const parts = (location.hostname || '').split('.');
      if (parts.length === 4) return parts.slice(0, 3).join('.') + '.' + s;
    }
    return s;
  }

  function canUseLocalProxy() {
    if (typeof location === 'undefined') return false;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return false;
    const h = location.hostname;
    return h === 'localhost' || h === '127.0.0.1' || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(h);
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
    const jobBase = (cam.params.upload.jobName || 'minisketch_job').replace(/\.gcode$/i, '').replace(/\.gx$/i, '');
    const filename = jobBase + '.gcode';
    const useGx = !!cam.params.upload.compressGx;
    const payloadBlob = useGx
      ? new Blob([cam.result.gxBytes], { type: 'application/octet-stream' })
      : new Blob([cam.result.combinedGcode], { type: 'text/plain;charset=utf-8' });

    const btn = document.getElementById('cam-btn-upload');
    if (btn) btn.disabled = true;
    setUploadStatus('Uploading ' + filename + ' (' + (payloadBlob.size / 1024).toFixed(1) + ' KB) to ' + ip + '…', 'busy');

    try {
      // 1. Prefer MiniSketch local server proxy when running on localhost/LAN to bypass ESP CORS
      if (canUseLocalProxy()) {
        try {
          const buf = await payloadBlob.arrayBuffer();
          const b64 = bytesToBase64(new Uint8Array(buf));
          const resp = await fetch('/api/karyacnc/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ip, filename, dataBase64: b64 })
          });
          if (resp.status !== 404) {
            const j = await resp.json().catch(() => ({}));
            if (resp.ok) {
              setUploadStatus('Uploaded ' + filename + ' → ' + ip, 'ok');
              toast('Uploaded ' + filename + ' to ' + ip);
              return;
            }
            throw new Error(j.error || ('HTTP ' + resp.status));
          }
        } catch (proxyErr) {
          // If proxy explicitly failed reaching the IP, surface the real error
          if (proxyErr && !/404/.test(String(proxyErr.message || ''))) {
            throw proxyErr;
          }
        }
      }

      // 2. Direct browser HTTP multipart POST to KaryaCNC firmware (POST http://<ip>/upload, field "file1")
      if (location.protocol === 'https:') {
        throw new Error('HTTPS browser blocks http://' + ip + ' upload — open MiniSketch via http://127.0.0.1:8090 or download .gx');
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
      toast('Upload error: ' + msg);
    } finally {
      if (btn) btn.disabled = !cam.result;
    }
  }

  async function startJobOnMachine() {
    const ip = normalizeMachineIp(cam.params.upload.machineIp);
    if (!ip) {
      setUploadStatus('Enter machine IP first', 'error');
      return;
    }
    const jobBase = (cam.params.upload.jobName || 'minisketch_job').replace(/\.gcode$/i, '').replace(/\.gx$/i, '');
    const filename = jobBase + '.gcode';
    setUploadStatus('Starting /' + filename + ' on ' + ip + '…', 'busy');
    try {
      if (canUseLocalProxy()) {
        const resp = await fetch('/api/karyacnc/startjob?ip=' + encodeURIComponent(ip) + '&jobname=' + encodeURIComponent('/' + filename));
        if (resp.status !== 404) {
          const j = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(j.error || ('HTTP ' + resp.status));
          setUploadStatus('Job started on ' + ip, 'ok');
          toast('Started /' + filename + ' on ' + ip);
          return;
        }
      }
      if (location.protocol === 'https:') {
        throw new Error('HTTPS browser blocks http://' + ip + ' — use http://127.0.0.1:8090');
      }
      await fetch('http://' + ip + '/startjob?jobname=' + encodeURIComponent('/' + filename), { mode: 'no-cors' });
      setUploadStatus('Start command sent to ' + ip, 'ok');
      toast('Start command sent to ' + ip);
    } catch (err) {
      const msg = (err && err.message) ? err.message : 'Start job failed';
      setUploadStatus(msg, 'error');
      toast(msg);
    }
  }

  function bytesToBase64(u8) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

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

    // All parameter inputs (dot-decimal parsing matching MiniSketch — never locale comma)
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
          // Immediately convert any typed comma to a dot so display stays "." like MiniSketch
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
        if (!path.startsWith('upload.')) scheduleRegen();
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
    const delBtn = document.getElementById('cam-preset-del');
    if (presetSel) {
      presetSel.addEventListener('change', () => {
        const v = presetSel.value;
        if (delBtn) delBtn.hidden = !v.startsWith('profile:');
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
        refreshPresetDropdown('');
        toast('Deleted profile: ' + name);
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
      if (!opts || !opts.silent) requestAnimationFrame(() => renderCanvas());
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
      if (!opts || !opts.silent) requestAnimationFrame(() => renderCanvas());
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
        renderCanvas();
      });
    });

    // Fit & 1:1 & Inspector toggle
    const fitBtn = document.getElementById('cam-btn-fit');
    if (fitBtn) fitBtn.addEventListener('click', fitView);
    const oneBtn = document.getElementById('cam-btn-1to1');
    if (oneBtn) oneBtn.addEventListener('click', () => {
      const m = getCanvasMetrics();
      if (!m) return;
      cam.zoom = 4;
      cam.panX = 60;
      cam.panY = 60;
      renderCanvas();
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
      });
    });

    rootEl.querySelectorAll('[data-gcode-sub]').forEach(btn => {
      btn.addEventListener('click', () => {
        cam.gcodeSubTab = btn.getAttribute('data-gcode-sub');
        rootEl.querySelectorAll('[data-gcode-sub]').forEach(b => b.classList.toggle('is-on', b === btn));
        renderGcodeViewer();
      });
    });

    // Click G-code line -> jump simulator to that line!
    const gList = document.getElementById('cam-gcode-list');
    if (gList) {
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
              const baseName = f.name.replace(/\.json$/i, '');
              if (baseName) {
                cam.params.upload.jobName = baseName.replace(/[^a-zA-Z0-9._-]/g, '_');
                syncFormFromParams();
              }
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
        const name = (cam.params.upload.jobName || 'minisketch_job') + '.json';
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
      renderCanvas();
    });

    const scrubEl = document.getElementById('cam-sim-scrub');
    if (scrubEl) {
      scrubEl.addEventListener('input', () => {
        if (!cam.result) return;
        stopSim();
        cam.sim.progress = Math.max(0, Math.min(1, Number(scrubEl.value) / 1000));
        cam.sim.timeSec = cam.sim.progress * (cam.result.stats.totalTimeSec || 0);
        updateSimReadout();
        renderCanvas();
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

    const startBtn = document.getElementById('cam-btn-startjob');
    if (startBtn) startBtn.addEventListener('click', startJobOnMachine);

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
        const base = (cam.params.upload.jobName || 'minisketch_job').replace(/\.gcode$/i, '');
        downloadBlob(new Blob([cam.result.combinedGcode], { type: 'text/plain;charset=utf-8' }), base + '.gcode');
      });
    }

    const dlGxBtn = document.getElementById('cam-btn-dl-gx');
    if (dlGxBtn) {
      dlGxBtn.addEventListener('click', () => {
        if (!cam.result) return;
        const base = (cam.params.upload.jobName || 'minisketch_job').replace(/\.(gx|gcode)$/i, '');
        downloadBlob(new Blob([cam.result.gxBytes], { type: 'application/octet-stream' }), base + '.gx');
      });
    }

    // Canvas Pan / Pinch-Zoom / Wheel-Zoom / Coordinates
    const canvas = document.getElementById('cam-canvas');
    if (canvas) {
      const activePtrs = new Map();
      let pinchState = null;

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

      canvas.addEventListener('pointerdown', (ev) => {
        activePtrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        if (activePtrs.size === 1) {
          pinchState = null;
          cam.dragging = true;
          cam.dragStartX = ev.clientX;
          cam.dragStartY = ev.clientY;
          cam.dragOriginPanX = cam.panX;
          cam.dragOriginPanY = cam.panY;
        } else if (activePtrs.size >= 2) {
          cam.dragging = false;
          const m = getPinchMetrics();
          const rect = canvas.getBoundingClientRect();
          if (m) {
            const sx = m.midX - rect.left;
            const sy = m.midY - rect.top;
            const [wx, wy] = s2w(sx, sy);
            pinchState = {
              startDist: m.dist,
              startZoom: cam.zoom,
              worldX: wx,
              worldY: wy
            };
          }
        }
      });

      canvas.addEventListener('pointermove', (ev) => {
        const rect = canvas.getBoundingClientRect();
        if (activePtrs.has(ev.pointerId)) {
          activePtrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        }
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const [wx, wy] = s2w(sx, sy);
        cam.mouseWorld = [wx, wy];
        const hud = document.getElementById('cam-hud-coords');
        if (hud) hud.textContent = 'X ' + wx.toFixed(2) + '  Y ' + wy.toFixed(2);

        if (activePtrs.size >= 2 && pinchState) {
          const m = getPinchMetrics();
          if (m) {
            const ratio = m.dist / pinchState.startDist;
            cam.zoom = Math.max(0.05, Math.min(120, pinchState.startZoom * ratio));
            const curSx = m.midX - rect.left;
            const curSy = m.midY - rect.top;
            cam.panX = curSx - pinchState.worldX * cam.zoom;
            cam.panY = curSy - pinchState.worldY * cam.zoom;
            renderCanvas();
          }
        } else if (cam.dragging && activePtrs.size === 1) {
          cam.panX = cam.dragOriginPanX + (ev.clientX - cam.dragStartX);
          cam.panY = cam.dragOriginPanY + (ev.clientY - cam.dragStartY);
          renderCanvas();
        }
      });

      const endDrag = (ev) => {
        activePtrs.delete(ev.pointerId);
        try { canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        if (activePtrs.size === 1) {
          const remaining = Array.from(activePtrs.values())[0];
          pinchState = null;
          cam.dragging = true;
          cam.dragStartX = remaining.x;
          cam.dragStartY = remaining.y;
          cam.dragOriginPanX = cam.panX;
          cam.dragOriginPanY = cam.panY;
        } else if (activePtrs.size === 0) {
          pinchState = null;
          cam.dragging = false;
        }
      };
      canvas.addEventListener('pointerup', endDrag);
      canvas.addEventListener('pointercancel', endDrag);

      canvas.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const [wx, wy] = s2w(sx, sy);
        const factor = ev.deltaY < 0 ? 1.15 : (1 / 1.15);
        cam.zoom = Math.max(0.05, Math.min(120, cam.zoom * factor));
        cam.panX = sx - wx * cam.zoom;
        cam.panY = sy - wy * cam.zoom;
        renderCanvas();
      }, { passive: false });

      canvas.addEventListener('dblclick', fitView);
    }

    window.addEventListener('resize', () => {
      if (cam._syncDrawerBackdrop) cam._syncDrawerBackdrop();
      if (isCamVisible()) renderCanvas();
    });
  }

  async function pullFromSketch() {
    if (window.MiniSketchCNC && typeof window.MiniSketchCNC.exportJsonFromSketch === 'function') {
      const frame = await window.MiniSketchCNC.exportJsonFromSketch();
      if (!frame || !frame.paths || !frame.paths.length) {
        toast('Nothing to process from Sketch (draw or select objects first)');
        return null;
      }
      const fnameEl = document.getElementById('stage-file-name');
      const jobName = fnameEl ? String(fnameEl.textContent || '').trim() : '';
      return receiveJob(frame, { jobName: jobName && jobName !== 'Untitled' ? jobName : undefined });
    }
    return null;
  }

  function mount() {
    const rootEl = document.getElementById('cam-workspace');
    if (!rootEl) return;
    if (cam.mounted) {
      if (cam._syncDrawerBackdrop) cam._syncDrawerBackdrop();
      renderCanvas();
      return;
    }
    loadStoredState();
    buildMarkup(rootEl);
    refreshPresetDropdown('');
    syncFormFromParams();
    wireEvents(rootEl);
    const compact = window.innerWidth <= 760;
    if (cam._setParamsOpen) cam._setParamsOpen(!compact, { silent: true });
    if (cam._setInspectorOpen) cam._setInspectorOpen(!compact, { silent: true });
    cam.mounted = true;
    if (cam.jobJson) runGenerate(true);
    else updateUiEmpty();
  }

  function receiveJob(jobJson, opts) {
    mount();
    cam.jobJson = jobJson;
    if (opts && opts.jobName) {
      const clean = String(opts.jobName).replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_');
      if (clean) {
        cam.params.upload.jobName = clean;
        saveStoredParams();
        syncFormFromParams();
      }
    }
    setUploadStatus('', '');
    return runGenerate(true);
  }

  function isCamVisible() {
    const ws = document.getElementById('cam-workspace');
    return !!(ws && !ws.classList.contains('hidden') && !ws.hidden);
  }

  function onActivate() {
    mount();
    requestAnimationFrame(() => {
      if (!isCamVisible()) return;
      if (cam.result) fitView();
      else renderCanvas();
    });
  }

  function onDeactivate() {
    stopSim();
  }

  function onThemeChange() {
    if (cam.mounted && isCamVisible()) renderCanvas();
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
    getJobJson: () => cam.jobJson
  };
};

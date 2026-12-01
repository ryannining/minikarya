// MiniKarya tool registry (loaded before every tool file and before app.js).
//
// A tool is one file in tools/ (built-in) or a dynamic extension installed
// from AI Extension Builder, local file, or Marketplace. It calls
// MiniKaryaTools.register({...}):
//   id       unique key, also the gen.kind app.js stores on a generated group
//   label    button text in the Tools panel
//   title    button tooltip
//   modal    the dialog markup, injected into <body> once
//   guide    optional { en: {...}, id: {...} } of guide texts: every key maps
//            to the element in the modal carrying data-guide="key". File -> Lang
//            switches which language is painted into those placeholders.
//   open     fill the dialog (api, params from a re-edited group or null)
//   apply    run the generator (api)
//   wire     optional, run once at mount for dialog listeners beyond Create /
//            Cancel (e.g. a type select that shows and hides field groups)
//
// The dialog needs no extra wiring: its .btn.primary is "Create" and an
// element whose id ends in -cancel is "Cancel", which is exactly what app.js's
// generic modal keyboard handler already looks for (Enter / Escape).
window.MiniKaryaTools = (() => {
  'use strict';

  const NS = {};
  NS.list = [];
  NS.api = null;
  NS.host = null;

  const LANG_KEY = 'minikarya.help.lang';
  const DISABLED_KEY = 'minikarya.v1.ext.disabled';
  const INSTALLED_KEY = 'minikarya.v1.ext.installed';

  // Best-effort line-number extraction from a JS error stack for readable toasts.
  function errLineOf(err) {
    try {
      const st = String(err && err.stack || '');
      const m = st.match(/\(.*?:(\d+):\d+\)|:(\d+):\d+/);
      const line = +(m[1] || m[2]);
      return isFinite(line) ? line : null;
    } catch (e) { return null; }
  }

  // When a non-built-in extension throws at runtime (only surfaces with a real
  // selection), add a "Fix with AI" button to its modal. Clicking it switches
  // the AI Chat to Extension Builder mode and sends the error + the extension's
  // own source back to the model, so it can revise instead of the user having
  // to hand-copy the error. This mirrors the "Minta AI Perbaiki" path that
  // validation errors already have.
  function addFixWithAI(tool, err) {
    const modal = document.getElementById(tool.modalId);
    if (!modal) return;
    const actions = modal.querySelector('.modal-actions');
    if (!actions) return;
    if (actions.querySelector('.ext-fix-ai')) return;   // already added
    const chat = window.MiniKaryaAI;
    if (!chat || typeof chat.send !== 'function') return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn small ext-fix-ai';
    btn.textContent = 'Fix with AI';
    btn.title = 'Send this runtime error and the extension code to the AI to fix';
    btn.addEventListener('click', () => {
      if (chat.activeAbort) return;
      // switch the chat to Extension Builder mode so the fix keeps the
      // register({...}) contract
      if (typeof chat.setBuilderMode === 'function') chat.setBuilderMode('ext');
      else chat.builderMode = 'ext';
      // send the error + extension code so the AI can revise in the chat.
      const code = tool.code || '';
      const line = errLineOf(err);
      const prompt =
        'Ekstensi "' + (tool.label || tool.id) + '" melempar error saat dijalankan:\n' +
        String(err && err.message || err) + (line ? ' (line ' + line + ')' : '') + '\n\n' +
        (code ? 'Kode ekstensinya:\n```js\n' + code + '\n```\n\n' : '') +
        'Perbaiki error tersebut dan kirim ulang SATU blok kode ```js ... ``` yang lengkap dan valid untuk window.MiniKaryaTools.register({...}).';
      if (chat.setTab) chat.setTab('chat');
      chat.send(prompt);
      NS.close(tool.id);
    });
    actions.appendChild(btn);
  }

  let disabledIds = new Set();
  let installedRecords = [];
  let captureFn = null;
  const listeners = new Set();

  const readLang = () => {
    try { return localStorage.getItem(LANG_KEY) === 'id' ? 'id' : 'en'; }
    catch (err) { return 'en'; }
  };
  NS.lang = readLang();

  function loadStorageState() {
    try {
      const rawDis = JSON.parse(localStorage.getItem(DISABLED_KEY) || '[]');
      disabledIds = new Set(Array.isArray(rawDis) ? rawDis.map(String) : []);
    } catch (err) { disabledIds = new Set(); }
    try {
      const rawInst = JSON.parse(localStorage.getItem(INSTALLED_KEY) || '[]');
      installedRecords = Array.isArray(rawInst) ? rawInst.filter(r => r && r.id && r.code) : [];
    } catch (err) { installedRecords = []; }
  }

  // ---- Extension code storage: IndexedDB primary, localStorage as boot cache ----
  // Extension code (especially AI/marketplace tools) can be large, and it shares
  // the ~5MB localStorage quota with the document. The canonical copy therefore
  // lives in IndexedDB; localStorage keeps a cache for a synchronous boot. When
  // the quota denies the localStorage write (QuotaExceededError), the IDB copy
  // is still safe and the next boot restores from it via refreshFromIdb().
  const EXT_IDB_NAME = 'minikarya-ext';
  const EXT_IDB_VER = 1;
  const EXT_IDB_STORE = 'installed';
  let _extIdb = null;
  function openExtIdb() {
    if (_extIdb) return Promise.resolve(_extIdb);
    return new Promise((resolve, reject) => {
      const rq = indexedDB.open(EXT_IDB_NAME, EXT_IDB_VER);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        if (!db.objectStoreNames.contains(EXT_IDB_STORE)) db.createObjectStore(EXT_IDB_STORE, { keyPath: 'id' });
      };
      rq.onsuccess = () => { _extIdb = rq.result; resolve(_extIdb); };
      rq.onerror = () => reject(rq.error);
    });
  }
  async function extIdbReplaceAll(records) {
    try {
      const db = await openExtIdb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(EXT_IDB_STORE, 'readwrite');
        const st = tx.objectStore(EXT_IDB_STORE);
        st.clear();
        for (const r of records) st.put(r);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch (err) {
      return false;
    }
  }
  async function extIdbGetAll() {
    try {
      const db = await openExtIdb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(EXT_IDB_STORE, 'readonly');
        const rq = tx.objectStore(EXT_IDB_STORE).getAll();
        rq.onsuccess = () => resolve(rq.result || []);
        rq.onerror = () => reject(rq.error);
      });
    } catch (err) {
      return [];
    }
  }

  function saveDisabled() {
    try { localStorage.setItem(DISABLED_KEY, JSON.stringify([...disabledIds])); }
    catch (err) { /* private mode / quota */ }
  }

  function saveInstalled() {
    // localStorage holds only lightweight MANIFEST (no code) so quota stays tiny;
    // the full records (incl. code) live in IndexedDB.
    const slim = installedRecords.map(r => ({
      id: r.id,
      label: r.label,
      version: r.version,
      source: r.source,
      sourceUrl: r.sourceUrl,
      catalogUrl: r.catalogUrl
    }));
    try { localStorage.setItem(INSTALLED_KEY, JSON.stringify(slim)); } catch (err) {
      // quota hit: the manifest cache is dropped; the IDB canonical copy still holds it
      try { localStorage.removeItem(INSTALLED_KEY); } catch (e2) {}
    }
    extIdbReplaceAll(installedRecords);
  }

  function notifyChange() {
    for (const fn of listeners) {
      try { fn(NS.getCatalogState()); } catch (err) { /* ignore listener errors */ }
    }
  }

  NS.onChange = (fn) => {
    if (typeof fn === 'function') listeners.add(fn);
    return () => listeners.delete(fn);
  };

  const modalOf = (tool) => (tool && tool.modalId) ? document.getElementById(tool.modalId) : null;

  // ---- Automatic modal-value persistence ----------------------------------
  // Extension modal inputs are saved automatically after a successful apply()
  // and restored when the tool is opened again from the toolbar, so the AI
  // does NOT need to write any localStorage save/restore code. Reopen with
  // explicit params (double-clicked generated group, gen.params) always wins
  // over the saved values.
  const PARAM_KEY_PREFIX = 'minikarya.tools.params.';

  function collectToolParams(tool) {
    const modal = modalOf(tool);
    if (!modal) return null;
    const out = {};
    let found = false;
    modal.querySelectorAll('input, select, textarea').forEach(el => {
      if (!el.id) return;
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (type === 'radio' || type === 'file') return;   // radio/file not portable
      if (type === 'checkbox') {
        out[el.id] = { k: 'b', v: !!el.checked };
      } else {
        out[el.id] = { k: 'v', v: el.value };
      }
      found = true;
    });
    return found ? out : null;
  }

  function saveToolParams(tool) {
    const collected = collectToolParams(tool);
    if (!collected) return;
    try { localStorage.setItem(PARAM_KEY_PREFIX + tool.id, JSON.stringify(collected)); } catch (e) { /* private mode */ }
  }

  function restoreToolParams(tool) {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(PARAM_KEY_PREFIX + tool.id) || 'null'); } catch (e) {}
    if (!raw || typeof raw !== 'object') return;
    const modal = modalOf(tool);
    if (!modal) return;
    for (const id of Object.keys(raw)) {
      const rec = raw[id];
      if (!rec || typeof rec !== 'object') continue;
      let el = null;
      try { el = modal.querySelector('[id="' + String(id).replace(/"/g, '\\"') + '"]'); } catch (e) {}
      if (!el) continue;
      if (rec.k === 'b') {
        el.checked = !!rec.v;
      } else {
        if (el.tagName === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'file') return;
        const val = String(rec.v == null ? '' : rec.v);
        if (el.tagName === 'SELECT') {
          if (Array.from(el.options).some(o => o.value === val)) el.value = val;
        } else {
          el.value = val;
        }
      }
    }
  }

  function applyToolLang(tool) {
    const modal = modalOf(tool);
    if (!modal || !tool.guide) return;
    const g = tool.guide[NS.lang] || tool.guide.en;
    if (!g) return;
    for (const k of Object.keys(g)) {
      const el = modal.querySelector('[data-guide="' + k + '"]');
      if (el) el.innerHTML = g[k];
    }
  }

  NS.setLang = (lang) => {
    NS.lang = lang === 'id' ? 'id' : 'en';
    try { localStorage.setItem(LANG_KEY, NS.lang); } catch (err) { /* private mode */ }
    for (const tool of NS.list) applyToolLang(tool);
  };

  NS.isEnabled = (id) => !disabledIds.has(String(id));

  function mountToolModalAndWire(tool) {
    if (!tool) return;
    if (tool.modalId) {
      const existing = document.getElementById(tool.modalId);
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    }
    if (tool.modal) {
      const holder = document.createElement('div');
      holder.innerHTML = tool.modal.trim();
      while (holder.firstChild) document.body.appendChild(holder.firstChild);
    }
      const modal = modalOf(tool);
      if (modal) {
        applyToolLang(tool);
        const ok = modal.querySelector('.modal-actions .btn.primary');
        if (ok) ok.addEventListener('click', () => {
          if (tool.builtIn) {
            tool.apply(NS.api);
            return;
          }
          try {
            tool.apply(NS.api);
            saveToolParams(tool); // auto-persist modal values after a successful apply
          } catch (err) {
            console.warn('[minikarya] Extension apply error (' + tool.id + '):', err);
            if (NS.api && NS.api.toast) {
              const line = errLineOf(err);
              NS.api.toast((tool.label || tool.id) + ' error: ' + String(err && err.message || err) +
                (line ? ' — line ' + line : ''));
            }
            // Runtime errors (only appear with a real selection) get a path
            // back to the AI, same as validation errors have "Minta AI
            // Perbaiki": without this the user just saw a dead-end toast.
            addFixWithAI(tool, err);
          }
        });
        const cancel = modal.querySelector('[id$="-cancel"]');
        if (cancel) cancel.addEventListener('click', () => NS.close(tool.id));
      }
    if (tool.wire && NS.api) {
      if (tool.builtIn) tool.wire(NS.api);
      else {
        try { tool.wire(NS.api); } catch (err) {
          console.warn('[minikarya] Extension wire error (' + tool.id + '):', err);
        }
      }
    }
    tool._mounted = true;
  }

  const DEFAULT_EXT_ICON = '<svg class="ext-btn-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M3 4.5h3.2a1.6 1.6 0 1 1 3.2 0H12.5v3.2a1.6 1.6 0 1 1 0 3.2V13.5H3V4.5z"/></svg>';

  function sanitizeIconSvg(raw) {
    const s = String(raw || '').trim();
    const m = s.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
    if (!m) return DEFAULT_EXT_ICON;
    let svg = m[0];
    if (/<\s*(script|foreignObject|iframe|object|embed|style)\b/i.test(svg)) return DEFAULT_EXT_ICON;
    if (/\bon[a-z]+\s*=/i.test(svg) || /javascript:/i.test(svg) || /data:text\/html/i.test(svg)) return DEFAULT_EXT_ICON;
    svg = svg.replace(/^<svg\b/i, (head) => {
      let h = head;
      if (!/\baria-hidden\s*=/.test(h)) h += ' aria-hidden="true"';
      if (!/\bclass\s*=/.test(h)) h += ' class="ext-btn-icon"';
      return h;
    });
    return svg;
  }
  NS.sanitizeIconSvg = sanitizeIconSvg;

  function renderToolButton(btn, tool) {
    btn.className = 'btn small ext-tool-btn';
    btn.innerHTML = '';
    const ic = document.createElement('span');
    ic.className = 'ext-btn-ic';
    ic.innerHTML = sanitizeIconSvg(tool.icon);
    const lbl = document.createElement('span');
    lbl.className = 'ext-btn-lbl';
    lbl.textContent = tool.label || tool.id;
    const ver = document.createElement('span');
    ver.className = 'ext-btn-ver';
    ver.textContent = 'v' + (tool.version || '1.0.0');
    btn.appendChild(ic);
    btn.appendChild(lbl);
    btn.appendChild(ver);
    btn.title = (tool.title ? tool.title + ' · ' : '') + 'v' + (tool.version || '1.0.0');
  }

  function syncToolsRow() {
    const host = NS.host;
    if (!host) return;
    let enabledCount = 0;
    for (const tool of NS.list) {
      const btnId = 'btn-' + tool.id;
      const oldBtn = document.getElementById(btnId);
      const enabled = NS.isEnabled(tool.id);
      if (!enabled) {
        if (oldBtn && oldBtn.parentNode) oldBtn.parentNode.removeChild(oldBtn);
        continue;
      }
      enabledCount++;
      if (!oldBtn) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = btnId;
        renderToolButton(btn, tool);
        btn.addEventListener('click', () => NS.open(tool.id));
        host.appendChild(btn);
      } else {
        renderToolButton(oldBtn, tool);
      }
    }
    const cnt = document.getElementById('ext-panel-count');
    if (cnt) cnt.textContent = String(enabledCount);
  }

  const BUILTIN_CATALOG = [
    { id: 'box', file: 'tools/box.js', label: 'Box maker', title: 'Box maker: generate a finger joint box (panels laid out flat, ready to cut)', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.5 5.5 8 2.5l5.5 3v5L8 13.5l-5.5-3z"/><path d="M2.5 5.5 8 8.5l5.5-3M8 8.5v5"/></svg>' },
    { id: 'slot', file: 'tools/slot.js', deps: ['tools/clipper.js'], label: 'Slot', title: 'Slot: turn the selected lines, curves, arcs or circles into a slot outline with the given end diameter. Curved input is followed exactly and the result is fitted back to smooth curves. Double click the result to edit its parameters', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="5.2" width="12" height="5.6" rx="2.8"/><path d="M5 8h6" stroke-dasharray="1.5 1.5"/></svg>' },
    { id: 'gear', file: 'tools/gear.js', deps: ['tools/clipper.js'], label: 'Gear', title: 'Gear maker: spur gear, rack, or a pulley / 3D gear cut from flat stock with flanges', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"/><circle cx="8" cy="8" r="4.6"/></svg>' },
    { id: 'wall', file: 'tools/wall.js', deps: ['tools/clipper.js'], label: 'Extrude wall', title: 'Extrude wall: turn the selected closed loops into a flat-pack set — base with finger joint notches, bendable wall strip (hinge cuts only where the outline curves), lid and lid plug. Double click the result to edit its parameters', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><ellipse cx="8" cy="4.5" rx="5" ry="2.2"/><path d="M3 4.5v6.5c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2V4.5"/><path d="M5.5 7.5v3M8 8v3M10.5 7.5v3"/></svg>' },
    { id: 'hinge', file: 'tools/hinge.js', label: 'Hinge box', title: 'Hinge box: six panels with round knuckle corners — walls carry finger-joint tabs into the base and lid, the side walls hook round a barrel instead of being finger jointed. Double click the result to edit its parameters', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="7" width="11" height="6.5" rx="0.8"/><path d="M3.5 7 5 3h8l-1.5 4"/><circle cx="4.5" cy="7" r="1.4" fill="currentColor"/></svg>' },
    { id: 'slidetop', file: 'tools/slidetop.js', label: 'Slide top', title: 'Slide top: base, four walls and a sliding lid with two rails — the lid runs in a groove the rails make against the side walls, and the red line marks where they are glued. Double click the result to edit its parameters', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="6" width="11" height="7.5" rx="0.8"/><path d="M4 3.5h8.5M10.5 2 12.5 3.5 10.5 5"/></svg>' },
    { id: 'pulltopduo', file: 'tools/pulltop.js', label: 'Pull top duo', title: 'Pull top duo: base, four walls and two sliding tops you pull apart, with clips that carry them and finger handles. The red marks show where the clips and handles are glued. Double click the result to edit its parameters', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="6.5" width="11" height="7" rx="0.8"/><path d="M7.5 3.5H2.5M4.2 2 2.5 3.5 4.2 5M8.5 3.5h5M11.8 2l1.7 1.5-1.7 1.5"/></svg>' },
    { id: 'paintrack', file: 'tools/paintrack.js', label: 'Paint rack', title: 'Paint storage rack: tiered shelves drilled with a hole grid, slotted into two side walls (flat, ready to cut)', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.5 13.5V4.5l11 3.5v5.5z"/><circle cx="6.2" cy="9" r="1.1"/><circle cx="9.8" cy="10" r="1.1"/></svg>' },
    { id: 'paneliklan', file: 'tools/paneliklan.js', label: 'Panel iklan', title: 'Panel iklan: bidang bersudut membulat dengan lubang pen — 4 di sudut, 2 kiri-kanan atau 2 atas-bawah. Klik ganda hasilnya untuk mengubah parameter', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="3.5" width="12" height="9" rx="1.8"/><circle cx="4.3" cy="5.8" r="0.8" fill="currentColor"/><circle cx="11.7" cy="5.8" r="0.8" fill="currentColor"/><circle cx="4.3" cy="10.2" r="0.8" fill="currentColor"/><circle cx="11.7" cy="10.2" r="0.8" fill="currentColor"/></svg>' },
    { id: 'flex', file: 'tools/flex.js', label: 'Flex pattern', title: 'Flex pattern: living hinge mandiri — kolom slit dengan dua pola bridge interlocking; Length arah tekuk, Width panjang slit. Dobel-klik hasilnya untuk mengubah parameter', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2.5" width="12" height="11" rx="1"/><path d="M5 4.5v3M5 10v2M8 3.5v2M8 8v3.5M11 4.5v3M11 10v2"/></svg>' },
    { id: 'finger', file: 'tools/finger.js', label: 'Finger joint', title: 'Finger joint: select line(s), Create — the finger row becomes a modifier of that line: it follows moves, and is re-derived automatically whenever a solve moves the line. Double click the result to edit its parameters', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 5.5h3v3h3v-3h3v3h3"/><path d="M2 10.5h3v-3h3v3h3v-3h3" opacity="0.45"/></svg>' },
    { id: 'spiral', file: 'tools/spiral.js', label: 'Spiral', title: 'Spiral Archimedes: mulai dari lingkaran dalam (bukan titik tengah), melebar tiap lilitan sampai diameter luar; bisa 2 start atau lebih (lengan berselang-seling yang tidak saling memotong). Klik ganda hasilnya untuk mengubah parameter', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M8.4 8a.9.9 0 1 1-1.8 0 2.2 2.2 0 1 1 4.4 0 3.7 3.7 0 1 1-7.4 0 5.3 5.3 0 1 1 10.6 0"/></svg>' },
    { id: 'textweld', file: 'tools/textweld.js', deps: ['tools/clipper.js', 'tools/path-bool.js'], label: 'Text weld', title: 'Text weld: weld the selected outer loops into one connected cut piece in place — exact boolean, curves preserved, the right object\'s overlap edge marked red. Replaces the originals. Double click to edit', version: '1.0.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.5 4h6M5.5 4v8M8.5 7.5h5M11 5v5"/></svg>' },
    { id: 'sashiko', file: 'tools/sashiko.js', deps: ['tools/clipper.js'], label: 'Sashiko Art', title: 'Sashiko Art: generator pola anyaman & kisi-kisi laser cut/CNC parametrik dengan jahitan putus-putus dan sumbu X/Y independen', version: '1.1.0', category: 'Built-in', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 13.5c1.8-3 4.2-4.5 6-4.5s4.2 1.5 6 4.5M4 13.5c1.2-1.8 2.8-2.7 4-2.7s2.8.9 4 2.7M6 13.5c.6-.9 1.4-1.35 2-1.35s1.4.45 2 1.35M2 8c1.8-3 4.2-4.5 6-4.5S12.2 5 14 8M4 8c1.2-1.8 2.8-2.7 4-2.7S10.8 6.2 12 8M6 8c.6-.9 1.4-1.35 2-1.35S9.4 7.1 10 8"/></svg>' }
  ];

  NS.register = (tool) => {
    if (!tool || !tool.id || !tool.apply) return;
    if (captureFn) {
      captureFn(tool);
      return;
    }
    tool.builtIn = tool.builtIn !== false;
    tool.source = tool.source || 'builtin';
    tool.version = tool.version || '1.0.0';
    tool.author = tool.author || 'MiniKarya';
    tool.category = tool.category || 'Built-in';
    tool.icon = tool.icon || '';
    tool._lazy = false;
    const idx = NS.list.findIndex(t => t.id === tool.id);
    if (idx >= 0) {
      if (NS.list[idx]._lazy) {
        NS.list[idx] = tool;
        return;
      }
      return;
    }
    NS.list.push(tool);
  };

  NS.validateExtensionCode = (code) => {
    const src = String(code == null ? '' : code);
    const errors = [];
    const warnings = [];
    const extracted = {
      id: '',
      label: '',
      title: '',
      modalId: '',
      version: '1.0.0',
      author: 'AI / Community',
      category: 'CNC Utility',
      description: '',
      icon: ''
    };

    if (!src.trim()) {
      errors.push('Extension code is empty.');
      return { ok: false, errors, warnings, extracted };
    }
    if (src.length > 200 * 1024) {
      errors.push('Extension code exceeds 200 KB limit.');
    }

    let syntaxOk = false;
    try {
      // Parse-only syntax check (never executes the body).
      new Function(src);
      syntaxOk = true;
    } catch (err) {
      errors.push('JavaScript syntax error: ' + String(err && err.message || err));
    }

    const hasRegisterCall =
      /(?:MiniKaryaTools|NS)\s*\.\s*register\s*\(/.test(src) ||
      (/\bMiniKaryaTools\b/.test(src) && /\.register\s*\(/.test(src));
    if (!hasRegisterCall) {
      errors.push('Missing MiniKaryaTools.register({...}) call.');
    }

    // Stage 2: Static constant/shorthand/literal extraction (fallback if runtime capture throws)
    const constVars = new Map();
    for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(['"`])((?:\\[\s\S]|(?!\2)[^\\])*)\2/g)) {
      if (!constVars.has(m[1])) constVars.set(m[1], m[3]);
    }
    const pickStr = (key) => {
      const litRe = new RegExp('(?:^|[{,\\s])[\'"]?' + key + '[\'"]?\\s*:\\s*([\'`"])((?:\\\\[\\s\\S]|(?!\\1)[^\\\\])*)\\1');
      const mLit = src.match(litRe);
      if (mLit) return mLit[2].trim();
      const idRe = new RegExp('(?:^|[{,\\s])[\'"]?' + key + '[\'"]?\\s*:\\s*([A-Za-z_$][\\w$]*)\\b');
      const mId = src.match(idRe);
      if (mId && constVars.has(mId[1])) return String(constVars.get(mId[1])).trim();
      const shortRe = new RegExp('(?:^|[{,\\n])\\s*' + key + '\\s*(?=[,}\\n])');
      if (shortRe.test(src) && constVars.has(key)) return String(constVars.get(key)).trim();
      return '';
    };

    extracted.id = pickStr('id').toLowerCase();
    extracted.label = pickStr('label') || extracted.id;
    extracted.title = pickStr('title');
    extracted.modalId = pickStr('modalId');
    extracted.version = pickStr('version') || '1.0.0';
    extracted.author = pickStr('author') || 'AI / Community';
    extracted.category = pickStr('category') || 'CNC Utility';
    extracted.description = pickStr('description') || extracted.title;
    extracted.icon = pickStr('icon');
    let modalMarkup = pickStr('modal');
    let capturedApply = false;

    // Stage 3: Safe capture of MiniKaryaTools.register({...}) object when syntax is valid
    if (syntaxOk && hasRegisterCall) {
      try {
        const reg = runExtensionCode(src);
        if (reg && typeof reg === 'object') {
          if (typeof reg.id === 'string' && reg.id.trim()) extracted.id = reg.id.trim().toLowerCase();
          if (typeof reg.label === 'string' && reg.label.trim()) extracted.label = reg.label.trim();
          else if (!extracted.label && extracted.id) extracted.label = extracted.id;
          if (typeof reg.title === 'string' && reg.title.trim()) extracted.title = reg.title.trim();
          if (typeof reg.modalId === 'string' && reg.modalId.trim()) extracted.modalId = reg.modalId.trim();
          if (typeof reg.version === 'string' && reg.version.trim()) extracted.version = reg.version.trim();
          if (typeof reg.author === 'string' && reg.author.trim()) extracted.author = reg.author.trim();
          if (typeof reg.category === 'string' && reg.category.trim()) extracted.category = reg.category.trim();
          if (typeof reg.description === 'string' && reg.description.trim()) extracted.description = reg.description.trim();
          else if (!extracted.description && extracted.title) extracted.description = extracted.title;
          if (typeof reg.icon === 'string' && reg.icon.trim()) extracted.icon = reg.icon.trim();
          if (typeof reg.modal === 'string' && reg.modal.trim()) modalMarkup = reg.modal;
          if (typeof reg.apply === 'function') capturedApply = true;
        }
      } catch (err) {
        /* keep static extraction if top-level execution hits missing runtime context */
      }
    }

    if (extracted.icon) {
      if (!/<svg\b[^>]*>[\s\S]*?<\/svg>/i.test(extracted.icon)) {
        warnings.push('icon property is not a valid <svg>...</svg> string (default icon will be used).');
      } else if (/<\s*(script|foreignObject|iframe|object|embed|style)\b|\bon[a-z]+\s*=|javascript:/i.test(extracted.icon)) {
        errors.push('icon SVG must not contain <script> or inline event attributes.');
      }
    } else {
      warnings.push('No SVG icon property provided (default icon will be used).');
    }

    if (!extracted.id) {
      errors.push('Missing string property id in MiniKaryaTools.register({...}).');
    } else if (!/^[a-z][a-z0-9-]{1,39}$/.test(extracted.id)) {
      errors.push('id "' + extracted.id + '" must be 2-40 lowercase letters, digits, or hyphens.');
    }
    if (!capturedApply && !/\bapply\s*\(\s*api\s*\)|\bapply\s*:/.test(src)) {
      errors.push('Missing apply(api) handler in register({...}).');
    }

    // Check modal DOM IDs against el('...') / document.getElementById('...')
    if (extracted.modalId && !modalMarkup) {
      warnings.push('modalId is declared without a modal HTML string.');
    }
    if (modalMarkup) {
      const markupIds = new Set([...modalMarkup.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]));
      const readIds = new Set();
      for (const m of src.matchAll(/document\.getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) readIds.add(m[1]);
      for (const m of src.matchAll(/\bel\(\s*['"]([^'"]+)['"]\s*\)/g)) readIds.add(m[1]);
      const missingIds = [...readIds].filter(id => !markupIds.has(id));
      if (missingIds.length) {
        errors.push('Modal markup is missing element IDs read by code: ' + missingIds.join(', '));
      }
      if (extracted.modalId && !markupIds.has(extracted.modalId)) {
        errors.push('Modal markup root does not carry id="' + extracted.modalId + '".');
      }
    }

    if (/[^.\w]state\.(entities|points|constraints|layers|mates)\b/.test(src)) {
      errors.push('Direct bare `state.` access found — must use `api.state.` instead.');
    }

    const pushCount = (src.match(/\bapi\.pushHistory\s*\(/g) || []).length;
    if (pushCount === 0) warnings.push('No api.pushHistory() call detected (geometry edits will not create an Undo step).');
    else if (pushCount > 1) warnings.push('Multiple api.pushHistory() calls detected (prefer exactly one per apply).');

    const usesFinishGroup = /\bapi\.finishGroup\s*\(/.test(src);
    if (!usesFinishGroup && !/\bcmdGroupSelection\s*\(/.test(src)) {
      warnings.push('No api.finishGroup(...) or api.cmdGroupSelection({ noHistory: true }) detected — output will stay ungrouped.');
    }
    if (!usesFinishGroup && !/\bwrap\.name\s*=/.test(src)) {
      warnings.push('No wrap.name assignment detected.');
    }

    return {
      ok: errors.length === 0,
      errors,
      warnings,
      extracted
    };
  };

  function runExtensionCode(code) {
    let registered = null;
    const prevCapture = captureFn;
    captureFn = (tool) => { registered = tool; };
    try {
      const fn = new Function(String(code));
      fn();
    } finally {
      captureFn = prevCapture;
    }
    return registered;
  }

  NS.installExtension = (meta, code, opts) => {
    const o = opts || {};
    const v = NS.validateExtensionCode(code);
    if (!v.ok) {
      return { ok: false, error: v.errors[0], errors: v.errors, warnings: v.warnings };
    }
    let tool = null;
    try {
      tool = runExtensionCode(code);
    } catch (err) {
      return { ok: false, error: 'Runtime error while registering extension: ' + String(err && err.message || err) };
    }
    if (!tool || !tool.id || typeof tool.apply !== 'function') {
      return { ok: false, error: 'Extension did not call MiniKaryaTools.register({ id, apply, ... }).' };
    }

    const existing = NS.list.find(t => t.id === tool.id);
    if (existing && existing.builtIn) {
      return { ok: false, error: 'Cannot overwrite built-in tool "' + tool.id + '". Use a different extension ID.' };
    }

    // Clean up prior DOM for this ID if replacing/updating
    if (existing) {
      NS.close(existing.id);
      const oldModal = modalOf(existing);
      if (oldModal && oldModal.parentNode) oldModal.parentNode.removeChild(oldModal);
      const oldBtn = document.getElementById('btn-' + existing.id);
      if (oldBtn && oldBtn.parentNode) oldBtn.parentNode.removeChild(oldBtn);
    }

    const m = meta || {};
    const recPrev = installedRecords.find(r => r.id === tool.id);
    tool.builtIn = false;
    tool.preview = !!o.preview;
    tool.source = o.preview ? 'preview' : (m.source || tool.source || (recPrev && recPrev.source) || 'local');
    tool.sourceUrl = m.sourceUrl !== undefined ? String(m.sourceUrl || '') : ((recPrev && recPrev.sourceUrl) || (existing && existing.sourceUrl) || '');
    tool.catalogUrl = m.catalogUrl !== undefined ? String(m.catalogUrl || '') : ((recPrev && recPrev.catalogUrl) || (existing && existing.catalogUrl) || '');
    tool.version = m.version || tool.version || v.extracted.version || '1.0.0';
    tool.author = m.author || tool.author || v.extracted.author || 'Community';
    tool.category = m.category || tool.category || v.extracted.category || 'CNC Utility';
    tool.description = m.description || tool.description || tool.title || v.extracted.description || '';
    tool.label = m.label || tool.label || tool.id;
    tool.icon = m.icon || tool.icon || v.extracted.icon || '';
    tool.code = String(code);

    const idx = NS.list.findIndex(t => t.id === tool.id);
    if (idx >= 0) NS.list[idx] = tool;
    else NS.list.push(tool);

    if (!o.preview) {
      disabledIds.delete(tool.id);
      saveDisabled();
      const now = new Date().toISOString();
      const recIdx = installedRecords.findIndex(r => r.id === tool.id);
      const record = {
        id: tool.id,
        name: m.name || tool.label || tool.id,
        label: tool.label,
        title: tool.title || '',
        version: tool.version,
        author: tool.author,
        category: tool.category,
        description: tool.description,
        icon: tool.icon,
        source: tool.source,
        sourceUrl: tool.sourceUrl,
        catalogUrl: tool.catalogUrl,
        code: String(code),
        installedAt: recIdx >= 0 ? installedRecords[recIdx].installedAt : now,
        updatedAt: now
      };
      if (recIdx >= 0) installedRecords[recIdx] = record;
      else installedRecords.push(record);
      saveInstalled();
      if (!o.silentSync && window.MiniKaryaCloud && window.MiniKaryaCloud.onExtensionSaved) {
        window.MiniKaryaCloud.onExtensionSaved(record);
      }
    }

    if (NS.api) {
      mountToolModalAndWire(tool);
      syncToolsRow();
    }
    notifyChange();
    return { ok: true, tool, warnings: v.warnings };
  };

  NS.setEnabled = (id, enabled) => {
    const key = String(id || '');
    const tool = NS.list.find(t => t.id === key);
    if (!tool) return false;
    if (enabled) disabledIds.delete(key);
    else {
      NS.close(key);
      disabledIds.add(key);
    }
    saveDisabled();
    syncToolsRow();
    notifyChange();
    if (window.MiniKaryaCloud && window.MiniKaryaCloud.onDisabledExtensionsChanged) {
      window.MiniKaryaCloud.onDisabledExtensionsChanged();
    }
    return true;
  };

  NS.uninstallExtension = (id) => {
    const key = String(id || '');
    const idx = NS.list.findIndex(t => t.id === key);
    if (idx < 0) return { ok: false, error: 'Extension not found.' };
    const tool = NS.list[idx];
    if (tool.builtIn) return { ok: false, error: 'Built-in tools cannot be uninstalled (disable instead).' };
    NS.close(key);
    const modal = modalOf(tool);
    if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
    const btn = document.getElementById('btn-' + key);
    if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
    NS.list.splice(idx, 1);
    disabledIds.delete(key);
    saveDisabled();
    installedRecords = installedRecords.filter(r => r.id !== key);
    saveInstalled();
    notifyChange();
    if (window.MiniKaryaCloud && window.MiniKaryaCloud.onExtensionDeleted) {
      window.MiniKaryaCloud.onExtensionDeleted(key);
    }
    return { ok: true };
  };

  NS.exportExtensions = () => installedRecords.map(r => Object.assign({}, r));

  NS.setDisabledList = (ids) => {
    disabledIds = new Set(Array.isArray(ids) ? ids.map(String) : []);
    saveDisabled();
    syncToolsRow();
    notifyChange();
  };

  NS.replaceSyncedExtensions = (records, opts) => {
    const o = opts || {};
    const incoming = Array.isArray(records) ? records.filter(r => r && r.id && r.code) : [];
    const incomingIds = new Set(incoming.map(r => String(r.id).toLowerCase()));
    if (o.pruneMissing) {
      for (const cur of [...installedRecords]) {
        if (!incomingIds.has(cur.id)) {
          const tool = NS.list.find(t => t.id === cur.id);
          if (tool && !tool.builtIn) {
            NS.close(cur.id);
            const m = modalOf(tool);
            if (m && m.parentNode) m.parentNode.removeChild(m);
            const b = document.getElementById('btn-' + cur.id);
            if (b && b.parentNode) b.parentNode.removeChild(b);
            NS.list = NS.list.filter(t => t.id !== cur.id);
          }
          installedRecords = installedRecords.filter(r => r.id !== cur.id);
        }
      }
      saveInstalled();
    }
    for (const r of incoming) {
      NS.installExtension({
        id: r.id,
        name: r.name || r.label || r.id,
        label: r.label || r.name || r.id,
        title: r.title || '',
        version: r.version || '1.0.0',
        author: r.author || 'Community',
        category: r.category || 'CNC Utility',
        description: r.description || '',
        icon: r.icon || '',
        source: r.source || 'local',
        sourceUrl: r.sourceUrl || '',
        catalogUrl: r.catalogUrl || ''
      }, r.code, { silentSync: true });
    }
    syncToolsRow();
    notifyChange();
  };

  NS.getCatalogState = () => {
    const recMap = new Map(installedRecords.map(r => [r.id, r]));
    return NS.list.map(t => {
      const rec = recMap.get(t.id);
      return {
        id: t.id,
        name: (rec && rec.name) || t.label || t.id,
        label: t.label || t.id,
        title: t.title || '',
        description: (rec && rec.description) || t.description || t.title || '',
        icon: sanitizeIconSvg((rec && rec.icon) || t.icon || ''),
        rawIcon: (rec && rec.icon) || t.icon || '',
        version: (rec && rec.version) || t.version || '1.0.0',
        author: (rec && rec.author) || t.author || (t.builtIn ? 'MiniKarya' : 'Community'),
        category: (rec && rec.category) || t.category || (t.builtIn ? 'Built-in' : 'CNC Utility'),
        source: t.builtIn ? 'builtin' : (t.source || 'local'),
        sourceUrl: (rec && rec.sourceUrl) || t.sourceUrl || '',
        catalogUrl: (rec && rec.catalogUrl) || t.catalogUrl || '',
        updatedAt: (rec && rec.updatedAt) || '',
        builtIn: !!t.builtIn,
        preview: !!t.preview,
        enabled: NS.isEnabled(t.id),
        code: (rec && rec.code) || t.code || ''
      };
    });
  };

  // Mount one stored extension record into the tool list (skips duplicates and
  // broken records; keeps the app bootable).
  function mountRecord(rec) {
    if (!rec || !rec.id || !rec.code) return false;
    if (NS.list.some(t => t.id === rec.id)) return false;
    try {
      const tool = runExtensionCode(rec.code);
      if (tool && tool.id && typeof tool.apply === 'function') {
        tool.builtIn = false;
        tool.preview = false;
        tool.source = rec.source || 'local';
        tool.sourceUrl = rec.sourceUrl || '';
        tool.catalogUrl = rec.catalogUrl || '';
        tool.version = rec.version || tool.version || '1.0.0';
        tool.author = rec.author || tool.author || 'Community';
        tool.category = rec.category || tool.category || 'CNC Utility';
        tool.description = rec.description || tool.description || tool.title || '';
        tool.label = rec.label || tool.label || tool.id;
        tool.icon = rec.icon || tool.icon || '';
        tool.code = rec.code;
        NS.list.push(tool);
        return true;
      }
    } catch (err) {
      /* keep broken saved record harmless so the app still boots */
    }
    return false;
  }

  function refreshFromIdb() {
    return extIdbGetAll().then((records) => {
      const fresh = records.filter(r => r && r.id && r.code);
      const existing = new Set(installedRecords.map(r => r.id));
      const add = fresh.filter(r => !existing.has(r.id));
      if (!add.length) return;
      for (const rec of add) {
        installedRecords.push(rec);
        mountRecord(rec);
      }
      for (const tool of NS.list) {
        if (!tool._lazy && !tool.builtIn && !tool._mounted) mountToolModalAndWire(tool);
      }
      syncToolsRow();
      notifyChange();
    }).catch(() => {});
  }

  // Load extensions saved on the server disk (extensions/saved/*.js) — loopback
  // only. This makes the disk copy a real safety net: after browser storage is
  // cleared, tools come back from disk automatically.
  function isLoopbackHost() {
    const h = String(typeof location !== 'undefined' && location.hostname || '').toLowerCase();
    if (h === 'localhost' || h === '[::1]' || h === '::1' || h === '127.0.0.1') return true;
    const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (m) {
      const a = +m[1], b = +m[2];
      if (a === 10) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
    }
    return false;
  }
  NS.loadSavedFromDisk = async () => {
    if (!isLoopbackHost()) return [];
    let list = [];
    try {
      // Dynamic API first (always reflects the live folder).
      const res = await fetch('api/extensions/saved', { cache: 'no-cache' });
      const j = await res.json().catch(() => ({}));
      list = (j && Array.isArray(j.saved)) ? j.saved : [];
      if (!list.length) {
        const mr = await fetch('extensions/saved/manifest.json', { cache: 'no-cache' })
          .then(r => r.json()).catch(() => null);
        const mlist = Array.isArray(mr) ? mr : (mr && Array.isArray(mr.saved) ? mr.saved : []);
        if (mlist.length) list = mlist;
      }
      if (!list.length) {
        const PROBE = ['bake-nomor', 'halftone-panel', 'mashrabiya', 'penrose-panel', 'perturbed-honeycomb', 'voronoi-panel'];
        for (const id of PROBE) {
          const ok = await fetch('extensions/saved/' + id + '.js', { method: 'HEAD' })
            .then(r => r.ok).catch(() => false);
          if (ok) list.push({ id, file: id + '.js', label: id });
        }
      }
    } catch (e) { return []; }
    let mounted = 0;
    const seen = new Set(installedRecords.map(r => r.id));
    for (const rec of list) {
      if (!rec || !rec.id || seen.has(rec.id)) continue;
      if (NS.list.some(t => t.id === rec.id)) continue;
      let code = rec.code || '';
      if (!code && rec.file) {
        try {
          code = await fetch('extensions/saved/' + encodeURIComponent(rec.file)).then(r => r.text());
        } catch (e) { code = ''; }
      }
      if (!code) continue;
      installedRecords.push({ id: rec.id, code, label: rec.label || '', source: 'saved', sourceUrl: '' });
      seen.add(rec.id);
      if (mountRecord(installedRecords[installedRecords.length - 1])) mounted++;
    }
    if (mounted) {
      saveInstalled();
      for (const tool of NS.list) if (!tool._mounted) mountToolModalAndWire(tool);
      syncToolsRow();
      notifyChange();
    }
    return list;
  };

  // Ensure a lazy built-in tool script + dependencies are loaded and its modal mounted.
  NS.ensureTool = async (id) => {
    let tool = NS.list.find(t => t.id === id);
    if (!tool) return null;
    if (tool._lazy && tool._lazyFile) {
      const deps = Array.isArray(tool._lazyDeps) ? tool._lazyDeps : [];
      if (window.MiniKaryaLoader) {
        await window.MiniKaryaLoader.ensure([...deps, tool._lazyFile]);
      }
      tool = NS.list.find(t => t.id === id);
    }
    // Preload boolean/clipper runtime for tools that call api.polyBoolOp/boolLoopsExact/clipperLib
    if (typeof window._msEnsureMod === 'function' && (id === 'textweld' || id === 'hinge' || id === 'wall' || (tool && !tool.builtIn))) {
      await window._msEnsureMod('app-boolean', 'boolean').catch(() => {});
    }
    if (tool && !tool._lazy && !tool._mounted) {
      mountToolModalAndWire(tool);
    }
    return tool && !tool._lazy ? tool : null;
  };

  // Preload built-in tools referenced by existing generated groups (e.g. finger watchers).
  NS.preloadForState = (st) => {
    if (!st || !st.entities || !window.MiniKaryaLoader) return;
    const needed = new Set();
    for (const e of Object.values(st.entities)) {
      if (e && e.gen && e.gen.kind) needed.add(String(e.gen.kind));
    }
    for (const kind of needed) {
      const t = NS.list.find(x => x.id === kind);
      if (t && t._lazy) NS.ensureTool(kind).catch(() => {});
    }
  };

  // Called once by app.js init(): registers lazy built-in stubs, loads saved
  // extensions, and populates enabled tool buttons into #tools-row without
  // injecting 14 hidden tool modals at startup.
  NS.mount = (api, host) => {
    NS.api = api;
    NS.host = host;
    loadStorageState();

    // Register lightweight lazy stubs for built-in generators not eagerly loaded
    // (only when the on-demand script loader is active in the browser).
    if (window.MiniKaryaLoader) {
      for (const meta of BUILTIN_CATALOG) {
        if (!NS.list.some(t => t.id === meta.id)) {
          NS.list.push({
            id: meta.id,
            label: meta.label,
            title: meta.title,
            version: meta.version,
            author: 'MiniKarya',
            category: meta.category,
            icon: meta.icon,
            builtIn: true,
            source: 'builtin',
            _lazy: true,
            _lazyFile: meta.file,
            _lazyDeps: meta.deps || []
          });
        }
      }
    }

    // Load persisted user/AI/marketplace extensions before mounting UI
    for (const rec of installedRecords) mountRecord(rec);

    // Only mount custom (non-built-in) extensions eagerly if they need watchers;
    // built-in tool modals mount lazily on first NS.open(id).
    for (const tool of NS.list) {
      if (!tool._lazy && !tool.builtIn && !tool._mounted) mountToolModalAndWire(tool);
    }
    syncToolsRow();
    notifyChange();
    // Defer IDB fallback and disk-saved extension scan until after first paint
    const runBg = () => {
      refreshFromIdb();
      NS.loadSavedFromDisk();
    };
    if (window.MiniKaryaLoader && window.MiniKaryaLoader.idle) window.MiniKaryaLoader.idle(runBg, 1200);
    else setTimeout(runBg, 250);
  };

  NS.open = (id, params) => {
    const tool = NS.list.find(t => t.id === id);
    if (!tool || !NS.api) return false;
    if (tool._lazy) {
      NS.ensureTool(id).then((loadedTool) => {
        if (loadedTool) NS.open(id, params);
      }).catch((err) => {
        console.warn('[minikarya] Failed to load tool ' + id + ':', err);
        if (NS.api && NS.api.toast) NS.api.toast('Failed to load tool: ' + (tool.label || id));
      });
      return true;
    }
    // Warm boolean engine in background for custom extensions that may call polyBoolOp on Apply
    if (!tool.builtIn && typeof window._msEnsureMod === 'function') {
      window._msEnsureMod('app-boolean', 'boolean').catch(() => {});
    }
    if (!tool._mounted) mountToolModalAndWire(tool);
    const modal = modalOf(tool);
    if (modal) modal.classList.remove('hidden');
    if (typeof tool.open === 'function') {
      if (tool.builtIn) tool.open(NS.api, params || null);
      else {
        try { tool.open(NS.api, params || null); } catch (err) {
          console.warn('[minikarya] Extension open error (' + tool.id + '):', err);
          if (NS.api && NS.api.toast) NS.api.toast((tool.label || tool.id) + ' open error: ' + String(err && err.message || err));
        }
      }
    }
    // Fresh toolbar opens (no explicit params) recall the last-used values;
    // reopening a generated group with gen.params keeps those params instead.
    if (!tool.builtIn && !params) restoreToolParams(tool);
    return true;
  };

  NS.close = (id) => {
    const tool = NS.list.find(t => t.id === id);
    const modal = tool && modalOf(tool);
    if (modal) modal.classList.add('hidden');
  };

  // Double clicking a generated group: app.js hands over its saved gen.
  NS.reopen = (gen) => {
    if (!gen || !gen.kind) return false;
    const tool = NS.list.find(t => t.id === gen.kind);
    if (!tool) {
      if (NS.api && NS.api.toast) {
        NS.api.toast('Tool "' + gen.kind + '" is not installed — open Extensions & Marketplace to install it');
      }
      return false;
    }
    if (!NS.isEnabled(tool.id)) {
      if (NS.api && NS.api.toast) {
        NS.api.toast('Tool "' + (tool.label || tool.id) + '" is disabled — enable it in Extensions');
      }
      return false;
    }
    NS.open(tool.id, gen.params || {});
    return true;
  };

  return NS;
})();

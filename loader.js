// MiniSketch on-demand classic script & bundle loader.
// Works identically over file://, localhost:8090, and hosted HTTP/HTTPS (no ES modules).
window.MiniSketchLoader = (() => {
  'use strict';

  const loaded = new Set();
  const inflight = new Map();

  // Detect scripts already present in the initial HTML so we never double-load.
  if (typeof document !== 'undefined') {
    for (const s of document.querySelectorAll('script[src]')) {
      const raw = s.getAttribute('src');
      if (raw) loaded.add(normalizePath(raw));
    }
  }

  function normalizePath(src) {
    return String(src || '').replace(/^\.\//, '').split('?')[0];
  }

  function load(src) {
    const key = normalizePath(src);
    if (!key) return Promise.resolve();
    if (loaded.has(key)) return Promise.resolve();
    if (inflight.has(key)) return inflight.get(key);

    const p = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = false;
      el.onload = () => {
        loaded.add(key);
        inflight.delete(key);
        resolve();
      };
      el.onerror = () => {
        inflight.delete(key);
        reject(new Error('Failed to load script: ' + src));
      };
      (document.head || document.body || document.documentElement).appendChild(el);
    });

    inflight.set(key, p);
    return p;
  }

  // Loads scripts in strict order (required when script B depends on script A).
  async function ensure(srcs) {
    const list = Array.isArray(srcs) ? srcs : [srcs];
    for (const s of list) {
      if (s) await load(s);
    }
  }

  // Named feature bundles loaded only when first needed.
  const BUNDLES = {
    modals: ['ui/modals.js'],
    help: ['help.js'],
    hershey: ['fonts/hershey-data.js', 'fonts/hershey.js'],
    trace: ['tools/imagetracer.js', 'tools/subpixel_trace.js', 'tools/trace.js'],
    clipper: ['tools/clipper.js'],
    nest: ['tools/clipper.js', 'tools/nest.js', 'tools/nest_io.js'],
    pathbool: ['tools/path-bool.js'],
    extensions: ['extensions/manager.js'],
    ai: ['ai/skills.js', 'ai/ui-strings.js', 'ai/prompt.js', 'ai/chat.js'],
    cloud: ['cloud/sync.js'],
    // Extracted app feature modules (loaded on first use):
    'app-cnc': ['app/cnc-cost.js'],
    'app-svg-import': ['app/svg-import.js'],
    'app-pdf-cdr': ['app/pdf-cdr-import.js'],
    'app-settings': ['app/settings-ui.js'],
    'app-nesting': ['tools/clipper.js', 'tools/nest.js', 'tools/nest_io.js', 'app/nesting-ui.js'],
    'app-boolean': ['tools/path-bool.js', 'tools/clipper.js', 'app/boolean-engine.js'],
    'app-image-trace': ['tools/imagetracer.js', 'tools/subpixel_trace.js', 'tools/trace.js', 'app/image-trace-ui.js'],
    'app-docs-help': ['app/docs-help.js'],
    'app-karyacnc': ['tools/clipper.js', 'tools/karyacnc-lib.js', 'app/karyacnc-cam.js']
  };

  function bundle(name) {
    const files = BUNDLES[name];
    if (!files) return Promise.reject(new Error('Unknown bundle: ' + name));
    return ensure(files);
  }

  function isLoaded(src) {
    return loaded.has(normalizePath(src));
  }

  function isBundleLoaded(name) {
    const files = BUNDLES[name];
    return !!(files && files.every(f => loaded.has(normalizePath(f))));
  }

  function idle(fn, timeout) {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      return window.requestIdleCallback(fn, { timeout: timeout || 1500 });
    }
    return setTimeout(fn, 180);
  }

  return {
    load,
    ensure,
    bundle,
    isLoaded,
    isBundleLoaded,
    idle,
    BUNDLES
  };
})();

// Lazy modal template registry & one-time DOM mounter.
// Keeps hidden dialogs out of index.html until first opened.
window.MiniSketchModals = (() => {
  'use strict';

  const templates = Object.create(null);
  const hooks = Object.create(null);
  const wired = new Set();

  function registerTemplates(map) {
    if (!map || typeof map !== 'object') return;
    for (const id of Object.keys(map)) {
      templates[id] = map[id];
    }
  }

  function runHooks(id, el) {
    if (wired.has(id)) return;
    wired.add(id);
    const list = hooks[id];
    if (!list) return;
    for (const fn of list) {
      try { fn(el); } catch (err) { console.warn('[modals] wire error for ' + id + ':', err); }
    }
  }

  function onMount(id, fn) {
    if (typeof fn !== 'function') return;
    const existing = typeof document !== 'undefined' && document.getElementById(id);
    if (existing) {
      if (wired.has(id)) {
        try { fn(existing); } catch (err) { console.warn('[modals] wire error for ' + id + ':', err); }
      } else {
        (hooks[id] = hooks[id] || []).push(fn);
        runHooks(id, existing);
      }
      return;
    }
    (hooks[id] = hooks[id] || []).push(fn);
  }

  function mount(id) {
    if (typeof document === 'undefined') return null;
    let el = document.getElementById(id);
    if (!el) {
      const html = templates[id];
      if (!html) return null;
      const tmp = document.createElement('div');
      tmp.innerHTML = html.trim();
      el = tmp.firstElementChild;
      if (!el) return null;
      const toast = document.getElementById('toast');
      if (toast && toast.parentNode) toast.parentNode.insertBefore(el, toast);
      else document.body.appendChild(el);
      if (window.MiniSketchI18n && typeof window.MiniSketchI18n.applyDom === 'function') {
        window.MiniSketchI18n.applyDom(el);
      }
    }
    runHooks(id, el);
    return el;
  }

  async function ensure(id) {
    if (typeof document !== 'undefined' && document.getElementById(id)) {
      return mount(id);
    }
    if (!templates[id] && window.MiniSketchLoader) {
      await window.MiniSketchLoader.bundle('modals');
    }
    return mount(id);
  }

  function has(id) {
    return !!templates[id] || !!(typeof document !== 'undefined' && document.getElementById(id));
  }

  return { registerTemplates, onMount, mount, ensure, has };
})();


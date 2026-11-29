// MiniSketch lazy feature module: docs-help
window.MiniSketchModules = window.MiniSketchModules || Object.create(null);
window.MiniSketchModules["docs-help"] = function init_docs_help(_H) {
  'use strict';
  const {
    setHelpLang, helpLang, KEYMAP
  } = _H;

  async function openHelpModal() {
    const modal = await _H.ensureModal('help-modal');
    if (!modal) return;
    if (window.MiniSketchLoader && !window.HELP_DATA) {
      try { await window.MiniSketchLoader.bundle('help'); } catch (err) { console.warn('[help] load failed:', err); }
    }
    if (typeof window.renderHelp === 'function') window.renderHelp();
    setHelpLang(helpLang());
    renderHelpKeyGrid();
    modal.classList.remove('hidden');
    const body = modal.querySelector('.help-body');
    if (body) body.scrollTop = 0;
  }

  // P0-1 (? panel): the key grid is rendered from KEYMAP — the same table as
  // the ribbon chips — so help can never go stale when a binding changes.
  // Help keeps its hand-written prose; only the key reference regenerates.
  function renderHelpKeyGrid() {
    const groups = [
      { title: { en: 'Tools', id: 'Alat' }, keys: ['Shift+B', 'B', '*', 'A', 'E', 'R', 'T', 'I', 'Shift+E', 'Ctrl+M'] },
      { title: { en: 'Dimensions', id: 'Dimensi' }, keys: ['D', 'Shift+D'] },
      { title: { en: 'Constraints', id: 'Constraint' }, keys: ['G', 'O', 'H', 'V', 'P', '[', 'Q', '.', 'M', 'F', 'J', '\\', 'Alt+T'] },
      { title: { en: 'Edit', id: 'Edit' }, keys: ['Z', 'N', 'Shift+L', 'Alt+W', 'Ctrl+J', 'Ctrl+K', 'Ctrl+Shift+M', 'Ctrl+G', 'Ctrl+U', 'Ctrl+L', 'Ctrl+Shift+L'] },
      { title: { en: 'Boolean', id: 'Boolean' }, keys: ['Ctrl++', 'Ctrl+-', 'Ctrl+0'] },
      { title: { en: 'View & solve', id: 'Tampilan' }, keys: ['#', '%', '3', 'F1', 'F2', 'F3', 'Alt+1', 'Alt+2', 'Alt+3', 'Shift+F', 'F9', '?', 'Shift+Z'] },
      { title: { en: 'Machine', id: 'Mesin' }, keys: ['Alt+Q', 'Alt+C'] },
      { title: { en: 'Frame', id: 'Bingkai' }, keys: ['Alt+R'] },
    ];
    const byKey = {};
    for (const k of KEYMAP) byKey[k.key] = k.label;
    const langOf = (pane) => (pane && pane.getAttribute('data-help-pane') === 'id') ? 'id' : 'en';
    for (const pane of document.querySelectorAll('[data-help-pane]')) {
      const lang = langOf(pane);
      // The live grid always lives at the end of the pane in its own slot —
      // no lookup of prose classes, so nothing to go stale when help.js edits
      // its sections.
      let slot = pane.querySelector('[data-key-grid]');
      if (!slot) {
        slot = document.createElement('div');
        slot.setAttribute('data-key-grid', '1');
        pane.appendChild(slot);
      }
      const html = groups.map(g => {
        const rows = g.keys
          .filter(k => byKey[k])
          .map(k => '<div class="help-key"><kbd>' + k.replace('Shift+', 'Shift+') + '</kbd><span>' + byKey[k] + '</span></div>')
          .join('');
        return rows ? '<div class="help-key-group"><div class="help-key-title">' +
          (lang === 'id' ? g.title.id : g.title.en) + ' · auto</div>' +
          '<div class="help-keys">' + rows + '</div></div>' : '';
      }).join('');
      slot.innerHTML = html;
    }
  }

  function closeHelpModal() {
    const modal = document.getElementById('help-modal');
    if (modal) modal.classList.add('hidden');
  }

  // ---- Dokumentasi lengkap (docs/index.html dalam iframe) ----------------
  // Buku panduan HTML per fitur di folder docs/. `page` boleh berupa nama
  // berkas ("draw.html") untuk langsung membuka satu topik; kosong = beranda.
  async function openDocsModal(page) {
    const modal = await _H.ensureModal('docs-modal');
    if (!modal) return;
    const frame = document.getElementById('docs-frame');
    if (frame) {
      const lang = helpLang();
      const raw = page ? 'docs/' + page : 'docs/index.html';
      const hashIdx = raw.indexOf('#');
      const base = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
      const hash = hashIdx >= 0 ? raw.slice(hashIdx) : '';
      const sep = base.indexOf('?') >= 0 ? '&' : '?';
      frame.src = base + sep + 'lang=' + encodeURIComponent(lang) + hash;
    }
    modal.classList.remove('hidden');
  }

  function closeDocsModal() {
    const modal = document.getElementById('docs-modal');
    if (modal) modal.classList.add('hidden');
  }
  function wireHelpModal() {
    const helpClose = document.getElementById('help-close');
    if (helpClose) helpClose.addEventListener('click', closeHelpModal);
    const helpOpenDocs = document.getElementById('help-open-docs');
    if (helpOpenDocs) helpOpenDocs.addEventListener('click', () => {
      closeHelpModal();
      openDocsModal();
    });
    const langBtns = document.querySelectorAll('#help-modal [data-help-lang]');
    for (const b of langBtns) {
      b.addEventListener('click', () => {
        if (typeof window._msApplyGuideLang === 'function') window._msApplyGuideLang(b.getAttribute('data-help-lang'));
      });
    }
  }
  function wireDocsModal() {
    const docsClose = document.getElementById('docs-close');
    if (docsClose) docsClose.addEventListener('click', closeDocsModal);
    const docsOpenTab = document.getElementById('docs-open-tab');
    if (docsOpenTab) docsOpenTab.addEventListener('click', () => window.open('docs/index.html', '_blank'));
  }
  if (window.MiniSketchModals) {
    window.MiniSketchModals.onMount('help-modal', wireHelpModal);
    window.MiniSketchModals.onMount('docs-modal', wireDocsModal);
  }

  return {
    openHelpModal,
    renderHelpKeyGrid,
    closeHelpModal,
    openDocsModal,
    closeDocsModal
  };
};

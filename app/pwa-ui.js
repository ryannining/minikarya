// MiniKarya PWA & Cross-OS Install + Connectivity Controller
// Manages:
//   1. Service Worker registration & non-blocking background update prompt
//   2. Header #btn-pwa-install (beforeinstallprompt on Chromium/Android/Desktop,
//      Share -> Add to Home Screen guide modal on iOS/iPadOS Safari, hidden in standalone)
//   3. Non-intrusive #offline-indicator connectivity badge
(() => {
  'use strict';

  const t = (key, fallback) =>
    (window.MiniKaryaI18n && typeof window.MiniKaryaI18n.t === 'function')
      ? window.MiniKaryaI18n.t(key, fallback)
      : fallback;

  let deferredPrompt = null;
  let swRegistration = null;
  let offlineDismissed = false;

  function isStandaloneMode() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator && window.navigator.standalone === true) return true;
    } catch (err) { /* ignore */ }
    return false;
  }

  function isIOSDevice() {
    try {
      const ua = (navigator.userAgent || '').toLowerCase();
      if (/iphone|ipad|ipod/.test(ua)) return true;
      // iPadOS 13+ desktop Safari UA reports MacIntel with touch points
      if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true;
    } catch (err) { /* ignore */ }
    return false;
  }

  function ensureIosGuideModal() {
    let modal = document.getElementById('pwa-ios-modal');
    if (modal) return modal;
    const tmp = document.createElement('div');
    tmp.innerHTML =
      '<div id="pwa-ios-modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="pwa-ios-title">' +
        '<div class="modal-box pwa-ios-box">' +
          '<h3 id="pwa-ios-title" data-i18n="pwa.iosTitle">Install on iPhone / iPad</h3>' +
          '<p class="pwa-ios-lead" data-i18n="pwa.iosLead">Add MiniKarya to your Home Screen for full-screen standalone launch and 100% offline CAD/CAM access.</p>' +
          '<ol class="pwa-ios-steps">' +
            '<li data-i18n="pwa.iosStep1">Tap the Share button in Safari toolbar.</li>' +
            '<li data-i18n="pwa.iosStep2">Scroll down and tap Add to Home Screen.</li>' +
            '<li data-i18n="pwa.iosStep3">Tap Add, then launch MiniKarya from your Home Screen.</li>' +
          '</ol>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn small primary" id="pwa-ios-close" data-i18n="dlg.close">Close</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    modal = tmp.firstElementChild;
    document.body.appendChild(modal);
    if (window.MiniKaryaI18n && typeof window.MiniKaryaI18n.applyDom === 'function') {
      window.MiniKaryaI18n.applyDom(modal);
    }
    const close = () => modal.classList.add('hidden');
    const closeBtn = modal.querySelector('#pwa-ios-close');
    if (closeBtn) closeBtn.addEventListener('click', close);
    modal.addEventListener('click', (ev) => {
      if (ev.target === modal) close();
    });
    return modal;
  }

  function updateInstallButtonVisibility() {
    const btn = document.getElementById('btn-pwa-install');
    if (!btn) return;
    const standalone = isStandaloneMode();
    if (standalone) {
      btn.classList.add('hidden');
      return;
    }
    const show = !!deferredPrompt || isIOSDevice();
    btn.classList.toggle('hidden', !show);
  }

  function wireInstallButton() {
    const btn = document.getElementById('btn-pwa-install');
    if (!btn) return;

    updateInstallButtonVisibility();

    btn.addEventListener('click', async () => {
      if (isStandaloneMode()) {
        updateInstallButtonVisibility();
        return;
      }
      if (deferredPrompt) {
        try {
          await deferredPrompt.prompt();
          const choice = await deferredPrompt.userChoice;
          if (choice && choice.outcome === 'accepted') {
            deferredPrompt = null;
          }
        } catch (err) { /* user cancelled or prompt unavailable */ }
        updateInstallButtonVisibility();
        return;
      }
      if (isIOSDevice()) {
        const modal = ensureIosGuideModal();
        if (window.MiniKaryaI18n && typeof window.MiniKaryaI18n.applyDom === 'function') {
          window.MiniKaryaI18n.applyDom(modal);
        }
        modal.classList.remove('hidden');
      }
    });

    window.addEventListener('beforeinstallprompt', (ev) => {
      ev.preventDefault();
      deferredPrompt = ev;
      updateInstallButtonVisibility();
    });

    window.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      updateInstallButtonVisibility();
    });

    if (window.matchMedia) {
      try {
        const mq = window.matchMedia('(display-mode: standalone)');
        if (mq && typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', updateInstallButtonVisibility);
        }
      } catch (err) { /* ignore */ }
    }
  }

  function syncOfflineIndicator() {
    const bar = document.getElementById('offline-indicator');
    if (!bar) return;
    const online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
    if (online) {
      offlineDismissed = false;
      bar.classList.add('hidden');
      return;
    }
    if (!offlineDismissed) {
      bar.classList.remove('hidden');
    }
  }

  function wireConnectivityIndicator() {
    const closeBtn = document.getElementById('offline-indicator-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        offlineDismissed = true;
        const bar = document.getElementById('offline-indicator');
        if (bar) bar.classList.add('hidden');
      });
    }
    window.addEventListener('online', syncOfflineIndicator);
    window.addEventListener('offline', () => {
      offlineDismissed = false;
      syncOfflineIndicator();
    });
    syncOfflineIndicator();
  }

  function showSwUpdateBar(worker) {
    let bar = document.getElementById('sw-update-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'sw-update-bar';
      bar.className = 'sw-update-bar';
      bar.setAttribute('role', 'status');
      bar.innerHTML =
        '<span data-i18n="pwa.updateReady">' + t('pwa.updateReady', 'App update ready') + '</span>' +
        '<button type="button" class="btn small primary" id="sw-update-reload" data-i18n="pwa.reload">' + t('pwa.reload', 'Reload') + '</button>' +
        '<button type="button" class="btn ghost icon sw-update-close" id="sw-update-dismiss" aria-label="Dismiss">&times;</button>';
      document.body.appendChild(bar);
      if (window.MiniKaryaI18n && typeof window.MiniKaryaI18n.applyDom === 'function') {
        window.MiniKaryaI18n.applyDom(bar);
      }
      const dismissBtn = bar.querySelector('#sw-update-dismiss');
      if (dismissBtn) dismissBtn.addEventListener('click', () => bar.classList.add('hidden'));
    }
    bar.classList.remove('hidden');
    const reloadBtn = bar.querySelector('#sw-update-reload');
    if (reloadBtn) {
      reloadBtn.onclick = () => {
        if (worker && worker.state === 'installed') {
          worker.postMessage({ type: 'SKIP_WAITING' });
          setTimeout(() => location.reload(), 300);
        } else {
          location.reload();
        }
      };
    }
  }

  function registerServiceWorker() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
    // Only register when served on secure origin or localhost/127.0.0.1
    const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (location.protocol !== 'https:' && !isLocal) return;

    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .then((reg) => {
          swRegistration = reg;
          if (reg.waiting && navigator.serviceWorker.controller) {
            showSwUpdateBar(reg.waiting);
          }
          reg.addEventListener('updatefound', () => {
            const nw = reg.installing;
            if (!nw) return;
            nw.addEventListener('statechange', () => {
              if (nw.state === 'installed' && navigator.serviceWorker.controller) {
                showSwUpdateBar(nw);
              }
            });
          });
        })
        .catch(() => { /* SW unsupported or blocked */ });
    });
  }

  function init() {
    wireInstallButton();
    wireConnectivityIndicator();
    registerServiceWorker();
    window.MiniKaryaPWA = {
      isStandalone: isStandaloneMode,
      isIOS: isIOSDevice,
      checkUpdate: () => swRegistration && swRegistration.update ? swRegistration.update() : Promise.resolve()
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

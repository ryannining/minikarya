'use strict';
// KaryaCNC CAM Pricing Estimator + removal of standalone MiniSketch Cost panel.
//
// Formula:
//   area (cm²)     = ((bbox.width + 2*margin) / 10) * ((bbox.height + 2*margin) / 10)
//   materialCost   = areaCm2 * matPerCm2
//   serviceCost    = (totalTimeSec / 60) * ratePerMin
//   totalCost      = materialCost + serviceCost

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');

const KaryaCNCLib = require(path.join(root, 'tools/karyacnc-lib.js'));

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  [' + extra + ']' : '')); }
};

console.log('karyacnc pricing: unit maths');
{
  const stats = { bbox: { width: 100, height: 50 }, totalTimeSec: 90 }; // 10x5 cm = 50 cm², 1.5 min
  const q = KaryaCNCLib.calculatePricing(stats, {
    pricing: { matPerCm2: 42, ratePerMin: 2000, matMarginMm: 0 }
  });
  check('areaCm2 = 50 cm²', Math.abs(q.areaCm2 - 50) < 1e-9, String(q.areaCm2));
  check('materialCost = 50 * 42 = 2100', Math.abs(q.materialCost - 2100) < 1e-9, String(q.materialCost));
  check('serviceCost = 1.5 * 2000 = 3000', Math.abs(q.serviceCost - 3000) < 1e-9, String(q.serviceCost));
  check('totalCost = material + service = 5100', Math.abs(q.totalCost - 5100) < 1e-9, String(q.totalCost));
  check('formatRupiah formats thousands with dots', KaryaCNCLib.formatRupiah(q.totalCost) === 'Rp 5.100', KaryaCNCLib.formatRupiah(q.totalCost));

  const qMargin = KaryaCNCLib.calculatePricing(stats, {
    pricing: { matPerCm2: 10, ratePerMin: 2000, matMarginMm: 5 }
  });
  // (100 + 10)mm * (50 + 10)mm = 11cm * 6cm = 66 cm²
  check('margin adds 2*margin per axis (66 cm²)', Math.abs(qMargin.areaCm2 - 66) < 1e-9, String(qMargin.areaCm2));

  const qEmpty = KaryaCNCLib.calculatePricing({ bbox: { width: 0, height: 0 }, totalTimeSec: 0 }, {
    pricing: { matPerCm2: 42, ratePerMin: 2000, matMarginMm: 10 }
  });
  check('empty geometry keeps area 0 even with margin', qEmpty.areaCm2 === 0 && qEmpty.totalCost === 0);
}

console.log('karyacnc pricing: presets & end-to-end generate');
{
  const allHavePricing = KaryaCNCLib.MATERIAL_PRESETS.every(
    pr => pr.patch && pr.patch.pricing && Number.isFinite(pr.patch.pricing.matPerCm2) && Number.isFinite(pr.patch.pricing.ratePerMin)
  );
  check('every MATERIAL_PRESETS entry carries pricing patch', allHavePricing);

  const job = {
    version: 1,
    paths: [
      { color: '#000000', closed: true, pts: [[0, 0], [100, 0], [100, 50], [0, 50], [0, 0]] },
      // Green guide larger than cut part — must NOT inflate billable bbox
      { color: '#00ff00', closed: true, pts: [[-50, -50], [200, -50], [200, 200], [-50, 200], [-50, -50]] }
    ]
  };
  const params = KaryaCNCLib.normalizeParams({
    machine: { mode: 'laser' },
    pricing: { matPerCm2: 42, ratePerMin: 2000, matMarginMm: 0 }
  });
  const res = KaryaCNCLib.generate(job, params);
  check('green guide excluded from billable cutBbox (100x50)',
    Math.abs(res.stats.cutBbox.width - 100) < 1e-6 && Math.abs(res.stats.cutBbox.height - 50) < 1e-6,
    JSON.stringify(res.stats.cutBbox));
  check('green stock still defines the job bbox (250x250)',
    Math.abs(res.stats.bbox.width - 250) < 1e-6 && Math.abs(res.stats.bbox.height - 250) < 1e-6,
    JSON.stringify(res.stats.bbox));
  const quote = KaryaCNCLib.calculatePricing(res.stats, params);
  check('end-to-end quote sums material + service',
    quote.materialCost === 2100 &&
    quote.serviceCost > 0 &&
    Math.abs(quote.totalCost - (quote.materialCost + quote.serviceCost)) < 1e-9,
    JSON.stringify(quote));
}

console.log('karyacnc pricing: live CAM UI update');
{
  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      value: '',
      textContent: '',
      innerHTML: '',
      checked: false,
      hidden: false,
      disabled: false,
      style: {},
      dataset: {},
      scrollTop: 0,
      clientHeight: 400,
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        toggle: (x, f) => (f === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : (f ? classes.add(x) : classes.delete(x))),
        contains: (x) => classes.has(x)
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent: (ev) => {
        const list = listeners.get(ev.type) || [];
        list.forEach(fn => fn({ type: ev.type, target: el, preventDefault: () => {} }));
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      focus: () => {}
    };
    return el;
  };

  const els = new Map();
  const trackIds = [
    'cam-price-area', 'cam-price-mat', 'cam-price-svc', 'cam-price-total',
    'cam-price-hint', 'cam-stats-inline', 'cam-empty', 'cam-warnings',
    'cam-paramsjson-text', 'cam-jobjson-text', 'cam-inspector',
    'cam-btn-inspector', 'cam-gcode-list', 'cam-gcode-scroll',
    'cam-gcode-spacer', 'cam-gcode-slice'
  ];
  trackIds.forEach(id => els.set(id, makeEl('div')));

  const paramInputs = [];
  const registerParamInput = (pathStr, val) => {
    const inp = makeEl('input');
    inp.setAttribute('data-param', pathStr);
    inp.setAttribute('data-num', '1');
    inp.setAttribute('data-min', '0');
    inp.setAttribute('data-max', '1000000');
    inp.value = String(val);
    paramInputs.push(inp);
    return inp;
  };
  const matInp = registerParamInput('pricing.matPerCm2', 42);
  const svcInp = registerParamInput('pricing.ratePerMin', 2000);
  const mrgInp = registerParamInput('pricing.matMarginMm', 0);

  const canvasEl = makeEl('canvas');
  canvasEl.width = 800; canvasEl.height = 500;
  canvasEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 500 });
  canvasEl.getContext = () => ({
    setTransform: () => {}, clearRect: () => {}, fillRect: () => {}, strokeRect: () => {},
    beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {}, fill: () => {},
    arc: () => {}, setLineDash: () => {}, fillText: () => {}, save: () => {}, restore: () => {},
    drawImage: () => {}
  });
  els.set('cam-canvas', canvasEl);

  const wsEl = makeEl('div');
  wsEl.querySelectorAll = (sel) => (sel === '[data-param]' ? paramInputs : []);
  wsEl.querySelector = () => null;
  els.set('cam-workspace', wsEl);

  const ctx = {
    window: {
      KaryaCNCLib,
      MiniSketchModules: {},
      location: { origin: 'http://127.0.0.1:8090', protocol: 'http:' },
      addEventListener: () => {}
    },
    document: {
      activeElement: null,
      getElementById: (id) => els.get(id) || null,
      createElement: (tag) => makeEl(tag),
      addEventListener: () => {},
      querySelectorAll: () => []
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    performance: { now: () => 0 },
    Event: function (t) { this.type = t; },
    Path2D: function () { this.moveTo = () => {}; this.lineTo = () => {}; },
    KaryaCNCLib,
    console, setTimeout, clearTimeout, Math, Number, String, Array, Object, Map, Set, JSON, Error, RegExp, Date
  };
  ctx.window.document = ctx.document;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'app/karyacnc-cam.js'), 'utf8'), ctx);
  const ctrl = ctx.window.MiniSketchModules['karyacnc-cam']({ toast: () => {} });
  ctrl.onActivate();

  const genCountBefore = (() => {
    const origGen = KaryaCNCLib.generate;
    let calls = 0;
    KaryaCNCLib.generate = function () { calls++; return origGen.apply(this, arguments); };
    ctrl.receiveJob({
      version: 1,
      paths: [{ color: '#000000', closed: true, pts: [[0, 0], [100, 0], [100, 50], [0, 50], [0, 0]] }]
    });
    const initialCalls = calls;
    const total1 = els.get('cam-price-total').textContent;
    matInp.value = '100';
    matInp.dispatchEvent({ type: 'input' });
    const total2 = els.get('cam-price-total').textContent;
    svcInp.value = '4000';
    svcInp.dispatchEvent({ type: 'input' });
    const total3 = els.get('cam-price-total').textContent;
    const inlineTxt = els.get('cam-stats-inline').textContent;
    KaryaCNCLib.generate = origGen;
    return { initialCalls, callsAfter: calls, total1, total2, total3, inlineTxt };
  })();

  check('changing pricing inputs updates total without regenerating G-code',
    genCountBefore.initialCalls === 1 && genCountBefore.callsAfter === 1,
    'calls=' + genCountBefore.initialCalls + '->' + genCountBefore.callsAfter);
  check('matPerCm2=100 increases total above initial',
    genCountBefore.total1 !== genCountBefore.total2 &&
    els.get('cam-price-mat').textContent === 'Rp 5.000',
    genCountBefore.total1 + ' -> ' + genCountBefore.total2 + ' (mat=' + els.get('cam-price-mat').textContent + ')');
  check('ratePerMin=4000 updates total again and displays Rp in inline stats',
    genCountBefore.total2 !== genCountBefore.total3 && /Rp /.test(genCountBefore.inlineTxt),
    genCountBefore.total3 + ' | ' + genCountBefore.inlineTxt);
}

console.log('minisketch standalone cost panel: removed');
{
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const modals = fs.readFileSync(path.join(root, 'ui/modals.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const cncCost = fs.readFileSync(path.join(root, 'app/cnc-cost.js'), 'utf8');
  check('index.html has no #qb-cost button', !/id="qb-cost"/.test(html));
  check('ui/modals.js has no cost-modal template', !/"cost-modal"/.test(modals));
  check('app.js has no costOpen / costBind / Alt+C', !/\bcostOpen\b|\bcostBind\b|\bCOST_KEY\b|Alt\+C/.test(app));
  check('app/cnc-cost.js has no standalone cost estimator', !/\bcostOpen\b|\bcostBind\b|cost-modal/.test(cncCost));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

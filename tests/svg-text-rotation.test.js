// Self-check: the CTM for transform="rotate(-90)" must yield a vertical dir.
// Run: node tests/svg-text-rotation.test.js
function matMul(m, n) {
  return [m[0]*n[0]+m[2]*n[1], m[1]*n[0]+m[3]*n[1],
          m[0]*n[2]+m[2]*n[3], m[1]*n[2]+m[3]*n[3],
          m[0]*n[4]+m[2]*n[5]+m[4], m[1]*n[4]+m[3]*n[5]+m[5]];
}
function parseTransformList(str) {
  let m = [1,0,0,1,0,0];
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g; let g;
  while ((g = re.exec(str))) {
    const name = g[1].toLowerCase();
    const nums = g[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let t = [1,0,0,1,0,0];
    if (name === 'translate') t = [1,0,0,1,nums[0],nums[1]||0];
    else if (name === 'rotate') { const a=nums[0]*Math.PI/180; t=[Math.cos(a),Math.sin(a),-Math.sin(a),Math.cos(a),0,0]; }
    m = matMul(m, t);
  }
  return m;
}
function dirFromCtm(m) {
  let ux = m[0], uy = m[1], vx = m[2], vy = m[3];
  const ul = Math.hypot(ux, uy) || 1, vl = Math.hypot(vx, vy) || 1;
  return { ux: ux/ul, uy: uy/ul, vx: vx/vl, vy: vy/vl };
}
const assert = require('assert');
const flat = dirFromCtm(parseTransformList('translate(500,500)'));
assert.strictEqual(flat.uy, 0, 'unrotated dir must be flat');
const vert = dirFromCtm(parseTransformList('translate(232,718) rotate(-90)'));
assert.ok(Math.abs(vert.ux) < 1e-9 && Math.abs(vert.uy + 1) < 1e-9,
  'rotate(-90) dir must be vertical, got ' + JSON.stringify(vert));
console.log('OK: rotate(-90) -> dir ' + JSON.stringify(vert));

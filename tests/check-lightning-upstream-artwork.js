'use strict';
// The repo's bolt artwork must be Niels747's own drawing (commit 0fe98cf), pixel for
// pixel, for the same random sequence. The original is vendored in tests/fixtures.
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const { installOffscreenCanvas } = require('./ic-canvas-stub');
const restore = installOffscreenCanvas();
const upstreamSrc = fs.readFileSync('tests/fixtures/niels747-lightningGenerator.js', 'utf8');
const repoSrc = fs.readFileSync('upstreamLightningGenerator.js', 'utf8');
function run(src, fnCall, seed) {
  let state = seed >>> 0;
  const math = Object.create(Math);
  math.random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  const ctx = { Math: math, OffscreenCanvas: global.OffscreenCanvas, postMessage() {}, onmessage: null };
  vm.createContext(ctx);
  vm.runInContext(src.replace(/^onmessage[\s\S]*?\n};\n/m, ''), ctx);
  const img = vm.runInContext(fnCall, ctx);
  return { data: Uint8ClampedArray.from(img.data), w: img.width, h: img.height };
}
let total = 0;
for (const seed of [1, 7, 12345, 98765]) {
  const up = run(upstreamSrc, 'generateLightningBolt(250, 500)', seed);
  const rep = run(repoSrc, 'generateUpstreamLightningBolt(250, 500, 1, 1)', seed);
  assert.equal(up.w, rep.w); assert.equal(up.h, rep.h);
  let diff = 0, lit = 0;
  for (let i = 0; i < up.data.length; i += 4) { if (up.data[i] > 0) lit++; if (up.data[i] !== rep.data[i] || up.data[i+3] !== rep.data[i+3]) diff++; }
  console.log(`seed ${seed}: lit pixels ${lit}, differing pixels ${diff}`);
  total += diff;
}
restore();
assert.equal(total, 0, 'repo artwork must match Niels747 upstream pixel for pixel');
console.log('Repo bolt artwork matches Niels747 upstream pixel for pixel');

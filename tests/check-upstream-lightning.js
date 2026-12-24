'use strict';
// The worker must actually ship the upstream canvas pixels for ordinary CG,
// with return coverage pre-thresholded in red and the raw leader in green.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const {installOffscreenCanvas} = require('./ic-canvas-stub.js');
const restore = installOffscreenCanvas();
const workerSource = fs.readFileSync('lightningGenerator.js','utf8');
const upstream = fs.readFileSync('upstreamLightningGenerator.js','utf8');
const sw = fs.readFileSync('sw.js','utf8');
assert.match(upstream, /0fe98cf10bc844a41e3c5cdb91b897dfe2080e5f/);
assert.match(sw, /'\.\/upstreamLightningGenerator\.js'/);
function context(seed) {
  let state = seed >>> 0;
  const math = Object.create(Math);
  math.random = () => {state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296;};
  const sandbox = {Math:math, Uint8Array, OffscreenCanvas:global.OffscreenCanvas};
  sandbox.importScripts = () => vm.runInContext(upstream, sandbox);
  sandbox.postMessage = data => {sandbox.result = data;};
  vm.createContext(sandbox);
  vm.runInContext(workerSource, sandbox);
  return sandbox;
}
for (const scale of [1, .5]) {
  const width=200, height=400;
  const expected = context(42);
  const original = expected.generateUpstreamLightningBolt(width, height, scale);
  const actual = context(42);
  actual.generateLightningBolt = () => { throw Error('legacy bolt must not be generated'); };
  actual.generateLightningNetwork = () => { throw Error('network must not be generated for a bolt'); };
  actual.onmessage({data:{width,height,logicalScale:scale}});
  const bytes = actual.result.data;
  assert.equal(bytes.length, width*height*2);
  let lit = 0;
  for(let i=0;i<width*height;i++) {
    const raw=original.data[i*4], alpha=original.data[i*4+3]/255;
    const trunk=Math.round(Math.max(raw - 255 * .95, 0) * 20 * alpha);
    assert.equal(bytes[i*2],trunk);
    assert.equal(bytes[i*2+1],raw > 255 * .95 ? trunk : Math.round(raw*alpha));
    if(bytes[i*2+1]) lit++;
  }
  assert(lit>height, 'original bolt was not drawn');
}
{
  // Canvas coverage belongs in both channels. A thin fork at 64/255 alpha must
  // not retain its full raw intensity, while a fully covered fork keeps it.
  const sandbox = context(1);
  sandbox.generateUpstreamLightningBolt = () => ({data:new Uint8ClampedArray([
    255,255,255,128, 108,108,108,64, 108,108,108,255, 255,255,255,0
  ])});
  sandbox.onmessage({data:{width:32,height:32}});
  assert.deepStrictEqual([...sandbox.result.data.slice(0,8)], [128,128, 0,27, 0,108, 0,0]);
}
restore();
console.log('Upstream raw leader and filtered-coverage worker packing passed at desktop and mobile scales');

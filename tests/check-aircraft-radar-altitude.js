'use strict';
// The aircraft reads the terrain under it asynchronously, so its samples are a
// frame or more old. Radar altitude must be measured from the cell they came
// from: measured from the current cell, the first frame of a climb into the next
// row read about 0 m, and every takeoff crashed about one cell above the runway.
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');

function block(opening) {
  const start = app.indexOf(opening);
  assert(start >= 0, opening + ' not found');
  let depth = 0;
  for (let i = app.indexOf('{', start); i < app.length; i++) {
    if (app[i] === '{') depth++;
    else if (app[i] === '}' && --depth === 0) return app.slice(start, i + 1);
  }
  throw new Error('unbalanced braces after ' + opening);
}
function line(start) {
  const i = app.indexOf(start);
  assert(i >= 0, start + ' not found');
  return app.slice(i, app.indexOf('\n', i));
}

// The app's sampler in a minimal class, with a fake GL whose fences signal by the next call.
const sampler = block('#updateAirSamples(Xpos, Ypos)');
const fields = ['#baseSample = new Float32Array(16)', '#waterSample = new Float32Array(4)', '#wallSample = new Int8Array(12)',
  '#aircraftSamplePbos = null', '#aircraftSampleSync = null', '#aircraftSampleReady = false',
  '#aircraftRequestCell = null', '#aircraftSampleCell = null'];
const gl = new Proxy({
  fenceSync : () => ({}), clientWaitSync : () => 1, ALREADY_SIGNALED : 1, CONDITION_SATISFIED : 2, WAIT_FAILED : 3,
  createBuffer : () => ({}), PIXEL_PACK_BUFFER : 4, getBufferSubData : () => {},
}, {get : (t, k) => k in t ? t[k] : () => {}});
const Probe = new Function('gl', 'gpuDownloadsDeferred', 'frameBuff_0', 'wallFrameBuff', 'sim_res_x',
  `return class { ${fields.join('; ')}; ${sampler}
     sample(x, y) { return this.#updateAirSamples(x, y); }
     get cell() { return this.#aircraftSampleCell; } };`)(gl, () => false, {}, {}, 100);

const probe = new Probe();
assert.strictEqual(probe.sample(10, 2), false, 'no data before the first fence signals');
assert.strictEqual(probe.sample(10, 3), true);
assert.deepStrictEqual(probe.cell, {x : 10, y : 2}, 'the samples are labelled with the cell they were read at');
probe.sample(10, 3);
assert.deepStrictEqual(probe.cell, {x : 10, y : 3}, 'then with the next request');

// The radar altitude lines from move(), for a plane that just climbed from row 2 into row 3.
const radar = new Function('sampled', 'Xpos', 'Ypos', 'fractX', 'fractY', 'wallTextureValues', 'sim_res_x', 'cellHeight', 'mod',
  [line('const sampleU ='), line('const sampleV ='), line('let radarAltL ='), line('let radarAltM ='),
   line('let radarAltR ='), 'return radarAltM;'].join('\n'));
const mod = (a, n) => ((a % n) + n) % n;
const flat = [5, 0, 1, 0, 5, 0, 1, 0, 5, 0, 1, 0]; // row 2: one cell above the surface
const agl = radar({x : 10, y : 2}, 10, 3, 0.5, 0.002, flat, 100, 40, mod);
assert(Math.abs(agl - 40.08) < 1e-9, 'just into the next row the plane is about one cell up, got ' + agl);
const fresh = radar({x : 10, y : 2}, 10, 2, 0.5, 0.25, flat, 100, 40, mod);
assert(Math.abs(fresh - 10) < 1e-9, 'a fresh sample reads as before, got ' + fresh);

// A new flight must not use samples left over from the last one.
assert(/this\.#aircraftSampleReady = false;/.test(block('enableAirplaneMode(autopilotEn)')), 'samples reset on entry');

console.log('PASS: aircraft radar altitude is measured from the sampled cell');

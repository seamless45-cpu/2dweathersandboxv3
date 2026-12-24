'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const app = fs.readFileSync('app.js', 'utf8');

// The cache is deliberately tested as executable code, not just as a source
// pattern: a null location must be cached too, and different programs must not
// share a name's location.
const cacheStart = app.indexOf('const uniformLocationCache');
const cacheEnd = app.indexOf('\nfunction clamp(', cacheStart);
assert(cacheStart >= 0 && cacheEnd > cacheStart);
const cacheCalls = [];
const cacheGL = {
  getUniformLocation(program, name) {
    cacheCalls.push([program, name]);
    return name === 'missing' ? null : { program, name };
  }
};
const cacheContext = vm.createContext({ gl : cacheGL });
vm.runInContext(app.slice(cacheStart, cacheEnd) + '\nthis.getUniformLoc = getUniformLoc;', cacheContext);
const programA = {}, programB = {};
const first = cacheContext.getUniformLoc(programA, 'resolution');
assert.strictEqual(cacheContext.getUniformLoc(programA, 'resolution'), first);
assert.strictEqual(cacheContext.getUniformLoc(programA, 'missing'), null);
assert.strictEqual(cacheContext.getUniformLoc(programA, 'missing'), null);
assert.notStrictEqual(cacheContext.getUniformLoc(programB, 'resolution'), first);
assert.strictEqual(cacheCalls.length, 3, 'only the first lookup per program/name reaches WebGL');
const mainScriptStart = app.indexOf('async function mainScript(');
assert(mainScriptStart >= 0);
assert(!app.slice(mainScriptStart).includes('gl.getUniformLocation('),
  'the frame loop and GUI paths use the cache, not raw driver lookups');

const factoryStart = app.indexOf('function createDropletFollowReadback(');
const factoryEnd = app.indexOf('\nfunction createHdrFBO()', factoryStart);
assert(factoryStart >= 0 && factoryEnd > factoryStart);
const factorySource = app.slice(factoryStart, factoryEnd);

function makeGL() {
  const calls = { copy : [], downloads : [], fences : 0, waits : 0, deletes : 0 };
  const gl = {
    COPY_READ_BUFFER : 1, COPY_WRITE_BUFFER : 2, STREAM_READ : 3,
    SYNC_GPU_COMMANDS_COMPLETE : 4, WAIT_FAILED : 5,
    ALREADY_SIGNALED : 6, CONDITION_SATISFIED : 7,
    status : 6,
    createBuffer() { return { buffer : true }; },
    bindBuffer() {},
    bufferData() {},
    copyBufferSubData(...args) { calls.copy.push(args); },
    fenceSync() { calls.fences++; return { fence : true }; },
    clientWaitSync() { calls.waits++; return this.status; },
    getBufferSubData(target, offset, destination, destinationOffset, length) {
      calls.downloads.push({ target, offset, destination, destinationOffset, length });
      for (let i = 0; i < length; i++) destination[destinationOffset + i] = offset / 4 + i + 1;
    },
    deleteSync() { calls.deletes++; },
    deleteBuffer() { calls.deletes++; }
  };
  return { gl, calls };
}

function makeReadback(gl) {
  const context = vm.createContext({ gl });
  vm.runInContext(factorySource + '\nthis.createDropletFollowReadback = createDropletFollowReadback;', context);
  return context.createDropletFollowReadback(gl, 5);
}

{
  const { gl, calls } = makeGL();
  const readback = makeReadback(gl);
  const source = { source : true };
  assert.strictEqual(readback.request(source, 2, 7), null);
  assert(readback.hasPending());
  assert.strictEqual(calls.copy.length, 1);
  assert.deepStrictEqual(calls.copy[0].slice(2), [40, 0, 20], 'only one five-float vertex is copied');
  assert.strictEqual(calls.downloads.length, 0, 'request does not synchronously download');

  assert.strictEqual(readback.poll(7, true), null);
  assert.strictEqual(calls.waits, 0, 'a busy GPU defers even the fence poll');
  assert.strictEqual(calls.downloads.length, 0);

  // A buffer reset invalidates an old snapshot instead of displaying data from
  // a different precipitation generation.
  assert.strictEqual(readback.poll(8, false), null);
  assert(!readback.hasPending());
  assert.strictEqual(calls.downloads.length, 0);

  readback.request(source, 1, 9);
  gl.status = gl.ALREADY_SIGNALED;
  const sample = readback.poll(9, false);
  assert(sample);
  assert.strictEqual(sample.droplet, 1);
  assert.strictEqual(sample.generation, 9);
  assert.strictEqual(calls.downloads.length, 1);
  assert.strictEqual(calls.downloads[0].target, gl.COPY_READ_BUFFER);
  assert.strictEqual(calls.downloads[0].length, 5);
  assert(!readback.hasPending());
}

{
  const { gl, calls } = makeGL();
  const readback = makeReadback(gl);
  readback.request({ source : true }, 0, 1);
  gl.status = gl.WAIT_FAILED;
  assert.strictEqual(readback.poll(1, false), null);
  assert(!readback.hasPending());
  const fallback = readback.request({ source : true }, 0, 2);
  assert(fallback, 'a failed fence falls back to the original synchronous read');
  assert.strictEqual(calls.downloads.at(-1).offset, 0);
}

{
  const { gl } = makeGL();
  gl.copyBufferSubData = null;
  gl.fenceSync = null;
  const readback = makeReadback(gl);
  const fallback = readback.request({ source : true }, 3, 1);
  assert(fallback, 'missing WebGL staging support preserves droplet following');
  assert.strictEqual(fallback.droplet, 3);
}

assert(!app.includes('function readDropletData('), 'the recurring blocking droplet reader is gone');
assert(app.includes('dropletFollowReadback.poll(precipitationBufferGeneration, gpuDownloadsDeferred())'));
assert(app.includes('applyDropletFollowSample(sample)'));
const queueSample = app.indexOf('gpuQueueBusy = gpuFrameFences.length > 0;');
const nextFrameHarvest = app.indexOf('pollDropletFollow();', queueSample);
const firstSubmittedDraw = app.indexOf('gl.drawArrays', queueSample);
assert(queueSample >= 0 && nextFrameHarvest > queueSample && firstSubmittedDraw > nextFrameHarvest,
  'the droplet download must be harvested before the next frame submits GPU work');
assert(app.includes('rainDrops = new Array(NUM_DROPLETS * 5);'));
assert.strictEqual((app.match(/gl\.bufferData\(gl\.ARRAY_BUFFER, initialPrecipitationData/g) || []).length, 2);

console.log('Uniform cache and asynchronous droplet readback checks passed');

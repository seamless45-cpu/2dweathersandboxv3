// A per-pass timer cannot see the cost of *changing* render targets, and on the
// tile-based GPUs phones have, each change stores the tiles and reloads them. The
// command counters exist so a report can put a number next to that work: draws,
// framebuffer binds, framebuffer switches, program switches, texture binds and
// downloads, per rendered frame. This check keeps the wrappers honest - they must
// forward every argument and every return value, count a switch only when the bound
// object actually changes, and stay off unless profiling was asked for.
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('app.js', 'utf8');
const factory = source.slice(source.indexOf('function createGpuCommandCounters('),
                             source.indexOf('// global framebuffers for measurements'));

function makeGl() {
  const seen = [];
  return {seen,
    drawArrays : function (m, f, c) { seen.push(['drawArrays', m, f, c]); return 'arrays'; },
    drawElements : function (m, c, t, o) { seen.push(['drawElements', m, c, t, o]); return 'elements'; },
    bindFramebuffer : function (t, fb) { seen.push(['bindFramebuffer', t, fb]); return 'fb'; },
    useProgram : function (p) { seen.push(['useProgram', p]); return 'program'; },
    bindTexture : function (t, x) { seen.push(['bindTexture', t, x]); return 'texture'; },
    readPixels : function (x, y, w, h, f, t, p) { seen.push(['readPixels', x, y, w, h, f, t, p]); return 'pixels'; },
    getBufferSubData : function (t, o, d, dOff, len) { seen.push(['getBufferSubData', t, o, d, dOff, len]); return 'data'; }};
}

// 1. Arguments and return values survive the wrapper.
const gl = makeGl();
const context = {Object};
vm.createContext(context);
vm.runInContext(factory, context);
const counters = context.createGpuCommandCounters(gl);
const buffer = new Uint8Array(8);
// Setup work happens before the draw loop; it must not enter the per-frame totals.
gl.drawArrays(4, 0, 4);
counters.beginFrame();
assert.equal(gl.drawArrays(4, 0, 4), 'arrays');
assert.equal(gl.drawElements(4, 6, 7, 8), 'elements');
assert.equal(gl.bindFramebuffer(1, 'a'), 'fb');
assert.equal(gl.useProgram('p'), 'program');
assert.equal(gl.bindTexture(9, 'tex'), 'texture');
assert.equal(gl.readPixels(0, 0, 1, 1, 2, 3, buffer), 'pixels');
assert.equal(gl.getBufferSubData(5, 6, buffer, 2, 1), 'data');
assert.deepEqual(gl.seen, [
  ['drawArrays', 4, 0, 4], // setup draw, excluded from the counters
  ['drawArrays', 4, 0, 4], ['drawElements', 4, 6, 7, 8], ['bindFramebuffer', 1, 'a'],
  ['useProgram', 'p'], ['bindTexture', 9, 'tex'], ['readPixels', 0, 0, 1, 1, 2, 3, buffer],
  ['getBufferSubData', 5, 6, buffer, 2, 1]]);

// 2. A switch is a change of the bound object, not a bind.
gl.bindFramebuffer(1, 'a');   // same target again: no switch
gl.bindFramebuffer(1, null);  // back to the canvas: a switch
gl.useProgram('p');           // unchanged: no switch
gl.useProgram('q');           // a switch
counters.frame();
const first = counters.report();
assert.equal(first.frames, 1);
assert.equal(first.perFrame.draws, 2);
assert.equal(first.perFrame.fboBinds, 3);
assert.equal(first.perFrame.fboSwitches, 2, 'a: 1, null after a: 2, the repeat is not a switch');
assert.equal(first.perFrame.programSwitches, 2);
assert.equal(first.perFrame.textureBinds, 1);
assert.equal(first.perFrame.readPixels, 1);
assert.equal(first.perFrame.bufferDownloads, 1);
assert.equal(first.total.draws, 2);

// 3. Counters are per frame; the second frame starts from zero and averages.
counters.beginFrame();
gl.drawArrays(4, 0, 4);
gl.bindFramebuffer(1, null);  // already bound: no switch
counters.frame();
const second = counters.report();
assert.equal(second.frames, 2);
assert.equal(second.total.draws, 3);
assert.equal(second.perFrame.draws, 1.5);
assert.equal(second.total.fboSwitches, 2, 'the switch is remembered across frames');
assert.equal(second.perFrame.readPixels, 0.5);

// 4. A context without a method is not a crash, and that counter stays zero.
const partial = {drawArrays : function () { return 1; }};
const partialCounters = context.createGpuCommandCounters(partial);
assert.equal(partial.drawArrays(4, 0, 4), 1);
partialCounters.frame();
assert.equal(partialCounters.report().perFrame.readPixels, 0);
assert.equal(partialCounters.report().perFrame.draws, 1);

// 5. Wiring: only with profiling on, once per rendered frame, and in the report.
assert.ok(/const gpuCommands = gpuProfilerEnabled \? createGpuCommandCounters\(gl\) : null;/.test(source),
          'the wrappers must be installed only while profiling is enabled');
assert.ok(/if \(gpuCommands\)\s*\n\s*gpuCommands\.beginFrame\(\);[\s\S]{0,250}gpuProfiler\.frame\(frameNum, strikeLikelyForProfiler\);/.test(source),
          'the counters must discard setup commands before starting the rendered-frame profiler');
assert.ok(/gpuProfiler\.finish\(\);\s*\n\s*if \(gpuCommands\)\s*\n\s*gpuCommands\.frame\(\);/.test(source),
          'the counters must close with the frame, in the same place the profiler does');
assert.ok(/gpuCommands: gpuCommands \? gpuCommands\.report\(\) : null,/.test(source),
          'the report must expose the command counts');

console.log('GPU command counters forward every call, count real target switches, and stay opt-in.');

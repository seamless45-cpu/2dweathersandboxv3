// The in-flight GPU frame window, and what a report has to say about where frames go.
//
// Background. A measured profile (2026-12-20, phone, 360x769 canvas, 400x300 grid, one
// simulation iteration per frame) showed 43.2 ms between *rendered* frames while the CPU
// spent 1.7 ms and the GPU 16.3 ms in each. About 27 ms per frame was therefore spent
// neither drawing nor waiting on a stage: the loop declined to render ticks that had
// been delivered to it. The only code that declines a delivered tick is this gate -
//
//     if (gpuFrameFences.length >= MAX_IN_FLIGHT_GPU_FRAMES) { ...skip...; return; }
//
// - and with a fixed limit of two it declines whenever the GPU pipeline is longer than
// two display intervals, which is precisely what a phone whose compositor shares the GPU
// does. So:
//
// 1. The window adapts. It starts at two (bounded backlog, low latency), widens one step
//    each time the gate has to skip for want of a fence, and narrows one step after every
//    full second in which it did not have to skip. The ceiling is four frames, so the
//    backlog stays bounded at ~67 ms on a 60 Hz display even in the worst case.
// 2. Fence status costs a synchronous round trip to the GPU process, so the sweep runs
//    on alternate animation-frame ticks while the queue is inside its window, and on
//    every tick once the queue has reached the window (that is the answer the gate needs).
// 3. The report now separates the two rates and names the gate, because "43 ms per frame"
//    alone could not be attributed: rafTicksPerSecond is what the browser delivered,
//    renderedFramesPerSecond what the app drew, gpuWindow.skipsPerSecond what this gate
//    declined, and frameRateCap what the cap allowed.
//
// Usage: node tests/check-gpu-frame-window.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (error) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (error && error.message ? error.message : error));
  }
}

function sliceBlock(source, opening) {
  const start = source.indexOf(opening);
  assert(start >= 0, opening + ' not found in app.js');
  let depth = 0, sawBrace = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') { depth++; sawBrace = true; }
    else if (source[i] === '}') {
      depth--;
      if (sawBrace && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('unbalanced braces after ' + opening);
}

/* ---------------------------------------------------------------- constants */

check('the window starts at two frames with a ceiling of four', () => {
  assert(/const MAX_IN_FLIGHT_GPU_FRAMES = 2;/.test(app), 'floor is not 2');
  assert(/const MAX_IN_FLIGHT_GPU_FRAMES_CEILING = 4;/.test(app), 'ceiling is not 4');
  assert(/let gpuFrameWindow = MAX_IN_FLIGHT_GPU_FRAMES;/.test(app),
    'the window must be seeded from the floor, not hard-coded again');
});

/* ------------------------------------------------------------- widen/narrow */

const widenSrc = sliceBlock(app, 'function widenGpuFrameWindow()');
const narrowSrc = sliceBlock(app, 'function narrowGpuFrameWindow()');

function makeWindowSandbox() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(
    'const MAX_IN_FLIGHT_GPU_FRAMES = 2;\n' +
    'const MAX_IN_FLIGHT_GPU_FRAMES_CEILING = 4;\n' +
    'let gpuFrameWindow = MAX_IN_FLIGHT_GPU_FRAMES;\n' +
    'let gpuFrameWindowSkips = 0;\n' +
    'let gpuFrameWindowSkipsTotal = 0;\n' +
    widenSrc + '\n' + narrowSrc + '\n' +
    'this.state = () => ({ window: gpuFrameWindow, skips: gpuFrameWindowSkips, total: gpuFrameWindowSkipsTotal });\n' +
    'this.widen = widenGpuFrameWindow;\n' +
    'this.narrow = narrowGpuFrameWindow;',
    sandbox);
  return sandbox;
}

check('a skip widens the window by one and counts itself', () => {
  const s = makeWindowSandbox();
  s.widen();
  assert.strictEqual(s.state().window, 3);
  assert.strictEqual(s.state().skips, 1);
  assert.strictEqual(s.state().total, 1);
  s.widen();
  assert.strictEqual(s.state().window, 4);
  assert.strictEqual(s.state().skips, 2);
  assert.strictEqual(s.state().total, 2);
});

check('widening stops at the ceiling (backlog stays bounded)', () => {
  const s = makeWindowSandbox();
  for (let i = 0; i < 12; i++)
    s.widen();
  assert.strictEqual(s.state().window, 4, 'window escaped its ceiling');
  assert.strictEqual(s.state().total, 12, 'skips must still be counted at the ceiling');
});

check('a quiet second narrows the window by one, never below the floor', () => {
  const s = makeWindowSandbox();
  s.widen(); s.widen();
  assert.strictEqual(s.state().window, 4);
  s.narrow();
  assert.strictEqual(s.state().window, 3);
  s.narrow();
  assert.strictEqual(s.state().window, 2);
  s.narrow();
  assert.strictEqual(s.state().window, 2, 'window fell below the floor');
});

check('widening is immediate but recovery is one step per quiet second', () => {
  const s = makeWindowSandbox();
  s.widen(); s.widen();          // two skips -> ceiling in one second
  s.narrow();                    // first quiet second
  assert.strictEqual(s.state().window, 3);
  assert.strictEqual(s.state().skips, 2, 'the widening must not clear the second counter');
});

/* ------------------------------------------------------------ gate wiring */

check('the gate compares the queue against the adaptive window, not the constant', () => {
  const gate = sliceBlock(app, 'if (gpuFrameFences.length >= gpuFrameWindow) {');
  assert(/widenGpuFrameWindow\(\)/.test(gate),
    'a gated frame must widen the window, or the next tick is lost to the same backlog');
  assert(/pollPendingGpuReadbacks\(\)/.test(gate),
    'readbacks must still be polled on a gated frame');
  assert(/return;/.test(gate));
  assert(!/gpuFrameFences\.length >= MAX_IN_FLIGHT_GPU_FRAMES\b/.test(app),
    'the fixed constant must not still gate frames anywhere');
});

check('fence status is only asked for on alternate ticks, or when at the window', () => {
  assert(/gpuFrameFences\.length > 0 && \(rafTickCount % 2 === 0 \|\| gpuFrameFences\.length >= gpuFrameWindow\)/.test(app),
    'the fence sweep lost its every-other-tick guard');
});

check('the sweep still deletes satisfied fences and recovers from WAIT_FAILED', () => {
  const start = app.indexOf('if (gpuFrameFences.length > 0 && (rafTickCount % 2 === 0');
  const block = app.slice(start, app.indexOf('pollWeatherBalloonReadback();', start));
  assert(/gl\.deleteSync\(gpuFrameFences\.shift\(\)\)/.test(block), 'satisfied fences must be deleted');
  assert(/else if \(status === gl\.WAIT_FAILED\)\s*\{\s*clearGpuFrameFences\(\);/.test(block),
    'WAIT_FAILED must still clear the fence list');
});

check('the sweep drains every signalled fence, not just the oldest', () => {
  // A fence left in the list because only one was tested would hold the queue at the
  // window and cost a frame that had already finished.
  const start = app.indexOf('if (gpuFrameFences.length > 0 && (rafTickCount % 2 === 0');
  const block = app.slice(start, app.indexOf('pollWeatherBalloonReadback();', start));
  assert(/while \(gpuFrameFences\.length > 0\)/.test(block),
    'the drain must loop until a fence is not ready');
});

check('narrowing happens only after a second without a skip, and the count is kept for the report', () => {
  const calc = sliceBlock(app, 'function calcFps()');
  assert(/if \(gpuFrameWindowSkips === 0\)\s*\n\s*narrowGpuFrameWindow\(\);/.test(calc),
    'a skip-free second must narrow the window');
  assert(/gpuWindowSkipsLastSecond = gpuFrameWindowSkips;/.test(calc),
    'the per-second skip count must survive for the report');
  assert(/gpuFrameWindowSkips = 0;/.test(calc), 'the per-second counter must be reset');
});

/* -------------------------------------------------------------- the report */

check('the report carries both rates, the cap and the window state', () => {
  const report = app.slice(app.indexOf('frameRateCap:'), app.indexOf('gpuWindow:', app.indexOf('frameRateCap:')));
  assert(/frameRateCap: guiControls\.maxFrameRate/.test(report), 'frameRateCap missing');
  assert(/animationFrameCeiling/.test(report), 'animationFrameCeiling missing');
  assert(/rafTicksPerSecond/.test(report), 'rafTicksPerSecond missing');
  assert(/renderedFramesPerSecond: FPS/.test(report), 'renderedFramesPerSecond missing');
  const window = app.slice(app.indexOf('gpuWindow:'), app.indexOf('gpuWindow:') + 260);
  assert(/skipsPerSecond : gpuWindowSkipsLastSecond/.test(window), 'skipsPerSecond missing');
  assert(/skipsTotal : gpuFrameWindowSkipsTotal/.test(window), 'skipsTotal missing');
  assert(/limit : gpuFrameWindow/.test(window), 'limit missing');
});

check('delivered animation-frame ticks are counted where they arrive', () => {
  const loopStart = app.indexOf('function draw(frameTimestamp)');
  const loop = app.slice(loopStart, app.indexOf('pollWeatherBalloonReadback();', loopStart));
  const rafAt = loop.indexOf('requestAnimationFrame(draw);');
  const tickAt = loop.indexOf('rafTickCount++;');
  assert(rafAt >= 0 && tickAt > rafAt,
    'the tick counter must be incremented on every animation frame, right after re-queueing');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

// Per-frame GPU round trips and the always-on frame-drop readout.
//
// Two things live here, both about the same complaint ("constant lag spikes", on a
// device nobody in this environment can profile):
//
// 1. The probe budget. Every WebGL query/fence status is answered *synchronously*
//    through the GPU process. A frame used to ask for three or four of them (lightning
//    activity, precipitation feedback, bloom brightness, and the lightning event gate)
//    whether or not the answer was needed that frame. Each round trip can stall for
//    milliseconds exactly when the GPU is busy - which is every frame of a storm - so
//    the asks are spread over a four-frame cycle: at most one per rendered frame. All
//    of these results latch and are consumed on a later frame anyway, so spreading
//    them changes nothing except how many times per frame the CPU waits on the GPU
//    process.
//
//    Round 13 kept that cycle and added one exception, because "consumed on a later
//    frame" turned out to be the bug for two of them: the coverage resolve and the
//    bloom glow started up to three frames after the bolt did. A frame whose fence
//    list is empty has nothing in flight, so its pending answer is ready by definition
//    and collecting it waits for nothing; those two - and only those two - are read on
//    such a frame as well as on their slot. A frame that is behind the GPU gains no
//    round trip.
//
// 2. The frame-interval ring behind the Current Performance panel. The profiler's drop
//    summary only exists with ?gpuProfile=1, which is no help to someone reporting
//    spikes from a normal session, so the panel now reports how many of the last 60
//    rendered frames were more than 2x the median and what the worst one was.
//
// Usage: node tests/check-gpu-probe-budget.js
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

/* ------------------------------------------------------------ probe budget */

const probeConsts = app.match(/const GPU_PROBE_SLOTS = \d+;/);
assert(probeConsts, 'GPU_PROBE_SLOTS is missing from app.js');
const probeDueSrc = sliceBlock(app, 'function gpuProbeDue(slot)');

function makeProbeSandbox() {
  const sandbox = { frameNum: 0 };
  vm.createContext(sandbox);
  vm.runInContext(probeConsts[0] + '\n' + probeDueSrc + '\nthis.gpuProbeDue = gpuProbeDue;', sandbox);
  return sandbox;
}

check('exactly one GPU probe slot is due per rendered frame', () => {
  const box = makeProbeSandbox();
  const slots = Number(probeConsts[0].match(/= (\d+);/)[1]);
  for (let frame = 0; frame < slots * 3; frame++) {
    box.frameNum = frame;
    let due = 0;
    for (let slot = 0; slot < slots; slot++)
      if (box.gpuProbeDue(slot)) due++;
    assert.strictEqual(due, 1, 'frame ' + frame + ' had ' + due + ' due probe slots');
  }
});

check('the cycle covers every slot once, in order, and repeats', () => {
  const box = makeProbeSandbox();
  const seen = [];
  for (let frame = 0; frame < 8; frame++) {
    box.frameNum = frame;
    for (let slot = 0; slot < 4; slot++)
      if (box.gpuProbeDue(slot)) seen.push(slot);
  }
  assert.deepStrictEqual(seen, [0, 1, 2, 3, 0, 1, 2, 3]);
});

check('every per-frame query-status read is behind its own probe slot', () => {
  // The three latent predicates and the lightning event gate each used to ask the GPU
  // process on every frame.
  // Round 13: the two answers that decide an expensive pass (lightning activity -> the
  // coverage attachments and a forced pyramid; bloom brightness -> the pyramid itself) are
  // also read on any frame whose GPU queue has drained, because such a frame has nothing to
  // wait for. Everything else stays on the cycle alone.
  assert(/lightActQueryPending && \(gpuProbeDue\(1\) \|\| gpuQueueDrained\) &&\s*gl\.getQueryParameter\(lightActQuery/.test(app),
    'the lightning-activity predicate must be polled on slot 1, and early only on a drained queue');
  assert(/precipQueryPending && gpuProbeDue\(2\) && gl\.getQueryParameter\(precipQuery/.test(app),
    'the precipitation-feedback predicate must stay on slot 2 alone');
  assert(/bloomQueryPending && \(gpuProbeDue\(3\) \|\| gpuQueueDrained\) &&\s*gl\.getQueryParameter\(bloomQuery/.test(app),
    'the bloom predicate must be polled on slot 3, and early only on a drained queue');
  assert(/gpuProbeDue\(0\)\);/.test(app), 'the lightning event gate must be polled on slot 0');
  assert(/const gpuQueueDrained = !gpuQueueBusy;/.test(app),
    'the exception has to be the fence-list state, not a guess');
});

check('the lightning event gate only asks the GPU when the caller allows it', () => {
  const src = sliceBlock(app, 'function createLightningEventGate(gl, program, framebuffer, vao)');
  assert(/poll\(currentGeneration, due, probe = true\)/.test(src),
    'poll() must take a probe switch that defaults to on');
  assert(/if \(query && probe && gl\.getQueryParameter\(query, gl\.QUERY_RESULT_AVAILABLE\)\)/.test(src),
    'the query-status read must be skipped when the caller says this frame is not its slot');
  assert(/if \(found\) ready = true;/.test(src),
    'a hit must stay latched, so asking a frame later loses nothing');
});

check('no other per-frame path asks the GPU process for a status every frame', () => {
  // Call sites outside the probe cycle are pending-only (they return before touching GL
  // when nothing is in flight), so the count of unconditional ones must stay at zero.
  const unconditional = (app.match(/if \((?!.*gpuProbeDue)[^)]*QueryPending && gl\.getQueryParameter\(/g) || []);
  assert.strictEqual(unconditional.length, 0,
    'found a per-frame query poll without a probe slot: ' + unconditional.join(' | '));
});

/* ------------------------------------------------- frame interval readout */

const ringConsts = app.match(/const FRAME_INTERVAL_SAMPLES = \d+;\nconst FRAME_INTERVAL_IGNORE_MS = \d+;/);
assert(ringConsts, 'the frame-interval ring constants are missing from app.js');
const ringSrc = ringConsts[0] + '\n' +
  'const frameIntervals = new Float64Array(FRAME_INTERVAL_SAMPLES);\n' +
  'let frameIntervalCount = 0;\nlet frameIntervalNext = 0;\nlet previousFrameTimestamp = -1;\n' +
  sliceBlock(app, 'function recordFrameInterval(frameTimestamp)') + '\n' +
  sliceBlock(app, 'function summariseFrameIntervals()') + '\n' +
  'this.recordFrameInterval = recordFrameInterval;\n' +
  'this.summariseFrameIntervals = summariseFrameIntervals;\n' +
  'this.ringState = () => ({count : frameIntervalCount, next : frameIntervalNext});';

function makeRing() {
  const sandbox = { Float64Array, Number, Math };
  vm.createContext(sandbox);
  vm.runInContext(ringSrc, sandbox);
  return sandbox;
}

// Feed `intervals` (ms) as a sequence of animation-frame timestamps.
function feed(sandbox, intervals, startAt = 0) {
  let t = startAt;
  sandbox.recordFrameInterval(t);
  for (const ms of intervals) {
    t += ms;
    sandbox.recordFrameInterval(t);
  }
  return t;
}

check('the first frame only starts the clock: it is not an interval', () => {
  const box = makeRing();
  box.recordFrameInterval(1234);
  assert.strictEqual(box.ringState().count, 0);
  assert.strictEqual(box.summariseFrameIntervals(), null);
});

check('a steady frame rate reports a median and no slow frames', () => {
  const box = makeRing();
  feed(box, new Array(30).fill(16.6667));
  const summary = box.summariseFrameIntervals();
  assert(Math.abs(summary.medianMs - 16.6667) < 0.01, 'median ' + summary.medianMs);
  assert.strictEqual(summary.over2x, 0);
  assert.strictEqual(summary.over3x, 0);
  assert(Math.abs(summary.worstMs - 16.6667) < 0.01);
});

check('one 40 ms frame in a 16.7 ms run counts as slow but not as a 3x spike', () => {
  const box = makeRing();
  feed(box, [...new Array(40).fill(16.6667), 40, ...new Array(19).fill(16.6667)]);
  const summary = box.summariseFrameIntervals();
  assert.strictEqual(summary.over2x, 1, 'expected exactly one frame over 2x the median');
  assert.strictEqual(summary.over3x, 0, '40 ms is not over 3x a 16.7 ms median');
  assert(Math.round(summary.worstMs), 40);
});

check('a run of 60 ms frames is reported as 3x spikes, not as a single hitch', () => {
  const box = makeRing();
  feed(box, [...new Array(20).fill(16.6667), ...new Array(10).fill(60), ...new Array(20).fill(16.6667)]);
  const summary = box.summariseFrameIntervals();
  assert.strictEqual(summary.over3x, 10, 'expected ten 3x frames, got ' + summary.over3x);
  assert(summary.over2x >= 10);
});

check('the ring keeps the last 60 frames, not the first 60', () => {
  const box = makeRing();
  feed(box, [...new Array(40).fill(100), ...new Array(60).fill(10)]);
  const summary = box.summariseFrameIntervals();
  assert.strictEqual(summary.samples, 60, 'the window must stay at 60 samples');
  assert(Math.abs(summary.medianMs - 10) < 0.001, 'the window must hold the newest frames, median ' + summary.medianMs);
  assert(Math.abs(summary.worstMs - 10) < 0.001, 'the old 100 ms frames must have left the window');
  assert.strictEqual(summary.over2x, 0);
});

check('a tab switch or debugger pause is not recorded as a spike', () => {
  const box = makeRing();
  feed(box, [...new Array(5).fill(16.6667), 5000, ...new Array(3).fill(16.6667)]);
  assert.strictEqual(box.ringState().count, 8, 'only the eight real frames may enter the ring');
  assert(Math.abs(box.summariseFrameIntervals().worstMs - 16.6667) < 0.001,
    'the 5 s gap must not become the worst frame');
});

check('fewer than four samples reports nothing rather than a bogus median', () => {
  const box = makeRing();
  feed(box, [16, 16, 16]);
  assert.strictEqual(box.summariseFrameIntervals(), null);
});

check('recording happens where a frame actually renders, not on a timer', () => {
  const drawSrc = sliceBlock(app, 'function draw(frameTimestamp)');
  assert(/recordFrameInterval\(frameTimestamp\);/.test(drawSrc),
    'draw() must record the interval of a frame it is about to render');
  const calcFpsSrc = sliceBlock(app, 'function calcFps()');
  assert(!/recordFrameInterval/.test(calcFpsSrc),
    'the one-second timer must not record frame intervals');
});

check('the Current Performance panel shows the spike count and the worst frame', () => {
  assert(/slowFrames: '--',/.test(app), 'the readout needs a slot');
  assert(/slowFrames: 'Slow Frames \(60\)',/.test(app), 'and a label that says what the window is');
  assert(/frameDropSummary\.over2x \+ ' slow \/ ' \+ Math\.round\(frameDropSummary\.worstMs\) \+ ' ms worst'/.test(app),
    'the readout must report the over-2x count and the worst interval');
  assert(/currentPerformanceReadoutControllers\.slowFrames\.domElement\.closest\('li'\)\.dataset\.level/.test(app),
    'the row must be colour-coded, so a spike pattern is visible without reading numbers');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

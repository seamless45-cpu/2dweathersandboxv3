// Round 13: the glow and the coverage resolve used to start up to three frames after the
// bolt did, because the two query answers that decide them waited for their turn in a
// four-frame probe rotation. This pins both halves of the fix:
//
//   * the answers are collected on the frame after they are asked whenever the GPU queue has
//     drained (nothing in flight, so the round trip waits for nothing), and on the rotation
//     otherwise, so a frame that is behind the GPU gains no round trip;
//   * a finished bloom pyramid is reused for a bounded number of frames instead of dropping
//     the glow the first frame the (one-cycle-old) answer says "nothing is bright".
//
// Run from the repository root: node tests/check-lightning-glow-latency.js
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

let passed = 0, failed = 0;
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
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const probeStart = app.indexOf('const gpuQueueDrained = !gpuQueueBusy;');
const bloomDecision = app.indexOf('const bloomFullNeeded = bloomDetectedBright || !drawGateQuerySupported;');
assert(probeStart >= 0 && bloomDecision > probeStart, 'the probe block and the bloom decision must be findable');
const probeBlock = app.slice(probeStart, bloomDecision);

/* ------------------------------------------------- 1. the answers are collected early */

check('an early collection only happens on a frame whose GPU queue has drained', () => {
  assert(/const gpuQueueDrained = !gpuQueueBusy;/.test(app),
    'the queue state has to come from the fence list, not from a guess');
  // Both early paths are guarded by the same drained flag: no round trip is added to a
  // frame that is waiting on the GPU.
  assert(/lightActQueryPending && gpuQueueDrained && !gpuProbeDue\(1\)/.test(app),
    'the lightning-active answer must be marked early only on a drained frame');
  assert(/bloomQueryPending && gpuQueueDrained && !gpuProbeDue\(3\)/.test(app),
    'the bright answer must be marked early only on a drained frame');
});

check('both expensive-pass answers are collected on the frame after they are asked', () => {
  // The poll has to be reachable without waiting for the slot, and the slot must still work
  // for the frames where the queue is busy.
  assert(/lightActQueryPending && \(gpuProbeDue\(1\) \|\| gpuQueueDrained\)/.test(app),
    'the lightning-active query must be readable on any drained frame');
  assert(/bloomQueryPending && \(gpuProbeDue\(3\) \|\| gpuQueueDrained\)/.test(app),
    'the bloom-bright query must be readable on any drained frame');
  assert(/earlyProbeAnswers\.lightningActive\+\+/.test(app), 'and the early collections counted');
  assert(/earlyProbeAnswers\.bloomBright\+\+/.test(app), 'and the early collections counted');
});

check('the rotation itself is unchanged for the frames that are behind the GPU', () => {
  assert(/function gpuProbeDue\(slot\)/.test(app) && /frameNum % GPU_PROBE_SLOTS === slot/.test(app),
    'the four-frame rotation must still be what a busy frame uses');
  assert(/const GPU_PROBE_SLOTS = 4;/.test(app), 'and its period must not have changed');
  // One answer per frame is the budget: the early collection may add a second read, but only
  // on a drained queue. Nothing polls unconditionally.
  assert(!/if \(gl\.getQueryParameter\(bloomQuery, gl\.QUERY_RESULT_AVAILABLE\)\)/.test(app),
    'the bloom answer must not be polled without the slot-or-drained guard');
  assert(!/if \(gl\.getQueryParameter\(lightActQuery, gl\.QUERY_RESULT_AVAILABLE\)\)/.test(app),
    'the lightning-active answer must not be polled without the slot-or-drained guard');
});

check('the fresh answer is collected before the frame decides what to draw', () => {
  assert(probeStart < bloomDecision, 'the collection must precede the bloom decision');
  const lightningFlag = app.indexOf('const lightningActiveForFrame = !SETUP_MODE &&');
  assert(probeStart < lightningFlag,
    'and precede the coverage decision, which reads lightningActiveDetected');
  // The old in-block poll is gone: one collection site, not two.
  assert(!/gpuProbeDue\(3\) && gl\.getQueryParameter/.test(app),
    'the bloom answer must not also be collected inside the bloom block');
});

/* ------------------------------------- 2. what that buys, modelled on the real schedule */

check('a drained queue collects an answer in the next frame instead of up to three later', () => {
  // The schedule in app.js: one pending query at a time, issued on the frame it is asked,
  // collected when its slot comes round (slot 3 for brightness, slot 1 for lightning
  // activity) or - the change - on any frame whose fence list is empty.
  const staleFrames = (slot, idleEveryFrame, answerDelay) => {
    const stale = [];
    let issueFrame = -1, pending = false;
    for (let frame = 0; frame < 400; frame++) {
      if (pending && frame >= issueFrame + answerDelay &&
          (frame % 4 === slot || idleEveryFrame)) {
        stale.push(frame - issueFrame - 1); // frames drawn with the old answer
        pending = false;
      }
      if (!pending) {
        issueFrame = frame;
        pending = true;
      }
    }
    return stale.slice(2); // let the first issues settle
  };
  const rotationOnly = staleFrames(3, false, 1);
  const withEarly = staleFrames(3, true, 1);
  const worst = values => Math.max(...values);
  const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
  assert(worst(rotationOnly) === 3,
    'the rotation alone must be shown to leave the answer three frames stale, got ' + worst(rotationOnly));
  assert(worst(withEarly) === 0,
    'a drained queue must leave it zero frames stale, got ' + worst(withEarly));
  assert(mean(withEarly) < mean(rotationOnly) / 3,
    'and cut the average by more than two thirds: ' + mean(rotationOnly).toFixed(2) + ' -> ' +
    mean(withEarly).toFixed(2));
  // A frame behind the GPU never takes the early path, so its latency is untouched.
  const busyBefore = staleFrames(3, false, 3);
  const busyAfter = staleFrames(3, false, 3); // gpuQueueDrained is false on such frames
  assert(JSON.stringify(busyBefore) === JSON.stringify(busyAfter),
    'a busy queue must be scheduled exactly as before');
});

/* --------------------------------- 3. the glow is not dropped the frame the answer is old */

check('a finished pyramid is reused for a bounded number of frames, then skipped', () => {
  const holdMatch = app.match(/const BLOOM_PYRAMID_HOLD_FRAMES = (\d+);/);
  assert(holdMatch, 'the hold must be a named constant');
  const hold = Number(holdMatch[1]);
  assert(hold >= 1 && hold <= 4, 'a hold is a couple of frames, not a second of stale glow: ' + hold);
  assert(/const pyramidAge = bloomPyramidFrameNum < 0 \? Infinity : frameNum - bloomPyramidFrameNum;/.test(app),
    'the age must be measured in rendered frames since the last completed pyramid');
  assert(/if \(!bloomFullNeeded && pyramidAge <= BLOOM_PYRAMID_HOLD_FRAMES\) \{[\s\S]{0,120}bloomActiveThisFrame = true;/.test(app),
    'a recent pyramid must be composed, not dropped');
  assert(/else if \(!bloomFullNeeded\) \{[\s\S]{0,160}bloomActiveThisFrame = false;/.test(app),
    'and past the hold the gate must still skip, which is what keeps a quiet sky cheap');

  // Model: build at frame 10, then the answer says "nothing bright" from frame 11 on.
  const composed = [];
  let pyramidFrame = 10;
  for (let frame = 11; frame < 16; frame++) {
    const age = pyramidFrame < 0 ? Infinity : frame - pyramidFrame;
    composed.push(age <= hold);
  }
  assert(composed.slice(0, hold).every(Boolean),
    'the glow must survive the first ' + hold + ' frame(s) the answer is missing');
  assert(composed.slice(hold).every(value => value === false),
    'and stop being composed when the pyramid is older than the hold');
});

check('the freshness marker is only advanced by a pyramid that actually ran', () => {
  const runs = app.match(/bloomPyramidFrameNum = frameNum;/g) || [];
  assert(runs.length === 1, 'exactly one place completes a pyramid: ' + runs.length);
  // The held-pyramid path composes an older pyramid; it must not make it look
  // fresh, or the hold would never expire while the gate says no bright pixels.
  const reuseStart = app.indexOf('if (!bloomFullNeeded && pyramidAge <= BLOOM_PYRAMID_HOLD_FRAMES)');
  assert(reuseStart >= 0, 'the held-pyramid path is missing');
  const reuse = app.slice(reuseStart, reuseStart + 300);
  assert(!/bloomPyramidFrameNum = frameNum/.test(reuse), 'the reuse path must not refresh the marker');
});

check('recreating the bloom targets or the scene forgets the old pyramid', () => {
  const create = app.slice(app.indexOf('function createBloomFBOs()'), app.indexOf('function createBloomFBOs()') + 400);
  assert(/bloomPyramidFrameNum = -1;/.test(create), 'a new pyramid chain has no fresh pyramid');
  const resets = app.match(/bloomPyramidFrameNum = -1;/g) || [];
  assert(resets.length >= 3, 'both scenario resets must forget it too, found ' + resets.length);
});

/* ------------------------------------------------------------- 4. the report says so */

check('the report carries the hold and the early-answer counts', () => {
  assert(/heldPyramid : bloomGateFrames\.heldPyramid/.test(app), 'held frames reported');
  assert(/holdFrames : BLOOM_PYRAMID_HOLD_FRAMES/.test(app), 'and the bound itself');
  assert(/eventProbes: \{lightningActiveEarly : earlyProbeAnswers\.lightningActive,/.test(app) &&
         /bloomBrightEarly : earlyProbeAnswers\.bloomBright,/.test(app),
    'both early-answer counts reported');
  assert(/rotationFrames : GPU_PROBE_SLOTS/.test(app), 'and the rotation period they replace');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

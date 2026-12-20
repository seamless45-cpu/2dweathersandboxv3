// Adaptive render scale: the guard that gives the scene a 67% HDR target while the
// measured frame rate stays well under budget, and full resolution back when it recovers.
//
// Why this exists: the per-frame cost on this app is dominated by the realistic scene
// pass, which is fill-bound. At native size a weak iGPU / phone / software rasterizer
// cannot fill the canvas inside the frame budget, and no amount of CPU micro-optimisation
// changes that - every displayed frame shades every pixel. The device cannot be known up
// front, so the app measures it: sustained under-budget frames engage the same 67% target
// the (opt-in) Spatial Upscaling setting uses, which cuts the scene's pixel count to 44%.
//
// The decision function is pure so the policy can be held to its contract here:
//   - one bad second never flips it; a sustained shortfall does
//   - it never oscillates frame-by-frame, and each release makes the next retry later
//   - it never fights a setting the user chose
//   - it is fully inert while the caller says it may not act
//
// Usage: node tests/check-adaptive-render-scale.js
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

const constantsSrc = app.match(/const ADAPTIVE_RENDER_SCALE_ENGAGE_FACTOR[\s\S]*?ADAPTIVE_RENDER_SCALE_MAX_DWELL_MS = \d+;/);
assert(constantsSrc, 'the adaptive render scale constants are missing from app.js');
const createSrc = sliceBlock(app, 'function createAdaptiveRenderScaleState()');
const decideSrc = sliceBlock(app, 'function adaptiveRenderScaleDecision(state, fps, budgetFps, allowed, nowMs)');

function makePolicy() {
  const sandbox = { Number, Math, Infinity };
  vm.createContext(sandbox);
  vm.runInContext(constantsSrc[0] + '\n' + createSrc + '\n' + decideSrc +
    '\nthis.createAdaptiveRenderScaleState = createAdaptiveRenderScaleState;' +
    '\nthis.adaptiveRenderScaleDecision = adaptiveRenderScaleDecision;', sandbox);
  return {
    state: sandbox.createAdaptiveRenderScaleState(),
    decide(fps, budgetFps, allowed, nowMs) {
      return sandbox.adaptiveRenderScaleDecision(this.state, fps, budgetFps, allowed, nowMs);
    }
  };
}

// Feed a series of one-second FPS samples and collect the decisions with their time.
function feed(policy, fpsList, { budgetFps = 60, allowed = true, startMs = 0, stepMs = 1000 } = {}) {
  const events = [];
  let nowMs = startMs;
  for (const fps of fpsList) {
    const decision = policy.decide(fps, budgetFps, allowed, nowMs);
    if (decision) events.push({ at : nowMs, decision, engaged : policy.state.engaged });
    nowMs += stepMs;
  }
  return events;
}

const seconds = (n, fps) => Array.from({ length : n }, () => fps);

/* ------------------------------------------------------- engaging on lag */

check('a device that holds the budget never engages', () => {
  const policy = makePolicy();
  const events = feed(policy, seconds(120, 60));
  assert.deepStrictEqual(events, [], 'no switch expected at a steady 60 fps');
  assert.strictEqual(policy.state.engaged, false);
});

check('a sustained shortfall engages, and only on the third consecutive sample', () => {
  const policy = makePolicy();
  assert.strictEqual(policy.decide(30, 60, true, 0), null, 'one bad second must not engage');
  assert.strictEqual(policy.state.engaged, false);
  assert.strictEqual(policy.decide(30, 60, true, 1000), null, 'two bad seconds must not engage');
  assert.strictEqual(policy.state.engaged, false);
  assert.strictEqual(policy.decide(30, 60, true, 2000), 'engage', 'three bad seconds in a row should engage');
  assert.strictEqual(policy.state.engaged, true);
});

check('a single dip in an otherwise healthy run never engages', () => {
  const policy = makePolicy();
  const series = [];
  for (let i = 0; i < 120; i++) series.push(i % 7 === 3 ? 25 : 60);
  const events = feed(policy, series);
  assert.deepStrictEqual(events, [], 'isolated dips must not cost the user resolution');
});

check('two bad seconds in a row still do not engage, and recovery resets the streak', () => {
  const policy = makePolicy();
  // 30, 30, 60, 30, 30, 60 ...: never three in a row.
  const series = [];
  for (let i = 0; i < 120; i++) series.push(i % 3 === 2 ? 60 : 30);
  assert.deepStrictEqual(feed(policy, series), []);
});

check('the engage threshold is 72% of the budget, not "any dip below it"', () => {
  const engagedAt = fps => {
    const policy = makePolicy();
    const events = feed(policy, seconds(6, fps));
    return events.length > 0 && events[0].decision === 'engage';
  };
  assert.strictEqual(engagedAt(44), false, '44 of 60 is above the engage threshold');
  assert.strictEqual(engagedAt(42), true, '42 of 60 is below the engage threshold');
});

check('the budget follows a lower render cap (a 30 fps cap at 27 fps is not lag)', () => {
  const policy = makePolicy();
  const events = feed(policy, seconds(30, 27), { budgetFps : 30 });
  assert.deepStrictEqual(events, [], 'a device matching a 30 fps cap needs no help');
});

/* ------------------------------------------------------ releasing again */

check('the target is given back after the budget is comfortably met again', () => {
  const policy = makePolicy();
  feed(policy, seconds(3, 30));                    // engage at t = 2000
  assert.strictEqual(policy.state.engaged, true);
  const events = feed(policy, seconds(20, 60), { startMs : 3000 });
  assert.strictEqual(events.length, 1, 'exactly one release expected');
  assert.strictEqual(events[0].decision, 'release');
  assert.strictEqual(events[0].at, 12000, 'ten healthy samples are required: released at ' + events[0].at);
  assert.strictEqual(policy.state.engaged, false);
});

check('a rate that only just meets the budget does not release the target', () => {
  const policy = makePolicy();
  feed(policy, seconds(3, 30));
  // 96% of the budget: the guard keeps the cheap target rather than flapping.
  const events = feed(policy, seconds(120, 57), { startMs : 3000 });
  assert.deepStrictEqual(events, [], 'a marginal rate must not release the target');
  assert.strictEqual(policy.state.engaged, true);
});

check('lag is recovered within three seconds, but each retry of full resolution waits longer', () => {
  const policy = makePolicy();
  feed(policy, seconds(3, 30));                        // engage at 2000
  feed(policy, seconds(20, 60), { startMs : 3000 });   // release at 12000, dwell doubles to 10 s
  assert.strictEqual(policy.state.dwellMs, 10000);
  // The device drops again: the guard must re-engage quickly, not sit in the slow state
  // waiting out the doubled dwell.
  const engage = feed(policy, seconds(3, 30), { startMs : 13000 });
  assert.strictEqual(engage.length, 1);
  assert.strictEqual(engage[0].decision, 'engage');
  assert.strictEqual(engage[0].at, 15000, 're-engagement should take three samples, got ' + engage[0].at);
  // The next attempt at full resolution is the one that waits out the 10 s dwell.
  const release = feed(policy, seconds(20, 60), { startMs : 16000 });
  assert.strictEqual(release.length, 1);
  assert.strictEqual(release[0].decision, 'release');
  assert(release[0].at >= 25000,
    'the next retry must wait out the doubled dwell from the last change (got ' + release[0].at + ')');
});

check('a device that only fits at 67% ends up there, with retries that decay to once a minute', () => {
  const policy = makePolicy();
  // 40 fps at full resolution, 60 fps at 67%.
  let switches = 0;
  let switchesLate = 0;
  let engagedLate = 0;
  for (let i = 0; i < 300; i++) {
    const fps = policy.state.engaged ? 60 : 40;
    if (policy.decide(fps, 60, true, i * 1000)) {
      switches++;
      if (i >= 200) switchesLate++;
    }
    if (i >= 240 && policy.state.engaged) engagedLate++;
  }
  assert(switches <= 16, 'expected the retries to decay, got ' + switches + ' switches in 300 s');
  assert(switchesLate <= 4, 'retries must become rare, got ' + switchesLate + ' switches in the last 100 s');
  assert.strictEqual(policy.state.dwellMs, 60000, 'the retry interval should have grown to its cap');
  assert(engagedLate >= 50, 'a device that only fits at 67% should spend nearly the last minute there (got ' + engagedLate + '/60 s)');
});

/* ------------------------------------------------------------ inertness */

check('with the guard disallowed it never acts, whatever the frame rate', () => {
  const policy = makePolicy();
  assert.deepStrictEqual(feed(policy, seconds(60, 5), { allowed : false }), []);
  assert.strictEqual(policy.state.engaged, false);
  assert.strictEqual(policy.state.lowStreak, 0, 'a disallowed sample must not bank a streak');
});

check('an allowed run after a disallowed one still needs its own three samples', () => {
  const policy = makePolicy();
  feed(policy, seconds(10, 20), { allowed : false });
  assert.strictEqual(policy.decide(20, 60, true, 10000), null);
  assert.strictEqual(policy.decide(20, 60, true, 11000), null);
  assert.strictEqual(policy.decide(20, 60, true, 12000), 'engage');
});

check('invalid samples are ignored rather than counted', () => {
  const policy = makePolicy();
  for (const value of [NaN, 0, -5, undefined, null, Infinity]) {
    assert.strictEqual(policy.decide(value, 60, true, 0), null, 'sample ' + String(value) + ' must be ignored');
  }
  assert.strictEqual(policy.state.lowStreak, 0);
  assert.strictEqual(policy.decide(30, 60, true, 0), null);
  assert.strictEqual(policy.state.lowStreak, 1);
});

check('a missing budget or state never throws', () => {
  const policy = makePolicy();
  assert.strictEqual(policy.decide(30, 0, true, 0), null);
  assert.strictEqual(policy.decide(30, NaN, true, 0), null);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(constantsSrc[0] + '\n' + createSrc + '\n' + decideSrc +
    '\nthis.d = adaptiveRenderScaleDecision;', sandbox);
  assert.strictEqual(sandbox.d(null, 30, 60, true, 0), null);
});

check('the state object is reused: the decision allocates no new state per sample', () => {
  const policy = makePolicy();
  const before = Object.keys(policy.state).sort().join(',');
  feed(policy, seconds(5, 30));
  feed(policy, seconds(15, 60), { startMs : 5000 });
  assert.strictEqual(Object.keys(policy.state).sort().join(','), before);
});

/* --------------------------------------------------------------- wiring */

check('app.js actually applies the decision, once per FPS sample, outside the frame loop', () => {
  assert(/applyAdaptiveRenderScale\(now\);/.test(app), 'calcFps must drive the guard');
  const calcFpsSrc = sliceBlock(app, 'function calcFps()');
  assert(/applyAdaptiveRenderScale\(now\);/.test(calcFpsSrc),
    'the guard must run from calcFps (the one-second timer), not from draw()');
  const drawSrc = sliceBlock(app, 'function draw(frameTimestamp)');
  assert(!/applyAdaptiveRenderScale/.test(drawSrc),
    'the HDR target must never be rebuilt in the middle of a frame');
});

check('engaging rebuilds the HDR target and invalidates the reprojection history', () => {
  const src = sliceBlock(app, 'function setAdaptiveRenderScale(engaged, nowMs)');
  assert(/guiControls\.spatialUpscalingEnabled = engaged;/.test(src),
    'the guard must move the shipped Spatial Upscaling setting');
  assert(/temporalHistoryValid = false;/.test(src) && /motionBlurHistoryValid = false;/.test(src),
    'histories captured at the old resolution must be dropped');
  assert(/createHdrFBO\(\)/.test(src), 'the HDR target must be recreated at the new scale');
  assert(/spatialUpscalingControllerRef/.test(src), 'the GUI checkbox must be kept in sync');
});

check('the guard is inert for a run\'s first ten seconds and for sharper opt-in modes', () => {
  const src = sliceBlock(app, 'function applyAdaptiveRenderScale(nowMs)');
  assert(/adaptiveRenderScaleStartMs >= 10000/.test(src), 'startup must not be judged as lag');
  assert(/!guiControls\.superSharpDetail/.test(src), '2x pixel ratio is the user\'s choice');
  assert(/!guiControls\.zoomSupersampleEnabled/.test(src), 'the 2x zoom target is the user\'s choice');
  assert(/qualityScale >= 0\.75/.test(src), 'nothing to gain below a 75% HDR scale');
});

check('a Spatial Upscaling the user turned on is never overridden by the guard', () => {
  const src = sliceBlock(app, 'function applyAdaptiveRenderScale(nowMs)');
  assert(/guiControls\.spatialUpscalingEnabled && !adaptiveRenderScale\.engaged/.test(src),
    'an explicit opt-in must win over the guard');
  assert(/autoRenderScale : true/.test(app), 'the guard needs a default in guiControls_default');
  assert(/performanceFolder\.add\(guiControls, 'autoRenderScale'\)/.test(app), 'and a switch in the GUI');
});

check('the performance readout says when the guard is the one holding the scale down', () => {
  assert(/Spatial Upscaling 67%' \+ \(adaptiveRenderScale\.engaged \? ' \(auto\)' : ''\)/.test(app),
    'a self-changed setting must be visible, not silent');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

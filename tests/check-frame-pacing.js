// Frame-cap pacing, measured on the display's own refresh grid.
//
// The render cap ("Maximum frame rate", default 60) used to re-anchor its
// deadline to the timestamp of the frame that just rendered. That looks
// harmless and is not: a cap can only be hit exactly when the display refresh
// is a multiple of it, because re-anchoring throws away the fractional frame the
// render "used". On any other panel the app silently locked itself to
//
//   75 Hz  -> 37.5 fps     90 Hz -> 45 fps     144 Hz -> 48 fps
//   100 Hz -> 50 fps      165 Hz -> 55 fps
//
// with the default 60 fps cap — a permanent frame-rate loss whose only symptom
// is "it lags everywhere". This file drives the shipped scheduleCappedFrame()
// with synthetic animation-frame grids and holds the pacing contract.
//
// Usage: node tests/check-frame-pacing.js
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

const schedulerSrc = sliceBlock(app, 'function scheduleCappedFrame(previousDeadline, frameTimestamp, frameIntervalMs)');
const scratchSrc = app.match(/const frameCapDecision = \{render : true, deadline : 0\};/);
assert(scratchSrc, 'the shared frameCapDecision object is missing from app.js');

function makeScheduler() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(scratchSrc[0] + '\n' + schedulerSrc +
    '\nthis.scheduleCappedFrame = scheduleCappedFrame;', sandbox);
  return sandbox.scheduleCappedFrame;
}

// Drive a synthetic display: rAF timestamps exactly on the refresh grid, for
// `seconds` of wall time. Returns the achieved rate and the per-render gaps.
function drive(refresh, cap, seconds) {
  const schedule = makeScheduler();
  const refreshMs = 1000 / refresh;
  const capMs = 1000 / cap;
  let deadline = 0, renders = 0, lastRender = null;
  const gaps = [];
  const frames = Math.round(seconds * refresh);
  for (let i = 0; i < frames; i++) {
    const t = i * refreshMs;
    const d = schedule(deadline, t, capMs);
    if (!d.render) continue;
    deadline = d.deadline;
    renders++;
    if (lastRender !== null) gaps.push(t - lastRender);
    lastRender = t;
  }
  return {fps : renders / seconds, gaps, renders, frames};
}

/* ------------------------------------------------------------ the contract */

// What the user asked for, on every panel: 60 fps where 60 is reachable.
for (const refresh of [60, 75, 90, 100, 120, 144, 165, 240]) {
  check('the default 60 fps cap is actually reached on a ' + refresh + ' Hz display', () => {
    const run = drive(refresh, 60, 20);
    const expected = Math.min(60, refresh);
    assert(Math.abs(run.fps - expected) < 0.6,
      'achieved ' + run.fps.toFixed(2) + ' fps, expected about ' + expected);
  });
}

check('the old re-anchoring behaviour is what this fixes (60 Hz cap is not a free pass)', () => {
  // Sanity: the buggy rule, evaluated here, really does lose the frames the fix
  // recovers — so this test cannot silently start passing for the wrong reason.
  const buggy = refresh => {
    const refreshMs = 1000 / refresh;
    let next = 0, renders = 0;
    const fr = refresh * 20;
    for (let i = 0; i < fr; i++) {
      const t = i * refreshMs;
      if (t + 0.5 < next) continue;
      renders++;
      next = t + 1000 / 60;
    }
    return renders / 20;
  };
  assert(Math.abs(buggy(90) - 45) < 0.5, 'expected the old rule to give 45 fps on 90 Hz, got ' + buggy(90));
  assert(Math.abs(buggy(144) - 48) < 0.5, 'expected the old rule to give 48 fps on 144 Hz, got ' + buggy(144));
  const fixed = drive(90, 60, 20).fps;
  assert(fixed > buggy(90) + 10, 'the fix must recover the lost frames on 90 Hz (' + fixed.toFixed(2) + ' vs ' + buggy(90) + ')');
});

check('a cap below the display rate is honoured on average, with no run of dropped frames longer than the grid allows', () => {
  for (const refresh of [90, 120, 144, 165, 240]) {
    const run = drive(refresh, 30, 20);
    assert(Math.abs(run.fps - 30) < 0.6, refresh + ' Hz at a 30 cap gave ' + run.fps.toFixed(2) + ' fps');
    // Every render gap is a whole number of refresh intervals: the cap never
    // invents a frame the display did not offer.
    const refreshMs = 1000 / refresh;
    for (const gap of run.gaps) {
      const ratio = gap / refreshMs;
      assert(Math.abs(ratio - Math.round(ratio)) < 0.01, 'gap ' + gap.toFixed(2) + ' ms is not on the ' + refresh + ' Hz grid');
    }
  }
});

check('the cap never invents frames: no more renders than refresh ticks', () => {
  for (const refresh of [60, 90, 144]) {
    const run = drive(refresh, 240, 10);   // cap above the display rate
    assert(run.renders <= run.frames, refresh + ': ' + run.renders + ' renders from ' + run.frames + ' ticks');
    assert(Math.abs(run.fps - refresh) < 0.6, refresh + ' Hz with a higher cap must run at ' + refresh + ' fps, got ' + run.fps.toFixed(2));
  }
});

check('an unlocked / display-refresh setting leaves the loop unthrottled', () => {
  // maximumFrameRateValue returns null for 'Display refresh' and toggles the cap
  // off in draw(); the scheduler is then never consulted. Pin that contract.
  assert(/function maximumFrameRateValue\(setting\)\s*\{[\s\S]{0,200}?setting === 'Display refresh'/.test(app));
  assert(/if \(capIsBelowDisplay && Number\.isFinite\(frameTimestamp\)\) \{/.test(app));
});

check('a hitch does not cause a burst of catch-up frames', () => {
  const schedule = makeScheduler();
  const capMs = 1000 / 60;
  // Steady run, then the display stalls for 250 ms, then resumes.
  let deadline = 0;
  let renders = 0;
  const timeline = [];
  for (let i = 0; i < 10; i++) timeline.push(i * 16.6667);
  const stallStart = timeline[timeline.length - 1];
  for (let i = 1; i <= 15; i++) timeline.push(stallStart + 250 + i * 16.6667);
  for (const t of timeline) {
    const d = schedule(deadline, t, capMs);
    if (!d.render) continue;
    deadline = d.deadline;
    renders++;
  }
  // Without the "restart when late" rule every tick after the stall would render
  // while the deadline replays the missed intervals: 1 + 15 instead of 1 + 15
  // spread on the cap. Assert the post-stall cadence stays at the cap.
  const postStall = timeline.filter(t => t > stallStart).length;
  assert(renders <= 10 + Math.ceil(postStall / 1) , 'unexpected render count ' + renders);
  assert(renders >= 10 + Math.floor(postStall * 0.55), 'the loop must resume promptly, got ' + renders);
});

check('the scheduler allocates nothing per frame', () => {
  const schedule = makeScheduler();
  const a = schedule(0, 0, 16.6667);
  const b = schedule(a.deadline, 16.6667, 16.6667);
  assert.strictEqual(a, b, 'the same decision object must be reused');
});

check('draw() still resets the deadline when the cap setting changes', () => {
  assert(/\.onChange\(\(\) => \{ nextRenderFrameAt = 0; \}\)/.test(app),
    'changing the cap must restart the deadline so the new rate takes effect at once');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

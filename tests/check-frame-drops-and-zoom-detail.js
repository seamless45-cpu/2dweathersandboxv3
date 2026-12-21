// Frame drops, and the lightning channel at close zoom.
//
// Frame drops. Two of them were the app's own doing:
//  * The frame-rate cap paced to a deadline with a fixed 0.5 ms arrival allowance. Animation
//    frame timestamps jitter by more than that, so a tick the app could have rendered landed
//    on the wrong side of the deadline and was *declined* - a dropped frame with no gain. The
//    allowance is now a tenth of the cap interval (0.5-2 ms).
//  * A cap at or above what the display delivers is not a cap at all. Pacing 60 onto a 60 Hz
//    panel is a second clock that can only skip ticks; it is now bypassed using the animation
//    frame ceiling measured at startup.
// The 1 Hz performance readout - five dat.gui rows, five dataset flips, a 60-sample median -
// used to run in the timer task where it could land between two frames and cost the one about
// to be presented. It now runs in idle time.
//
// Close zoom. The upstream channel artwork is sampled directly at every zoom. The custom
// magnified-edge reconstruction and its per-fragment detail work are intentionally absent.
//
// Usage: node tests/check-frame-drops-and-zoom-detail.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const shader = fs.readFileSync(path.join(root, 'shaders/fragment/realisticDisplayShader.frag'), 'utf8');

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
  assert(start >= 0, opening + ' not found');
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

/* ------------------------------------------------------- 1. the cap's jitter */

check('the cap allows for animation-frame jitter', () => {
  const scheduler = sliceBlock(app, 'function scheduleCappedFrame(previousDeadline, frameTimestamp, frameIntervalMs)');
  assert(/const arrivalTolerance = Math\.min\(2\.0, Math\.max\(0\.5, frameIntervalMs \* 0\.1\)\);/.test(scheduler),
    'the allowance must scale with the cap interval and stay within 0.5-2 ms');
  assert(/frameTimestamp \+ arrivalTolerance < previousDeadline/.test(scheduler),
    'the scheduler must compare against the allowance');
  assert(!/frameTimestamp \+ 0\.5 < previousDeadline/.test(app), 'the tight comparison must be gone');
  // Driven for real, the way check-frame-pacing.js does.
  const sandbox = {};
  require('vm').createContext(sandbox);
  require('vm').runInContext(scheduler +
    '\nconst frameCapDecision = {render : true, deadline : 0};' +
    '\nthis.decide = scheduleCappedFrame;', sandbox);
  const interval = 1000 / 60; // 16.667 ms deadline, 1.667 ms allowance
  // One millisecond before the deadline is jitter: the frame renders.
  assert.strictEqual(sandbox.decide(1016, 1015, interval).render, true,
    'a tick 1 ms before the deadline must not be dropped');
  // Six milliseconds early is a real early frame and must still be declined.
  assert.strictEqual(sandbox.decide(1016, 1010, interval).render, false,
    'the cap must still hold its rate');
});

check('a target at or above the display rate does not gate frames', () => {
  assert(/const capIsBelowDisplay = renderCap && !\(displayRate && renderCap >= displayRate \* 0\.98\);/.test(app),
    'the cap must be bypassed when the target is not below what the display delivers');
  assert(/const displayRate = Number\.isFinite\(animationFrameCeiling\)[\s\S]{0,120}?: 0;/.test(app),
    'the display rate must come from the measured animation-frame ceiling');
  assert(/if \(capIsBelowDisplay && Number\.isFinite\(frameTimestamp\)\)/.test(app),
    'the pacing branch must be the only one that can decline a tick');
  assert(/frameCappingActive = !!capIsBelowDisplay;/.test(app), 'the report needs to know if it capped');
});

check('the cap cannot decline the first frame after it is switched off', () => {
  const gate = app.slice(app.indexOf('const capIsBelowDisplay'), app.indexOf('recordFrameInterval(frameTimestamp);'));
  assert(/nextRenderFrameAt = 0;/.test(gate),
    'the deadline must be cleared when pacing is inactive, or a stale deadline skips a frame later');
});

check('cap skips are counted and reported separately from the GPU window', () => {
  assert(/frameCapSkips\+\+;/.test(app) && /frameCapSkipsTotal\+\+;/.test(app), 'cap skips must be counted');
  const report = app.slice(app.indexOf('frameCapGate:'), app.indexOf('gpuWindow:'));
  assert(/active : frameCappingActive/.test(report), 'the report must say whether the cap was active');
  assert(/skipsPerSecond : frameCapSkipsLastSecond/.test(report), 'and how many ticks it declined');
  assert(/skipsTotal : frameCapSkipsTotal/.test(report));
  assert(/frameCapSkipsLastSecond = frameCapSkips;\s*\n\s*frameCapSkips = 0;/.test(app),
    'the per-second counter must be moved and cleared once a second');
});

/* --------------------------------------------- 2. the readout leaves the frame */

check('the 1 Hz performance readout runs in idle time, not in a frame budget', () => {
  const fn = sliceBlock(app, 'function schedulePerformanceReadoutUpdate()');
  assert(/requestIdleCallback\(run, \{timeout : 500\}\)/.test(fn), 'idle time is where a 1 Hz readout belongs');
  assert(/setTimeout\(run, 0\)/.test(fn), 'browsers without requestIdleCallback need a fallback');
  assert(/if \(performanceReadoutPending\)\s*\n\s*return;/.test(fn), 'one pending update is enough');
  assert(/performanceReadoutPending = false; updateCurrentPerformanceDisplay\(\);/.test(fn),
    'the flag must be cleared before the update runs, or a second tick is lost');
  // Nothing may call the DOM-writing update directly from the timer any more.
  const calls = app.match(/updateCurrentPerformanceDisplay\(\);/g) || [];
  assert.strictEqual(calls.length, 1, 'the timer must not call the DOM-writing update directly');
  assert(/schedulePerformanceReadoutUpdate\(\);/.test(app), 'the timer must schedule it');
});

/* ------------------------------------- 3. original channel path and zoom budget */

check('the original artwork is sampled directly without zoom-only reconstruction work', () => {
  assert(!/boltCloseUpCoverage|boltDetailNoise|boltDetailHash|boltDetailNoiseTex/.test(shader),
    'the non-upstream close-up path and its per-pixel work must stay removed');
  assert(/float raw = textureGrad\(lightningTex, lightningTexCoord, gradX, gradY\)\.g;[\s\S]*?const float returnThreshold = 0\.95;[\s\S]*?pixVal = max\(raw - returnThreshold, 0\.0\);/.test(shader),
    'filter raw Niels747 artwork before applying its original return-stroke threshold');
  assert(/float raw = textureGrad\(lightningTex, lightningTexCoord, leaderGradX, leaderGradY\)\.g;/.test(shader),
    'the moving leader uses the same raw artwork with derivative-selected mip filtering');
  assert(!/leaderFootprint|leaderScale|textureLod\(lightningTex, lightningTexCoord, 0\.0\)/.test(shader),
    'no zoom-only broadening, LOD-zero sample, or conditional second lookup may remain');
  assert(/sampledStrikeCoverage = coverage;/.test(shader), 'projected strikes must preserve the sampled artwork coverage');
  assert(/gl\.generateMipmap\(gl\.TEXTURE_2D\);/.test(app), 'the original mip chain remains available when artwork is minified');
});

check('lightning source width and color remain the upstream values', () => {
  const generator = fs.readFileSync(path.join(root, 'upstreamLightningGenerator.js'), 'utf8');
  assert(/generateUpstreamLightningBolt\(width, height, logicalScale = 1, channelWidthScale = 1\)/.test(generator));
  assert(/ctx\.lineWidth = lineWidth \* channelWidthScale;/.test(generator));
  assert(!/channelWidthScale\s*:\s*1\.25/.test(app), 'no widened fork override may replace the original channel');
  assert(/vec3 lightningCol = upstreamLightningColor;/.test(shader), 'the original lightning colour remains in use');
});

console.log('Zoom pacing and upstream lightning artwork checks: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

'use strict';
// The eight-count coverage hold made a phone keep the expensive lightning MRT
// attachments enabled for seven quiet rendered frames after its last active
// answer. The active query is a four-frame rotation; anything beyond that is
// just idle work. Keep exactly one query cycle of safety, and do not trade away
// live bolt/bloom cadence to do it.
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');

const slots = Number((app.match(/const GPU_PROBE_SLOTS = (\d+);/) || [])[1]);
const holdMatchesProbeCycle = /const LIGHTNING_COVERAGE_HOLD_FRAMES = GPU_PROBE_SLOTS;/.test(app);
const hold = holdMatchesProbeCycle ? slots : NaN;
assert(Number.isInteger(slots) && slots > 0, 'the GPU probe rotation is named');
assert(Number.isInteger(hold), 'the lightning coverage hold is named');
assert.equal(hold, slots,
  'coverage should hold for one four-frame query cycle, not eight idle rendered frames');
assert(/if \(lightningActiveForFrame\) \{\s*\n\s*gpuProfiler\.markStrikeFrame\(\);\s*\n\s*lightningCoverageHold = LIGHTNING_COVERAGE_HOLD_FRAMES;/.test(app),
  'active lightning must be attributed and still re-arm the hold');
assert(/const lightningCoverageHeldForFrame = lightningCoverageHold > 0;\s*\n\s*if \(!lightningActiveForFrame && lightningCoverageHold > 0\)\s*\n\s*lightningCoverageHold--;/.test(app),
  'the current frame must consume the hold before it drains');
assert(/const lightningStateNeeded = !SETUP_MODE && \(lightningActiveForFrame \|\| lightningCoverageHeldForFrame\)/.test(app),
  'the scene must continue using the held state to avoid attachment flapping');

// The tail remains bounded, while the shared bloom pyramid is still governed
// by the user's Bloom setting and the bright-pixel query, not forced by a strike.
assert.match(app,/const pyramidAge = bloomPyramidFrameNum < 0 \? Infinity : frameNum - bloomPyramidFrameNum;/);
assert.match(app,/if \(!SETUP_MODE && guiControls\.bloomEnabled\) \{/);
assert.doesNotMatch(app,/const skipLightningBloomFrame|const bloomForcedActive/,
  'the rejected alternate-frame cache and lightning-forced pyramid are not restored');

// At the phone report's ~11 rendered frames/s, cutting the quiet tail from seven
// to four frames removes up to ~0.27 s of MRT rendering after each last-active answer.
const oldTailSeconds = 7 / 11;
const newTailSeconds = hold / 11;
assert(newTailSeconds < oldTailSeconds * 0.6,
  'one cycle should nearly halve the inactive coverage tail');
console.log('Lightning coverage tail is bounded to one probe cycle; shared bloom remains query- and setting-gated.');

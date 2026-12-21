'use strict';
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');

assert.match(app, /const lightningActiveForFrame = !SETUP_MODE && \(/,
  'terrain setup must suppress all active lightning state');
assert.match(app, /const lightningReadbackTick = !SETUP_MODE &&/,
  'terrain setup should not queue lightning readbacks');
// Round 9: the live state is held for a few frames past the last active answer, so one
// strike costs one attachment-configuration change instead of several (see
// LIGHTNING_COVERAGE_HOLD_FRAMES). Setup mode still suppresses all of it.
assert.match(app, /const lightningStateNeeded = !SETUP_MODE && \(lightningActiveForFrame \|\| lightningCoverageHeldForFrame\)/,
  'scene setup must not consume lightning rendering state, and the live state is held');
assert.match(app, /if \(!SETUP_MODE && \(lightningStateNeeded \|\| guiControls\.enablePrecipitation/,
  'skip the full-screen lightning render-state pass during terrain setup');
assert.match(app, /if \(!SETUP_MODE && \(guiControls\.bloomEnabled \|\| lightningActiveForFrame\) && !skipLightningBloomFrame\)/,
  'terrain setup should bypass bloom and lightning bloom may reuse a completed frame');
assert.doesNotMatch(app, /bloomForcedActive = !drawGateQuerySupported \|\| SETUP_MODE/,
  'setup mode must not force the full-resolution bloom pyramid');
assert.match(app, /const skipLightningBloomFrame = lightningActiveForFrame && \(frameNum % 2 === 1\) && lightningBloomCacheValid/,
  'reuse completed lightning bloom on alternate frames to cut the active-strike blur cost');
assert.match(app, /if \(skipLightningBloomFrame\)\s*bloomActiveThisFrame = true/);
console.log('Terrain setup suppresses lightning glow/bloom and lightning strikes reuse cached bloom every other frame.');

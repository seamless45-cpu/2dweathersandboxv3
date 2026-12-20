'use strict';
// Lightning returns to the shared upstream bright-pass and bloom pipeline.
const assert = require('assert'), fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('const bloomForcedActive =');
assert(start >= 0, 'bloomForcedActive is defined');
const forced = app.slice(start, app.indexOf(';', start) + 1);
assert.match(forced, /lightningActiveForFrame/, 'active lightning forces the full pyramid immediately');
assert.match(forced, /airplaneMode/, 'airplane mode still forces bloom');
// Round 8: a tool being *selected* used to force the whole pyramid every frame, which
// cost every tool user ~20 draws a frame forever. The brush forces it only while it is
// actually applying; see tests/check-tool-drag-and-strike-spikes.js.
assert.doesNotMatch(forced, /\|\| cursorType !== 0 \|\|/, 'a merely selected tool must not force the full pyramid');
assert.match(forced, /brushApplyingNow/, 'an applying brush still forces bloom');
assert.match(app, /if \(!SETUP_MODE && \(guiControls\.bloomEnabled \|\| lightningActiveForFrame\) && !skipLightningBloomFrame\)/,
  'lightning always gets bloom even if general bloom is toggled off');
assert.match(app, /const bloomFullNeeded = bloomForcedActive \|\| bloomDetectedBright;/, 'bright strikes still run the shared pyramid');
assert.match(app, /const bloomLightningScale = hasLightningCoverage \? LIGHTNING_BLOOM_SCALE : 1\.0;/, 'lightning bloom is not disabled during a strike');
assert.doesNotMatch(app, /lightningBloomCooldownFrames|suppressForStrike/, 'no strike-time bloom or supersampling suppression remains');
console.log('Lightning uses the shared bright-pass and bloom pipeline at full intensity.');

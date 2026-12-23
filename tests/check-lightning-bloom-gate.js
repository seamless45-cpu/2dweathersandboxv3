'use strict';
// Lightning returns to the shared upstream bright-pass and bloom pipeline.
const assert = require('assert'), fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('const bloomForcedActive =');
assert(start >= 0, 'bloomForcedActive is defined');
const forced = app.slice(start, app.indexOf(';', start) + 1);
assert.match(forced, /lightningActiveForFrame/, 'active lightning forces the full pyramid immediately');
assert.match(forced, /airplaneMode/, 'airplane mode still forces bloom');
// Brush outlines top out below the bright-pass threshold. Painting must not
// force the full pyramid; genuine bright scene content is still query-gated.
assert.doesNotMatch(forced, /\|\| cursorType !== 0 \|\|/, 'a merely selected tool must not force the full pyramid');
assert.doesNotMatch(forced, /brushApplyingNow|leftMousePressed/, 'painting must not force bloom just for its cursor outline');
assert.match(app, /if \(!SETUP_MODE && \(guiControls\.bloomEnabled \|\| lightningActiveForFrame\) && !skipLightningBloomFrame\)/,
  'lightning always gets bloom even if general bloom is toggled off');
assert.match(app, /const bloomFullNeeded = bloomForcedActive \|\| bloomDetectedBright;/, 'bright strikes still run the shared pyramid');
assert.match(app, /const bloomLightningScale = hasLightningCoverage \? LIGHTNING_BLOOM_SCALE : 1\.0;/, 'lightning bloom is not disabled during a strike');
// A frame without coverage targets tells the bright pass that the bolt is in the scene itself.
assert.match(app, /const bloomLightningInScene = !SETUP_MODE && !hasLightningCoverage;\s*gl\.activeTexture\(gl\.TEXTURE2\);\s*gl\.bindTexture\(gl\.TEXTURE_2D, lightningActiveTexture\);/);
for (const program of ['isolateBrightPartsProgram', 'isolateBrightPartsGateProgram']) {
  assert(app.includes(`getUniformLoc(${program}, 'lightningInScene'), bloomLightningInScene`), program);
  assert(app.includes(`getUniformLocation(${program}, 'lightningActiveTex'), 2`), program);
}
assert.doesNotMatch(app, /lightningBloomCooldownFrames|suppressForStrike/, 'no strike-time bloom or supersampling suppression remains');
console.log('Lightning uses the shared bright-pass and bloom pipeline at full intensity.');

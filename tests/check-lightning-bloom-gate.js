'use strict';
// Lightning uses the shared bright-pass and bloom pipeline. A strike keeps the
// bounded bolt/background isolation and does not bypass the general bloom
// setting or the bright-pixel query gate.
const assert = require('assert'), fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');

assert.match(app, /if \(!SETUP_MODE && guiControls\.bloomEnabled\) \{/);
assert.match(app, /const bloomFullNeeded = bloomDetectedBright \|\| !drawGateQuerySupported;/);
assert.match(app, /const useUngatedBrightPass = !drawGateQuerySupported;/);
assert.match(app, /if \(!bloomFullNeeded && pyramidAge <= BLOOM_PYRAMID_HOLD_FRAMES\) \{/);
assert.match(app, /else if \(!bloomFullNeeded\) \{[\s\S]*?bloomActiveThisFrame = false;/);

// There is deliberately no lightning/airplane/fire force-bloom path. Actual
// bright content is what rebuilds the pyramid; a recent complete pyramid is
// held briefly so a stale query cannot make the glow disappear.
assert.doesNotMatch(app, /bloomForcedActive|ensureLightningBloomTarget|lightningBloomCacheValid|skipLightningBloomFrame/);
assert.doesNotMatch(app, /lightningBloomParity/);
for (const program of ['isolateBrightPartsProgram', 'isolateBrightPartsGateProgram']) {
  assert(app.includes(`getUniformLoc(${program}, 'lightningCoverageEnabled'), hasLightningCoverage`), program);
  assert(app.includes(`getUniformLoc(${program}, 'lightningInScene'), bloomLightningInScene`), program);
  assert(app.includes(`getUniformLoc(${program}, 'lightningActiveTex'), 2`), program);
}
assert.match(app, /const bloomLightningScale = hasLightningCoverage \? LIGHTNING_BLOOM_SCALE : 1\.0;/);
assert.doesNotMatch(app, /lightningBloomCooldownFrames|suppressForStrike/);
console.log('Lightning uses the shared query-gated, bounded bright-pass and bloom pipeline.');

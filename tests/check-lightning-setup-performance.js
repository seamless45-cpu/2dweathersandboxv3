'use strict';
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');

assert.match(app, /const lightningActiveForFrame = !SETUP_MODE && \(/,
  'terrain setup must suppress all active lightning state');
assert.match(app, /const lightningReadbackTick = !SETUP_MODE &&/,
  'terrain setup should not queue lightning readbacks');
assert.match(app, /const lightningStateNeeded = !SETUP_MODE && \(lightningActiveForFrame \|\| lightningCoverageHeldForFrame\)/,
  'the held strike state still avoids attachment flapping');
assert.match(app, /if \(!SETUP_MODE && \(lightningStateNeeded \|\| guiControls\.enablePrecipitation \|\|/,
  'skip the full-screen lightning render-state pass during terrain setup');
assert.match(app, /if \(!SETUP_MODE && guiControls\.bloomEnabled\) \{/,
  'terrain setup never runs the bloom pyramid');
assert.doesNotMatch(app, /bloomForcedActive|skipLightningBloomFrame|lightningBloomCacheValid/,
  'there is no lightning-forced setup bypass or alternate-frame strike bloom cache');
assert.match(app, /const useUngatedBrightPass = !drawGateQuerySupported;/);
assert.match(app, /const bloomFullNeeded = bloomDetectedBright \|\| !drawGateQuerySupported;/);
console.log('Terrain setup suppresses lightning and bloom; live bloom stays query- and setting-gated.');

'use strict';
// Active lightning must not force the full bloom pyramid every frame. The bright-pass
// gate detects bolts itself, so a lightning-active frame with nothing bright skips
// the pyramid, the same way idle rods and power lines do.
const assert = require('assert'), fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('const bloomForcedActive =');
assert(start >= 0, 'bloomForcedActive is defined');
const forced = app.slice(start, app.indexOf(';', start) + 1);
assert.doesNotMatch(forced, /lightningStateNeeded/, 'active lightning does not force the pyramid');
assert.match(forced, /airplaneMode/, 'airplane mode still forces bloom');
assert.match(forced, /cursorType !== 0/, 'cursor still forces bloom');
assert.match(app, /const bloomFullNeeded = lightningBloomCooldownFrames === 0 &&\s*\(bloomForcedActive \|\| bloomDetectedBright\);/, 'lightning suppresses full bloom through the active frame and query drain');
assert.match(app, /function selectZoomHdrFBO\(zoom, enabled, suppressForStrike = false\)/, 'zoom supersampling can be held back during strikes');
assert.match(app, /const sceneHdrFBO = selectZoomHdrFBO\([^;]+lightningActiveForFrame\);/, 'active strikes render at the normal HDR scale');
assert.match(app, /const hasLightningCoverage = false;/, 'active lightning skips the auxiliary coverage MRT');
console.log('Active lightning no longer forces the bloom pyramid; the bright-pass gate still runs it for bright bolts.');

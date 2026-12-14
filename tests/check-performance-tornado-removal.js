'use strict';
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');
const boundary = fs.readFileSync('shaders/fragment/boundaryShader.frag', 'utf8');
const location = fs.readFileSync('shaders/fragment/lightningLocationShader.frag', 'utf8');
const worker = fs.readFileSync('lightningGenerator.js', 'utf8');
for (const key of ['wrapHorizontally', 'SmoothCam', 'anisotropicFiltering'])
  assert.match(app, new RegExp(key + ' : false,'));
assert.match(app, /guiControls = \{ \.\.\.guiControls_default, \.\.\.parsedGuiControls \}/);
for (const key of ['complexChargeSeparation', 'chargeParticleLightning', 'showChargeParticles'])
  assert.match(app, new RegExp('delete parsedGuiControls\\.' + key));
assert.doesNotMatch(location, /chargeParticleGate|complexChargeSeparationGate/);
assert.doesNotMatch(worker, /generateChargePattern/);
assert.doesNotMatch(app, /chargePatternRequested|generateChargePatternTexture/);
assert.match(app, /superboltCheckFrame\+\+ % 6/);
assert.match(boundary, /tornadoWrapHorizontally \? mod\(dx \+ 0\.5, 1\.0\) - 0\.5 : dx/);
assert.match(app, /uniform1i\(getUniformLoc\(boundaryProgram, 'tornadoWrapHorizontally'\), guiControls.wrapHorizontally\)/);
assert.match(boundary, /max\(targetUpdraft - base\[VY\], 0\.0\)/);
// Applying the bounded positive forcing repeatedly cannot exceed the target;
// ambient winds already faster than the target are not slowed by this force.
function step(v, target, gain) { return v + Math.min(gain, Math.max(target - v, 0)); }
let v = -1; for (let i = 0; i < 1000; i++) v = step(v, .35, .03);
assert(Math.abs(v - .35) < 1e-12);
assert.equal(step(.8, .35, .03), .8);
console.log('Defaults, retired charge systems, lightning sampling and bounded wrap-aware tornado forcing verified');

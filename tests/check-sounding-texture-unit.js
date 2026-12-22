'use strict';
// The initial-temperature / sounding texture is bound once, at simulation start,
// and every setup/advection/velocity/boundary draw afterwards reads it. Any other
// pass that binds that unit silently replaces the temperature profile. That
// happened when the realistic scene pass bound baseTexture_1 to unit 15: the
// advection draw then sampled the texture it was rendering into, WebGL rejected
// it as a feedback loop (GL_INVALID_OPERATION), and the simulation stopped
// advecting.
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');

const unitMatch = app.match(/const SOUNDING_TEXTURE_UNIT = (\d+);/);
assert(unitMatch, 'SOUNDING_TEXTURE_UNIT must be declared');
const unit = Number(unitMatch[1]);
assert(unit >= 16 && unit < 32, 'the sounding unit must sit above the units the display passes bind, within the WebGL2 minimum');

const samplerUniforms = [...app.matchAll(/'soundingTex'\),\s*([^)]+)\)/g)].map(m => m[1].trim());
assert(samplerUniforms.length >= 4, 'setup, advection, velocity and boundary must be told where soundingTex is');
for (const value of samplerUniforms)
  assert.strictEqual(value, 'SOUNDING_TEXTURE_UNIT', 'every soundingTex sampler must use SOUNDING_TEXTURE_UNIT');

const literalUnits = [...app.matchAll(/activeTexture\(gl\.TEXTURE(\d+)\)/g)].map(m => Number(m[1]));
assert(!literalUnits.includes(unit), `no pass may bind texture unit ${unit}: it holds the sounding profile`);
assert(!/activeTexture\(gl\.TEXTURE0 \+ 1[6-9]\)/.test(app), 'no computed bind may target the sounding unit');
assert.strictEqual(app.match(/activeTexture\(gl\.TEXTURE0 \+ SOUNDING_TEXTURE_UNIT\)/g).length, 1,
                   'the sounding unit is bound exactly once, when the texture is created');

// Display and boundary passes hand a fixed unit to uploadTornadoUniforms.
for (const m of app.matchAll(/uploadTornadoUniforms\(\w+,\s*(\d+)\)/g))
  assert(Number(m[1]) !== unit);

console.log('Sounding texture unit checks passed');

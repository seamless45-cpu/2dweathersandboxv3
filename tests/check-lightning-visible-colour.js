'use strict';
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const shader = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const illumination = fs.readFileSync('shaders/fragment/lightningIlluminationShader.frag', 'utf8');
const app = fs.readFileSync('app.js', 'utf8');
const variants = vm.runInNewContext('(' + app.match(/const artificialVariantUniforms = (\{[\s\S]*?\});/)[1] + ')');
for (const n of ['ordinary_cg', 'intra_cloud', 'positive_ic', 'cc_negative', 'cc_positive', 'positive_cg', 'superbolt', 'hyperbolt'])
  assert(Object.hasOwn(variants, n), n);
assert.match(app, /variant : guiControls\.artificialLightningVariant/);

// The upstream RGB is now only the geometry/radiance carrier. The completed
// channel is re-coloured from the cached strike temperature, not from the old
// fixed lavender table.
assert.match(shader, /const vec3 upstreamLightningColor = vec3\(0\.70, 0\.57, 1\.0\)/);
assert.match(shader, /vec3 lightningCol = upstreamLightningColor/);
assert.match(shader, /vec3 channelColor = planckBlackbody\(kelvin\)/);
assert.match(shader, /upstreamGroundLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/);
assert.match(shader, /lightningBoltLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/);
assert.doesNotMatch(shader, /upstreamGroundLight \+= strikeChannel/);
assert.match(shader, /vec3 lightningIlluminationTint = look\.rgb/);

// Both illumination paths carry RGB, not a neutral scalar copied into red.
assert.match(shader, /onLight \+= lightningIlluminationTint \* lightningOnLight/);
assert.match(shader, /texture\(lightningIlluminationTex,[\s\S]*?\)\.rgb/);
assert.match(illumination, /vec3 illumination = vec3\(0\.0\)/);
assert.match(illumination, /strikeTint = colorState\.rgb/);
assert.match(illumination, /strikeTint = planckBlackbody\(strikeKelvin\)/);
assert.match(illumination, /illumination \+= strikeTint \* strikeLight/);
assert.match(illumination, /illuminationOutput = vec4\(illumination, 1\.0\)/);

const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
assert.match(post, /return clamp\(pow\(max\(color, vec3\(0\.0\)\), ONE_OVER_GAMMA\), 0\.0, 1\.0\)/);
// Lightning keeps Niels747's original channel radiance without a second
// global gain or HDR shoulder; bloom handles the optical glow separately.
assert.match(shader, /return max\(radiance, vec3\(0\.0\)\);/);
const fireworkStart = shader.indexOf('vec3 fireworkRadiance()');
const fireworkEnd = shader.indexOf('// Derivatives captured', fireworkStart);
assert(fireworkStart > 0 && fireworkEnd > fireworkStart, 'Fireworks block must be separable from lightning radiance');
const lightningOnly = shader.slice(0, fireworkStart) + shader.slice(fireworkEnd);
assert.doesNotMatch(lightningOnly, /\* 18\.0|peak \/ 24000\.0/);
console.log('Temperature-coloured channels, RGB illumination and retained variant dispatch checks passed');

'use strict';
// The display keeps the artwork as an HDR radiance carrier, then replaces only
// its chromaticity with the strike's cached blackbody temperature.
const assert = require('assert'), fs = require('fs');
const shader = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const common = fs.readFileSync('shaders/common.glsl', 'utf8');

assert.match(common, /vec3 planckBlackbody\(float kelvin\)/);
assert.match(common, /float peak = max\(linearRgb\.r, max\(linearRgb\.g, linearRgb\.b\)\)/);
assert.match(shader, /vec3 channelColor = planckBlackbody\(kelvin\)/);
assert.match(shader, /strikeColorState\.w > 0\.0/);
assert.match(shader, /lightningStrikeTemperature\(lightningData, lightningMeta\)/);
assert.match(shader, /displayExternalLightning\(lightningPos, lightningMeta\.x, effectiveLightningTime, extCurve,\s*upstreamLightningColor,/);
assert.match(shader, /lightningBoltLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/);
assert.match(shader, /upstreamGroundLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/);
assert.doesNotMatch(shader, /upstreamGroundLight \+= strikeChannel/);

// Independent numerical check of the intended linear-RGB normalization. The
// shader uses the same Helland fit; this guard catches a regression to a
// blue-only normalization, which can push the red channel above unit radiance.
function blackbody(kelvin) {
  const t = Math.max(1000, Math.min(720000, kelvin)) / 100;
  let rgb;
  if (t <= 66) {
    rgb = [255, 99.4708025861 * Math.log(t) - 161.1195681661,
      t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307];
  } else {
    rgb = [329.698727446 * Math.pow(t - 60, -.1332047592),
      288.1221695283 * Math.pow(t - 60, -.0755148492), 255];
  }
  const linear = rgb.map(x => Math.pow(Math.max(0, Math.min(255, x)) / 255, 2.2));
  const peak = Math.max(...linear);
  return linear.map(x => x / Math.max(peak, 1e-4));
}
for (const kelvin of [1000, 6500, 25000, 30000, 52000, 720000]) {
  const rgb = blackbody(kelvin);
  assert(rgb.every(Number.isFinite) && rgb.every(x => x >= 0 && x <= 1));
  assert(Math.abs(Math.max(...rgb) - 1) < 1e-12, `${kelvin} K must keep unit peak`);
}
console.log('Cached Planck colours preserve unit-peak HDR radiance and the artwork carrier');

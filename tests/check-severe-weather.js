'use strict';
const assert = require('assert'), fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');
const boundary = fs.readFileSync('shaders/fragment/boundaryShader.frag', 'utf8');
const precipitation = fs.readFileSync('shaders/vertex/precipitationShader.vert', 'utf8');

// Persistent events must keep the precipitation pass alive in clear air, not
// just the microburst case. The cooldown still lets removed-event droplets land.
assert.match(app, /const MAX_SEVERE_WEATHER = 8;/);
assert.match(app, /function hasActiveSevereWeather\(\)/);
assert.match(app, /const hasSevereWeatherBnd = hasActiveSevereWeather\(\);/);
assert.match(app, /iterNum <= severePrecipForcedUntil \|\| hasSevereWeatherBnd/);
assert.match(app, /const canSkipPrecipBnd = !hasSevereWeatherBnd && iterNum > severePrecipForcedUntil/);

// Derecho direction and microburst cold-pool geometry are explicit and bounded.
assert.match(boundary, /float swDirection = swMeta\.w < 0\.0 \? -1\.0 : 1\.0;/);
assert.match(boundary, /float swGustRadius = max\(swRadiusX \* 1\.35, swRadiusX \+ 6\.0\);/);
assert.match(boundary, /float swOutflowRadius = max\(swRadiusX \* 2\.1, swRadiusX \+ 8\.0\);/);
assert.match(boundary, /base\[VX\] \+= \(swOutflow - base\[VX\]\) \* swOutflowMask \* 0\.22;/);
assert.match(boundary, /base\[TEMPERATURE\] -= min\(0\.020 \* swCoolingMask \* swSubsat, 0\.024\);/);
assert.match(boundary, /water\[PRECIPITATION\] = max\(water\[PRECIPITATION\], swRain \* 0\.24\);/);
assert.match(boundary, /water\[PRECIPITATION\] = max\(water\[PRECIPITATION\], swMask \* 0\.38 \* swPulse\);/);

// The vertex rain source uses the same shaft shapes and pulse as the boundary
// forcing, for both event kinds, rather than a microburst-only mask.
assert.match(precipitation, /float severeWeatherRainMask\(vec2 p\)/);
assert.match(precipitation, /if \(swMeta\.x < 0\.5\)/);
assert.match(precipitation, /float pulse = 0\.86 \+ 0\.14 \* sin\(iterNum \* 0\.0017 \+ swInfo\.x \* 41\.0\)/);
assert.match(precipitation, /float severeRainMask = severeWeatherCount > 0 \? severeWeatherRainMask\(texCoord\) : 0\.0;/);
assert.match(precipitation, /if \(severeRainMask > 0\.0\) \{[\s\S]*?float severeRainRoll = random2d/,
  'the random roll must be skipped when no severe rain shaft covers the droplet');

// Metadata carries the vertical bounds. Reject outside a shaft before fetching
// its position/radius texel in both the boundary and vertex rain paths.
const boundaryMeta = boundary.indexOf('vec4 swMeta = texelFetch(severeWeatherDataTex');
const boundaryReject = boundary.indexOf('if (texCoord.y < swBottom', boundaryMeta);
const boundaryInfo = boundary.indexOf('vec4 swInfo = texelFetch(severeWeatherDataTex', boundaryMeta);
assert(boundaryMeta >= 0 && boundaryReject > boundaryMeta && boundaryInfo > boundaryReject,
  'boundary severe weather must reject vertically before fetching event geometry');
const maskStart = precipitation.indexOf('float severeWeatherRainMask');
const maskMeta = precipitation.indexOf('vec4 swMeta = texelFetch(severeWeatherDataTex', maskStart);
const maskReject = precipitation.indexOf('p.y < swMeta.z', maskMeta);
const maskInfo = precipitation.indexOf('vec4 swInfo = texelFetch(severeWeatherDataTex', maskMeta);
assert(maskStart >= 0 && maskMeta > maskStart && maskReject > maskMeta && maskInfo > maskReject,
  'precipitation must reject vertically before fetching event geometry');
assert.doesNotMatch(precipitation, /microburstRainMask/);

console.log('Severe-weather forcing, precipitation scheduling and rain-mask checks passed');

'use strict';
// Regression pins for the tornado runaway (cloud tower + NaN-scale velocity).
// Root cause: requestTornadoDamage's one-time ensureTornadoDamageTargets()
// restored the previous texture onto unit 15 instead of unit 15's own binding.
// Unit 15 carries soundingTex for advection/setup, so every later pass sampled
// the wrong texture and the top rows ran away. Second guard: the funnel's
// total column lift is capped, so the latent-heat feedback cannot grow a tower.
const assert = require('assert'), fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');
const boundary = fs.readFileSync('shaders/fragment/boundaryShader.frag', 'utf8');

const start = app.indexOf('  function ensureTornadoDamageTargets()');
assert(start >= 0, 'ensureTornadoDamageTargets not found');
const end = app.indexOf('\n  }\n', start) + 4;
const fn = app.slice(start, end);
assert(/const prevUnit15Texture = gl\.getParameter\(gl\.TEXTURE_BINDING_2D\);/.test(fn),
  'ensure must read unit 15 binding after activeTexture(TEXTURE15)');
assert(/gl\.activeTexture\(gl\.TEXTURE15\);\s*\n\s*const prevUnit15Texture/.test(fn),
  'unit 15 must be active before its binding is read');
assert(/gl\.bindTexture\(gl\.TEXTURE_2D, prevUnit15Texture\);/.test(fn),
  'ensure must restore unit 15 from prevUnit15Texture');
assert(!/gl\.bindTexture\(gl\.TEXTURE_2D, prevTexture\);/.test(fn),
  'ensure must not restore a texture read from the previous unit');

const capLine = /base\[VY\] = min\(base\[VY\], max\(0\.06, targetUpdraft \* violentBoost \* 1\.5\)\);/;
assert.equal((boundary.match(capLine) || []).length, 1, 'funnel lift cap must appear exactly once');
const capIdx = boundary.search(capLine);
const violentIdx = boundary.indexOf('violentUpdraftTarget = targetUpdraft * violentBoost');
assert(violentIdx > 0 && capIdx > violentIdx, 'lift cap must follow the violent updraft block');

console.log('Tornado runaway guard: unit-15 restore and funnel lift cap are pinned.');

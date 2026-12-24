// Regression checks for the strike-only Niels747 bloom path and its onset fallback.
// Run from the repository root: node tests/check-lightning-upstream-parity.js
'use strict';
const assert = require('assert');
const fs = require('fs');

const app = fs.readFileSync('app.js', 'utf8');
const bright = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8');
const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
const display = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');

assert.match(bright, /uniform bool lightningBloomParity;/);
assert.match(bright, /fragmentColor = vec4\(sceneCol \* 0\.02, 0\.0\);/);
assert.match(bright, /uniform bool lightningCoverageEnabled;/);
assert.match(bright, /if \(sceneStrike \|\| \(lightningCoverageEnabled && cover\.r > 1e-4\)\)/,
  'the pre-query coverage/onset fallback must use the raw feed without treating the scene alias as a mask');
assert.match(post, /if \(lightningBloomParity\)/);
assert.match(post, /safeSample\(texture\(bloomTex, uv \+ uv \* bloomReprojection\.xy \+ bloomReprojection\.zw\)\.rgb\) \* 0\.990/);
assert.match(app, /const lightningBloomParityForFrame = !SETUP_MODE && \(lightningActiveForFrame \|\| lightningCoverageHeldForFrame\);/);
for (const program of ['isolateBrightPartsProgram', 'isolateBrightPartsGateProgram'])
  assert(app.includes(`getUniformLoc(${program}, 'lightningCoverageEnabled'), hasLightningCoverage`),
    program + ' must receive the real coverage-target state');
for (const program of ['isolateBrightPartsProgram', 'isolateBrightPartsGateProgram', 'postProcessingProgram'])
  assert(app.includes(`getUniformLoc(${program}, 'lightningBloomParity'), lightningBloomParityForFrame`),
    program + ' must receive the strike parity flag every frame');

// A zero trunk does not mean the whole strike is over: forks remain visible during their fade.
assert.match(display, /float forkFade = 1\.0 - smoothstep\(0\.1, 1\.5, lightningTime - 1\.0\);[\s\S]*?if \(trunk <= 0\.0 && forkFade <= 0\.0\)/,
  'the zero-trunk fast path must wait until the fork fade is actually zero');
assert.doesNotMatch(display, /trunk <= 0\.0 && lightningTime >= 1\.5/,
  'the old guard discarded still-visible forks');

console.log('Lightning upstream bright-pass, onset fallback, post composite, uniform wiring and fork-fade checks passed');

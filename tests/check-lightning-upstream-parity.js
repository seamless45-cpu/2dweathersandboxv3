// Regression checks for bounded strike bloom and the preserved artwork timing.
// Run from the repository root: node tests/check-lightning-upstream-parity.js
'use strict';
const assert = require('assert');
const fs = require('fs');

const app = fs.readFileSync('app.js', 'utf8');
const bright = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8');
const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
const display = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');

// A strike must not feed the complete HDR scene to bloom at a fixed 2%. The
// bounded background/lightning isolation is the only bright-pass path now.
assert.doesNotMatch(bright, /lightningBloomParity/);
assert.doesNotMatch(bright, /sceneCol \* 0\.02/);
assert.doesNotMatch(post, /lightningBloomParity/);
assert.doesNotMatch(app, /lightningBloomParityForFrame/);
assert.match(bright, /vec3 lightning = sceneCol - background;/);
assert.match(bright, /lightningBloomMax/);
assert.match(post, /shapedBloom\(texture\(bloomTex/);
assert.match(app, /const lightningStateNeeded = !SETUP_MODE && \(lightningActiveForFrame \|\| lightningCoverageHeldForFrame\);/);
for (const program of ['isolateBrightPartsProgram', 'isolateBrightPartsGateProgram'])
  assert(app.includes(`getUniformLoc(${program}, 'lightningCoverageEnabled'), hasLightningCoverage`),
    program + ' must receive the real coverage-target state');

// A zero trunk does not mean the whole strike is over: forks remain visible during their fade.
assert.match(display, /float forkFade = 1\.0 - smoothstep\(0\.1, 1\.5, lightningTime - 1\.0\);[\s\S]*?if \(trunk <= 0\.0 && forkFade <= 0\.0\)/,
  'the zero-trunk fast path must wait until the fork fade is actually zero');
assert.doesNotMatch(display, /trunk <= 0\.0 && lightningTime >= 1\.5/,
  'the old guard discarded still-visible forks');

console.log('Bounded lightning bright pass, post composite, state wiring and fork-fade checks passed');

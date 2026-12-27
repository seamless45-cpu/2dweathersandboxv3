'use strict';
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js','utf8');
const scene = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag','utf8');
const bright = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag','utf8');
const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag','utf8');

assert.doesNotMatch(scene, /lightningBloomEnabled|lightningBloomLight/,
  'the disabled per-pixel chromatic-bloom accumulator is removed from the strike shader');
assert.match(scene, /lightningBloomOutput = vec4\(0\.0\)/,
  'the unused MRT slot remains explicitly zero for framebuffer compatibility');
assert.match(bright, /max\(peak - 1\.05, 0\.0\)/);
assert.doesNotMatch(bright, /lightningBloomTex/);
assert.match(post, /if \(bloomEnabled\)/);
assert.match(scene, /vec2 artwork = textureGrad\(lightningTex, lightningTexCoord, gradX, gradY\)\.rg;/);
assert.match(scene, /float trunk = boltTrunkCoverage\(artwork\.r, gradX, gradY\);/);
assert.match(scene, /sampleArtworkCoverage\(lightningTex, u, t, gradX, gradY\)/);
assert.match(scene, /textureGrad\(artworkTex, vec2\(u, t\), gradX, gradY\)\.r/);
assert.match(scene, /adaptedUpstreamArtwork\(u, t, gradX, gradY\)/);
assert.match(app, /configureLightningAnisotropy\(gl\)/);
assert.match(app, /gl\.clearBufferfv\(gl\.COLOR, 3, clearLightningBloom\)/);
assert.doesNotMatch(app, /lightningBloomEnabled|ensureLightningBloomTarget/,
  'there is no separate optional lightning-bloom attachment or always-false uniform');

// The shared scene/detail targets, rather than a second full-resolution bloom
// attachment, carry strike radiance into the common pyramid.
assert.match(app, /const lightningDetailTarget =/);
assert.match(app, /lightningDetailTarget\.lightningCoverageTexture/);
assert.doesNotMatch(bright + post + app, /lightningBloomParity/);
assert.match(bright, /vec3 lightning = sceneCol - background;/);
assert.match(bright, /lightningBloomMax/);
assert.match(post, /shapedBloom\(texture\(bloomTex/);
console.log('Shared upstream bloom, retained variant detail filtering and single-fetch artwork checks passed');

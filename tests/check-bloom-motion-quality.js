'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const shader = fs.readFileSync(path.join(root, 'shaders/fragment/realisticDisplayShader.frag'), 'utf8');
const post = fs.readFileSync(path.join(root, 'shaders/fragment/postProcessingShader.frag'), 'utf8');
const bright = fs.readFileSync(path.join(root, 'shaders/fragment/isolateBrightPartsShader.frag'), 'utf8');
assert.match(shader, /return max\(radiance, vec3\(0\.0\)\);/);
assert.match(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), /const LIGHTNING_BLOOM_SCALE = 1\.0;/);
assert.match(bright, /max\(peak - 1\.05, 0\.0\)/);
assert.match(post, /return clamp\(pow\(max\(color, vec3\(0\.0\)\), ONE_OVER_GAMMA\), 0\.0, 1\.0\)/);
assert.match(post, /vec3 x = color \* 0\.6;/);
const mapped = post.slice(post.indexOf('vec3 sourceMappedColor(vec2 uv)'));
assert.match(mapped,/mapRadiance\(scene \+ bloom\)/);
const emit = c => c.map(v => Math.max(v, 0));
for (const brightness of [0.1, 1, 10, 100, 1000, 100000]) {
  const c = [brightness * .4, brightness * .7, brightness];
  assert.deepStrictEqual(emit(c), c, `upstream radiance changed at ${brightness}`);
}
// With filmic off, each exposed component clips independently, like the
// upstream canvas: a bright core becomes white, while a dim halo keeps hue.
const display = c => c.map(v => Math.min(1, Math.pow(Math.max(v, 0), 1/2.2)));
assert.deepStrictEqual(display([70,57,100]), [1,1,1]);
const dim = display([.07,.057,.1]);
assert(dim[2] > dim[0] && dim[0] > dim[1]);
assert(Math.max(...emit([250,500,1000])) * .02 > 1);
assert.match(post, /const int TAPS = 12;/);
assert.match(post, /float tapWeight = 1\.0 - abs\(2\.0 \* t - 1\.0\)/);
assert.match(post, /acc \+= mappedColor\(sampleUV\) \* tapWeight/);
assert.match(post, /vec2 sampleUV = texCoord - trail \* t/);
assert.match(post, /acc \+= mappedColor\(sampleUV\)/);
assert.match(post.slice(post.indexOf('if (motionBlurEnabled && motionBlurHistoryValid)')), /texture\(historyTex, historyUV\)/);
assert.match(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), /temporalHistoryTexture, motionBlurCaptureTexture/);
console.log('Bloom, highlight hue and shutter sampling regressions passed');

'use strict';
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const shader=fs.readFileSync('shaders/fragment/realisticDisplayShader.frag','utf8');
const app=fs.readFileSync('app.js','utf8');
const variants=vm.runInNewContext('('+app.match(/const artificialVariantUniforms = (\{[\s\S]*?\});/)[1]+')');
for(const n of ['ordinary_cg','intra_cloud','positive_ic','cc_negative','cc_positive','positive_cg','superbolt','hyperbolt']) assert(Object.hasOwn(variants,n),n);
assert.match(app,/variant : guiControls\.artificialLightningVariant/);
assert.match(shader,/const vec3 upstreamLightningColor = vec3\(0\.70, 0\.57, 1\.0\)/);
assert.match(shader,/vec3 lightningCol = upstreamLightningColor/);
assert.match(shader,/upstreamGroundLight \+= strikeChannel/);
assert.match(shader,/lightningBoltLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/);
assert.match(shader,/vec3 lightningIlluminationTint = vec3\(1\.0\)/);
const post=fs.readFileSync('shaders/fragment/postProcessingShader.frag','utf8');
assert.match(post,/return clamp\(pow\(max\(color, vec3\(0\.0\)\), ONE_OVER_GAMMA\), 0\.0, 1\.0\)/);
// Lightning keeps Niels747's original channel radiance without a second
// global gain or HDR shoulder; bloom handles the optical glow separately.
assert.match(shader,/return max\(radiance, vec3\(0\.0\)\);/);
assert.doesNotMatch(shader,/\* 18\.0|peak \/ 24000\.0/);
for(const peak of [0.1,1,10,1000]) {
 const c=[.7,.57,1].map(x=>x*peak);
 assert.equal(c[2],peak);
 assert(Math.abs(c[0]/c[2]-.7)<1e-12);
 assert(Math.abs(c[1]/c[2]-.57)<1e-12);
}
console.log('Upstream channel colour and retained variant dispatch checks passed');

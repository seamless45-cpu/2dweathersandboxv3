'use strict';
const assert=require('assert'),fs=require('fs');
const shader=fs.readFileSync('shaders/fragment/realisticDisplayShader.frag','utf8');
assert.match(shader,/const vec3 upstreamLightningColor = vec3\(0\.70, 0\.57, 1\.0\)/);
assert.match(shader,/lightningBoltLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/);
assert.doesNotMatch(shader,/apparentChannelColor|whiteCore/);
console.log('Lightning channels take their type colour at full radiance rather than added white cores');

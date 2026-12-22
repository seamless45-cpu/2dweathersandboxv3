'use strict';
const assert = require('assert');
const fs = require('fs');
const display = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag','utf8') + '\n' + fs.readFileSync('shaders/fragment/lightningRenderStateShader.frag','utf8');
const common = fs.readFileSync('shaders/common.glsl','utf8');
const location = fs.readFileSync('shaders/fragment/lightningLocationShader.frag','utf8');
const ground = display.slice(display.indexOf('vec3 displayLightning('),display.indexOf('vec3 displayFlash('));
// Coverage comes from the red channel, which the worker cut at 0.95 before filtering, so
// mips average the channel instead of erasing it. (Niels747 reads level 0 only, which aliases.)
assert.match(ground,/float trunk = boltTrunkCoverage\(textureGrad\(lightningTex, lightningTexCoord, gradX, gradY\)\.r, gradX, gradY\);/);
// Forks alone are read at level 0: they are thinner and dimmer than the cut.
assert.equal((ground.match(/textureLod\(lightningTex/g)||[]).length,1);
assert.match(ground,/float forks = clamp\(\(texel\.g - texel\.r - threshold\)/);
assert.match(ground,/const float returnThreshold = 0\.95/);
assert.doesNotMatch(ground,/leaderFootprint|leaderScale|texture\(lightningTex/);
assert.match(ground,/const float branchShowFactor = 2\.5/);
assert.match(ground,/const float leaderBrightness = 50000\.0/);
assert.match(ground,/const float mainBoltBrightness = 100000\.0/);
assert.doesNotMatch(ground,/boltCloseUpCoverage|boltDetailNoise/);
assert.match(ground,/pixVal = trunk \* \(1\.0 - returnThreshold\);/);
assert.match(ground,/pixVal = sampledStrikeCoverage \* \(1\.0 - threshold\) \* leaderBrightness/);
assert.doesNotMatch(ground,/groundChannelStage|fractalLateralJag|ccEvalBranch/);
assert.match(display,/float T0 = time - 1\.0/);
assert.match(display,/ordinaryCG && lightningTime <= 1\.0/);
assert.match(common,/return end \+ \(ordinaryCG && strike\[START_ITERNUM\] > 0\.0 \? 5\.0 : 0\.0\)/);
assert.match(common,/float end = parentStrikeAnimEnd\(strike, meta\)/);
assert.match(location,/sameNaturalStrike\(data, meta, incoming, isArtificial, iterNum, texelSize\)/);
assert.match(location,/age > 0\.0 && age <= 2\.0/);
assert.match(location,/lessThanEqual\(originDifference, cellSize \* 0\.25\)/);
const same=(d,m,n,manual,now,cell)=>!manual && !(m.z < -.5 || m.z >= 10) && d.start>0 && now-d.start>0 && now-d.start<=2 && Math.abs(m.x-n.x)<=cell[0]*.25 && Math.abs(d.y-n.y)<=cell[1]*.25;
const d={start:100,y:.6},m={x:.3,z:0},cell=[.01,.01];
assert(same(d,m,{x:.3,y:.6},false,101,cell));
assert(same(d,m,{x:.302,y:.6},false,102,cell));
assert(!same(d,m,{x:.31,y:.6},false,101,cell));
assert(!same(d,m,{x:.3,y:.61},false,101,cell));
assert(!same(d,m,{x:.3,y:.6},false,103,cell));
assert(!same(d,m,{x:.3,y:.6},true,101,cell));
assert(!same(d,{x:.3,z:-1},{x:.3,y:.6},false,101,cell));
console.log('Upstream leader, cutoff, slot lifetime and natural duplicate guard checks passed');

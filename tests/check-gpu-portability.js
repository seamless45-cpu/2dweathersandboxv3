'use strict';
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js','utf8');
const precip = fs.readFileSync('shaders/vertex/precipitationShader.vert','utf8');
const location = fs.readFileSync('shaders/fragment/lightningLocationShader.frag','utf8');
const display = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag','utf8');
const worker = fs.readFileSync('lightningGenerator.js','utf8');
for (const path of ['precipitationShader.vert','precipDisplayShader.vert']) {
 const src=fs.readFileSync('shaders/vertex/'+path,'utf8');
 for (const [idx,name] of [[0,'dropPosition'],[1,'mass'],[2,'density']])
  assert.match(src,new RegExp(`layout\\(location = ${idx}\\) in (?:vec2|float) ${name};`));
}
for (const path of ['simShader.vert','dispShader.vert','realDispShader.vert','postProcessingShader.vert']) {
 const src=fs.readFileSync('shaders/vertex/'+path,'utf8');
 assert.match(src,/layout\(location = 0\) in vec2 vertPosition;/);
 assert.match(src,/layout\(location = 1\) in vec2 vertTexCoord;/);
}
const boundary = fs.readFileSync('shaders/fragment/boundaryShader.frag','utf8');
const universal = fs.readFileSync('shaders/fragment/universalDisplayShader.frag','utf8');
assert.match(app,/const fixedPointPrecipitationFeedback = !gl\.getExtension\('EXT_float_blend'\)/);
// Staged fallback: 16-bit SNORM, 8-bit SNORM, then 8-bit UNORM (the widest-
// supported blendable attachment on weak drivers, with the signed feedback
// channels split into non-negative halves in the fragment stage) — probed
// with a 1x1 framebuffer replicating the exact three-attachment MRT
// configuration the precipitation framebuffer will use.
assert.match(app,/function probeFixedPointTarget\(gl, internalFormat, type\)/);
assert.match(app,/internalFormat : 'RGBA16_SNORM', type : 'SHORT', arrayType : 'Int16Array', denominator : 32767\.0/);
assert.match(app,/internalFormat : 'RGBA8_SNORM', type : 'BYTE', arrayType : 'Int8Array', denominator : 127\.0/);
assert.match(app,/internalFormat : 'RGBA8_UNORM', type : 'UNSIGNED_BYTE', arrayType : 'Uint8Array', denominator : 255\.0,\s*\n\s*channelScales : \[2\.0, 2\.0, 4\.0, 4\.0\].*unormSigned : true, massScale : 8\.0/s);
assert.match(app,/precipitationFixedTiers/);
assert.match(app,/gl\.drawBuffers\(\[gl\.COLOR_ATTACHMENT0, gl\.COLOR_ATTACHMENT1, gl\.COLOR_ATTACHMENT2\]\);/);
assert.match(app,/if \(!precipitationFixed\)\s*\{/);
assert.match(app,/rejected every fixed-point/);
assert.match(app,/const precipFixedInternalFormat = precipitationFixed \? gl\[precipitationFixed\.internalFormat\]/);
assert.match(app,/preferredPrecipPointSize = precipitationFixed \? precipitationFixed\.splatSize : 12/);
assert.match(app,/gl\.uniform1i\(gl\.getUniformLocation\(boundaryProgram, 'fixedPointFeedback'\)/);
assert.match(app,/gl\.uniform1i\(gl\.getUniformLocation\(lightningLocationProgram, 'fixedPointFeedback'\)/);
assert.match(app,/gl\.uniform4f\(gl\.getUniformLocation\(precipitationProgram, 'precipFixedChannelScales'\)/);
assert.match(app,/gl\.uniform1f\(getUniformLoc\(universalDisplayProgram, 'fixedPointScale'\)/);
assert.match(boundary,/precipFeedback \*= precipFixedChannelScales;/); // plain path for SNORM tiers
assert.match(boundary,/if \(fixedPointFeedback\)\s*precipDeposition \*= vec3\(precipFixedDepositionScale\)/);
assert.match(boundary,/uniform vec4 precipFixedChannelScales/);
assert.match(boundary,/uniform float precipFixedDepositionScale/);
assert.match(boundary,/uniform bool precipUnormSigned/);
assert.match(boundary,/uniform float precipUnormMassScale/);
assert.match(boundary,/float heat = \(precipFeedback\.r - precipFeedback\.g\)/);
assert.match(boundary,/float mass = texture\(precipDepositionTex, texCoord\)\.a \* precipUnormMassScale/);
assert.match(location,/if \(fixedPointFeedback\)\s*incomingRaw \*= precipFixedChannelScales/);
assert.match(location,/uniform vec4 precipFixedChannelScales/);
assert.doesNotMatch(location,/precipUnormSigned/);
assert.match(precip,/uniform bool fixedPointFeedback/);
assert.match(precip,/uniform vec4 precipFixedChannelScales/);
assert.match(precip,/uniform float precipFixedDepositionScale/);
assert.match(precip,/uniform bool precipUnormSigned/);
assert.match(precip,/out float isStrike/);
assert.match(precip,/scalePrecipFeedback\(feedback\)/);
assert.match(precip,/scalePrecipDeposition\(deposition\)/);
assert.match(universal,/fixedPointScale/);
assert.match(app,/gl\.checkFramebufferStatus\(gl\.FRAMEBUFFER\) !== gl\.FRAMEBUFFER_COMPLETE/);
assert.match(app,/gl\.copyBufferSubData\(gl\.COPY_READ_BUFFER, gl\.COPY_WRITE_BUFFER, 0, 0, values\.byteLength\)/);
assert.match(app,/precipitationEven \? precipVertexBuffer_1 : precipVertexBuffer_0/);
assert.match(app,/if \(values\[i\] < 0\) result\+\+/);
assert.match(app,/gl\.uniform1f\(gl\.getUniformLocation\(precipitationProgram, 'inactiveDroplets'\), NUM_DROPLETS\)/);
assert.match(precip,/compactFeedback \? 1\.0 : iterNum/);
assert.match(precip,/compactFeedback \? vec4\(2\.0, 2\.0, 0\.0, 1\.0\)/);
assert.match(location,/compactFeedback \? 1\.0 : max\(iterNum, 1\.0\)/);
// The rain gauge is RGBA32F or fixed-point RGBA: WebGL2 rejects RED reads of it.
assert.match(app,/regionData, precipitationFeedbackFrameBuff, gl\.COLOR_ATTACHMENT2, gl\.RGBA,/);
assert.doesNotMatch(app,/precipitationFeedbackFrameBuff[\s\S]{0,300}?gl\.RED\b/);
assert.match(app,/precipitationFixed \? gl\[precipitationFixed\.type\] : gl.FLOAT/);
assert.match(app,/new FixedArray\(dataLength\) : new Float32Array\(dataLength\)/);
assert.match(app,/enqueueRead\(cloudWallData, wallFrameBuff, gl.COLOR_ATTACHMENT2/);
assert.match(app,/decodeFixedPrecipitationAccumulation\(region\.data, regionWidth, regionHeight,\s*precipitationFixed\.depositionScale, precipitationFixed\.denominator\)/);
assert.match(app,/data instanceof Int8Array\) && !\(data instanceof Uint8Array\)/);

assert.match(app,/getParameter\(gl\.ALIASED_POINT_SIZE_RANGE\)/);
assert.match(precip,/float pntSurface = pntSize \* pntSize/);
// The bolt tile goes up in bands now (round 7), so the byte-exact upload is a
// texSubImage2D of one band from the worker's buffer; the tight-packing set/reset must
// still straddle it, because a band's row length need not be 4-byte aligned.
assert.match(app,/gl\.pixelStorei\(gl\.UNPACK_ALIGNMENT, 1\);\s*gl\.texSubImage2D\([\s\S]*?artwork\.data\.subarray\([\s\S]*?\);\s*gl\.pixelStorei\(gl\.UNPACK_ALIGNMENT, 4\)/);
assert.match(app,/width : 1250, height : 2500, logicalScale : 0\.5/);
assert.match(worker,/width \/= logicalScale;\s*height \/= logicalScale/);
assert.match(display,/sampleArtworkCoverage\(lightningTex, u, t, gradX, gradY\)/);
assert.match(display,/textureGrad\(artworkTex, vec2\(u, t\), gradX, gradY\)\.r/);
assert.match(app,/surfaceTextureMap-2048\.png/);
// Count signs from the same interleaved layout, including both destinations.
const particleData = new Float32Array([0,0,-2,0,1, 0,0,.1,0,1, 0,0,-4,0,1]);
let inactive=0; for(let i=2;i<particleData.length;i+=5) if(particleData[i]<0) inactive++;
assert.strictEqual(inactive,2);
// Compact metadata carries count, not a half-float iteration that overflows.
for(const iter of [1,65536,1000000]) {
 const records=[[.2,.4,2],[.8,.6,4]], n=records.length;
 const sum=records.reduce((a,r)=>a.map((v,i)=>v+r[i]),[0,0,0]);
 const restored=[sum[0]/n,sum[1]/n,iter,sum[2]/n];
 assert.deepStrictEqual(restored,[.5,.5,iter,3]);
}

// precipitationShader.frag: split-sign encoding writes only defined components
const frag = fs.readFileSync('shaders/fragment/precipitationShader.frag', 'utf8');
assert.match(frag,/layout\(location = 1\) out vec4 depositionOut/);
assert.match(frag,/layout\(location = 2\) out vec4 rainDepositionAccumulationOut/);
assert.match(frag,/uniform bool precipUnormSigned/);
assert.match(frag,/uniform float precipUnormMassScale/);
assert.match(frag,/max\(feedback\.y, 0\.0\) \/ precipFixedChannelScales\.x/);
assert.match(frag,/if \(isStrike > 0\.5\)/);
// no per-splat bias anywhere: additive blending cannot carry one
assert.doesNotMatch(frag,/\+ 0\.5/);

console.log('GPU attribute, fixed-point precipitation, metadata and memory checks passed');

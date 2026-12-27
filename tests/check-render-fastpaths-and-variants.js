'use strict';
const assert = require('assert');
const fs = require('fs');

const app = fs.readFileSync('app.js', 'utf8');
const common = fs.readFileSync('shaders/common.glsl', 'utf8');
const commonDisplay = fs.readFileSync('shaders/commonDisplay.glsl', 'utf8');
const boundary = fs.readFileSync('shaders/fragment/boundaryShader.frag', 'utf8');
const advection = fs.readFileSync('shaders/fragment/advectionShader.frag', 'utf8');
const sky = fs.readFileSync('shaders/fragment/skyBackgroundDisplayShader.frag', 'utf8');
const realistic = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
const iso = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8');
const lightActive = fs.readFileSync('shaders/fragment/lightningActiveShader.frag', 'utf8');

// Shader variant infrastructure & dynamic uniform caching
assert.match(app, /function compileFragmentVariant\(/);
assert.match(app, /const advectionVariants = new Array\(16\)\.fill\(null\);/);
assert.match(app, /function syncAdvectionDynamicUniforms\(/);
assert.match(app, /function selectAdvectionProgram\(/);
assert.match(app, /const boundaryVariants = new Array\(32\)\.fill\(null\);/);
assert.match(app, /function syncBoundaryDynamicUniforms\(/);
assert.match(app, /function selectBoundaryProgram\(/);
assert.match(app, /const skyVariants = new Array\(4\)\.fill\(null\);/);
assert.match(app, /function syncSkyDynamicUniforms\(/);
assert.match(app, /function selectSkyBackgroundDisplayProgram\(/);
assert.match(app, /const realisticDisplayVariantsByKey = new Map\(\);/);
assert.match(app, /const subsurfaceDisplayProgram = getRealisticDisplayVariant\(\['SUBSURFACE_ONLY_DISPLAY', 'SINGLE_MRT_DISPLAY'\], true\);/); // startup program: compiled before the first frame
assert.match(app, /const subsurfaceDisplayCoverageProgram = getRealisticDisplayVariant\(\['SUBSURFACE_ONLY_DISPLAY'\], true\);/);
// Round 9: the post pass has a fixed full/fast pair, both linked at load. The full
// shader's optional paths remain runtime uniforms; the fast main shares its mapping
// functions. No frame can compile a post-processing shader - see the hitch checks.
assert.doesNotMatch(app, /postProcessingVariants/);
// Round 9: bloom and lightning coverage are runtime uniforms in the post pass, not
// compile-time keys - coverage flips around every strike, and a key that flips is a
// program (and, if unbuilt, a synchronous compile) at the start of a strike.
assert.doesNotMatch(app, /DISABLE_BLOOM_POST/);
assert.doesNotMatch(app, /DISABLE_LIGHTNING_COVERAGE_POST/);

// GPU occlusion gates & resets
assert.match(app, /const isolateBrightPartsGateProgram = compileFragmentVariant\(/);
assert.match(app, /const lightningActiveGateProgram = compileFragmentVariant\(/);
assert.match(app, /function resetDrawGateQueries\(\)/);
assert.match(app, /precipFeedbackActiveDetected = true;/);
assert.match(app, /const pq = drawGateQuerySupported && !precipQueryPending && i === numIterations - 1 \? precipQuery : null;/);
assert.match(app, /const canSkipPrecipBnd =/);

// Built/fire wall tracking across setupTextures, brush tools, crash, and lightning
assert.match(app, /for \(let k = 0; k < initialWallTex\.length; k \+= 4\)/);
assert.match(app, /if \(inputType === 13\)\s*\n\s*hasFireOrBuiltWalls = true;/);
assert.match(app, /else if \(inputType === 14 \|\| inputType === 16\) \{[\s\S]*?hasFireOrBuiltWalls = true;[\s\S]*?hasUrbanIndusWalls = true;/);
assert.match(app, /else if \(inputType === 15\) \{[\s\S]*?hasFireOrBuiltWalls = true;[\s\S]*?hasRunwayWalls = true;/);
assert.match(app, /inputType === 3 && !ctrlPressed && guiControls\.brushIntensity > 4\.5/);
assert.match(app, /if \(lightningActiveForFrame\)\s*\n\s*fireOrBuiltTransient = true;/);
assert.doesNotMatch(app, /lightningActiveForFrame[\s\S]{0,160}lastLightningSlotIter \+ 8/,
  'clear-sky frames must not falsely latch lightningActiveForFrame via lastLightningSlotIter');

// Ambient half-res pyramid & subsurface split
assert.match(app, /for \(let i = 1; i < 80; i\+\+\)/);
assert.match(app, /for \(let i = \(blurTimes === 0 \? 0 : 1\); i < ambientLightFBOs\.length; i\+\+\)/);
assert.match(app, /const canSplitSubsurface = !SETUP_MODE && hasValidBand && simBottomPx > 0 && simBottomPx < bandTopPx && cursorType === 0;/);
assert.match(app, /const skyScissorActive = !SETUP_MODE && skyCoversViewport && hasValidBand && simBottomPx > 1;/);

// Shader optimizations & widened funnelSizeParam > 0.0
assert(!/\/\s*resolution/.test(common.slice(common.indexOf('vec4 bilerp('), common.indexOf('vec4 getWallCol('))));
assert.match(commonDisplay, /if \(nearestWall\[1\] >= 3\)/);
assert.match(advection, /#ifndef DISABLE_USER_INPUT_ADV/);
assert.match(advection, /#ifndef DISABLE_AIRPLANE_ADV/);
assert.match(advection, /#ifndef DISABLE_SOUNDING_ADV/);
assert.match(advection, /#ifndef DISABLE_GLOBAL_EFFECTS_ADV/);
assert.match(boundary, /#ifndef DISABLE_PRECIP_BND/);
assert.match(boundary, /#ifndef DISABLE_LIGHTNING_SLOTS_BND/);
assert.match(boundary, /#ifndef DISABLE_RODS_BND/);
assert.match(boundary, /#ifndef DISABLE_TORNADO_BND/);
assert.match(boundary, /#ifndef DISABLE_BUILT_WALLS_BND/);
assert.match(common, /vec4 tornadoFunnelGeometry\(float strength, float funnelSizeParam, float vort\)/);
assert.match(common, /mix\(2\.2, 7\.2, growth\)/);
assert.match(common, /mix\(6\.5, 15\.0, growth\)/);
assert.match(boundary, /tornadoFunnelGeometry\(strength, funnelSizeParam, vorticity\)/);
assert.match(sky, /#ifndef DISABLE_LIGHTNING_COVERAGE_SKY/);
assert.match(sky, /#ifndef DISABLE_AIRPLANE_SKY/);
assert.match(realistic, /#ifdef SUBSURFACE_ONLY_DISPLAY/);
assert.match(realistic, /#ifdef DISABLE_SUBSURFACE_DISPLAY/);
assert.match(realistic, /#ifdef DISABLE_ABOVE_SKY_DISPLAY/);
assert.match(realistic, /#ifndef DISABLE_URBAN_INDUS_DISPLAY/);
assert.match(realistic, /#ifndef DISABLE_RUNWAY_DISPLAY/);
assert.doesNotMatch(post, /#ifndef DISABLE_BLOOM_POST/);
assert.match(post, /if \(bloomEnabled\) \{/);
assert.match(iso, /#ifdef BLOOM_DISCARD_DARK/);
assert.match(lightActive, /#ifdef DISCARD_QUIET/);

console.log('Render fastpaths, shader variant plumbing, draw gates, built-wall tracking, and funnel width checks passed');

const fs = require('fs');
const assert = require('assert');

const app = fs.readFileSync('app.js', 'utf8');
const scene = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const illumination = fs.readFileSync('shaders/fragment/lightningIlluminationShader.frag', 'utf8');
const worker = fs.readFileSync('sw.js', 'utf8');

assert.match(app, /'lightningIlluminationShader\.frag'/, 'the illumination shader is loaded');
assert.match(app, /OPTIONAL_SHADER_FILES = new Set\(\[[^\]]*'lightningIlluminationShader\.frag'/, 'a shader-fetch or compile failure degrades to the original lighting path');
assert.match(app, /Lightning illumination pass disabled; preserving the full-resolution lighting fallback/, 'a program-link failure does not block startup');
assert.match(app, /createProgram\(realDispVertexShader, lightningIlluminationShader\)/, 'the pass uses the realistic display vertex shader');
assert.match(app, /LIGHTNING_ILLUMINATION_SCALE = 0\.5/, 'the illumination cache is half resolution');
assert.match(app, /new FBO\(width, height, gl\.RGBA16F, gl\.RGBA, gl\.HALF_FLOAT, gl\.LINEAR\)/, 'the cache stores an HDR field with linear sampling');
assert.match(app, /lightningIlluminationTarget && lightningStateNeeded/, 'the expensive pass only runs for a live/held strike');
assert.match(app, /getUniformLoc\(prog, 'lightningIlluminationEnabled'\),\s*lightningIlluminationUpdatedThisFrame && !!lightningIlluminationTarget \? 1 : 0/, 'the scene only samples a freshly rendered cache');
assert.match(app, /lightningIlluminationSceneTexelSize/, 'the scene samples the cache in screen coordinates');
assert.match(app, /lightningIlluminationTarget\s*\?\s*lightningIlluminationTarget\.texture\s*:\s*baseTexture_1/, 'the fallback sampler never aliases the active HDR render target');
assert.match(scene, /if \(!lightningIlluminationEnabled\) \{[\s\S]*lightningOnLightBrightness/, 'the original full-resolution path remains as fallback');
assert.match(scene, /texture\(lightningIlluminationTex,\s*gl_FragCoord\.xy \* lightningIlluminationSceneTexelSize\)/, 'the scene samples the precomputed light field');
assert.match(illumination, /for \(int slot = 0; slot < LIGHTNING_SLOTS; slot\+\+\)/, 'the pass evaluates active strike slots');
assert.match(illumination, /texelFetch\(lightningActiveTex, ivec2\(0, 0\), 0\)/, 'the pass exits when the strike gate is empty');
assert.match(worker, /'\.\/shaders\/fragment\/lightningIlluminationShader\.frag'/, 'the shader is available to offline installs');
assert.match(app, /ensureLightningIlluminationTarget\(hdrFBO \|\| sceneHdrFBO\)/,
  'the illumination cache must follow the stable ordinary HDR target, not alternate sizes on every strike');
assert.match(scene, /vec3 lightningIlluminationTint = look\.rgb/);
assert.match(scene, /onLight \+= lightningIlluminationTint \* lightningOnLight/);
assert.match(scene, /texture\(lightningIlluminationTex,[\s\S]*?\)\.rgb/);
assert.match(illumination, /vec3 illumination = vec3\(0\.0\)/);
assert.match(illumination, /strikeTint = colorState\.rgb/);
assert.match(illumination, /strikeTint = planckBlackbody\(strikeKelvin\)/);
assert.match(illumination, /illumination \+= strikeTint \* strikeLight/);
assert.match(illumination, /illuminationOutput = vec4\(illumination, 1\.0\)/);

console.log('Lightning RGB illumination pass, wiring and fallback checks passed.');

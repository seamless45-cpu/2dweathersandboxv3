// Tornado feature consistency harness.
//
// Tornadoes share the rod-pipeline infrastructure on the GPU (a slot texture,
// uploaded uniforms, a display block) but their physics lives in two places:
// boundaryShader.frag (Rankine-vortex circulation: boundary-layer inflow,
// cyclostrophic suction, a stretched core updraft, debris at the tip) and
// realisticDisplayShader.frag (the tapered condensation tube, wall cloud and
// debris staining). The genesis path is a CPU scan over the whole world each
// interval: deep convection + boundary-layer wind shear + low-level rotation,
// all three required. This suite pins both sides of that contract so a future
// refactor can't silently turn the tornado into an ordinary brush.
//
// Usage: node tests/check-tornado.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const appSource = read('app.js');
const boundaryShader = read('shaders/fragment/boundaryShader.frag');
const displayShader = read('shaders/fragment/realisticDisplayShader.frag');
const commonDisplay = read('shaders/commonDisplay.glsl');
const indexHtml = read('index.html');

let passed = 0, failed = 0;
function check(name, condition, detail) {
  if (condition) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (detail ? '\n     ' + detail : '')); }
}

/* ------------------------------------------------------------------ the tool */

check('the Tornado tool exists in the tool list',
  /'Tornado'\s*:\s*'TOOL_TORNADO'/.test(appSource));
check('clicking roots a funnel on the terrain; right-click/shift-click removes it',
  /e\.button == 2 && !SETUP_MODE && guiControls\.tool == 'TOOL_TORNADO'/.test(appSource) &&
  /TOOL_TORNADO' && event\.changedTouches\.length/.test(appSource) &&
  /placeTornadoAtClientPoint\(event\.changedTouches\[0\]\.clientX/.test(appSource));
check('the contextmenu handler no longer fights the tornado tool',
  /'TOOL_TORNADO'\)\s*\n\s*e\.preventDefault\(\)/.test(appSource));
check('placement refuses clicks in the high sky and caps active vortices',
  /const maxAirCells = Math\.max\(3, Math\.round\(sim_res_y \* 0\.05\)\); \/\/ refuse clicks in the high sky/.test(appSource) &&
  /MAX_TORNADOES = 4/.test(appSource) &&
  /tornadoes\.length >= MAX_TORNADOES/.test(appSource));
check('placement requires real terrain under the axis',
  /function spawnTornado[\s\S]{0,600}?findTerrainSurfaceCell/.test(appSource));

/* ------------------------------------------------- genesis (formation scan) */

check('the genesis scan reads cloud depth, wind shear, low-level rotation and terrain',
  /readBuffer\(gl\.COLOR_ATTACHMENT1\); \/\/ water: cloud water in \.g/.test(appSource) &&
  /readBuffer\(gl\.COLOR_ATTACHMENT0\); \/\/ base: horizontal wind in \.r/.test(appSource) &&
  /curlFrameBuff[\s\S]{0,120}?gl\.RED, gl\.FLOAT/.test(appSource) &&
  /COLOR_ATTACHMENT2/.test(appSource));
check('formation is gated on BOTH shear and rotation — one ingredient is never enough',
  /const shearThreshold = 0\.045 - 0\.031 \* sensitivity;/.test(appSource) &&
  /const rotationThreshold = 0\.0016 - 0\.0011 \* sensitivity;/.test(appSource) &&
  /best\.shear < shearThreshold \|\| best\.rotation < rotationThreshold/.test(appSource));
check('only deep convection qualifies as a parent storm',
  /if \(cloudBase < 0 \|\| cloudCells < 6 \|\| cloudMax < 0\.40\) continue; \/\/ no deep convection/.test(appSource));
check('sensitivity shifts the genesis bar but never disables shear OR rotation',
  /const sensitivity = clamp\(Number\(guiControls\.tornadoSensitivity\) \|\| 0, 0, 100\) \/ 100;/.test(appSource));
check('sensitivity defaults into guiControls_default so old save files keep working',
  /tornadoFormation : true,/.test(appSource) && /tornadoSensitivity : 50,/.test(appSource));
check('the toggle gates the scan outright',
  /if \(!guiControls\.tornadoFormation\) \{/.test(appSource));
check('existing funnels are re-pinned to the real cloud base and fed by the storm',
  /t\.topY = \(col\.cloudBase \+ 0\.5\) \/ sim_res_y;/.test(appSource) && /t\.fed = 0; \/\/ storm gone: spin it down/.test(appSource));

/* ------------------------------------------------------------ lifecycle */

check('stretching: spin-up outpaces spin-down (angular-momentum intensification)',
  /const rate = target > t\.strength \? 0\.016 : 0\.009;/.test(appSource));
check('starved funnels rope out and are dropped',
  /if \(strength < 0\.30\)\s*\n\s*halfWidth \*= mix\(0\.55, 1\.0, strength \/ 0\.30\);/.test(displayShader) &&
  /tornadoes = tornadoes\.filter\(t => t\.strength >= 0\.02 \|\| t\.age < 60\);/.test(appSource));
check('spawn strength is low; the storm does the intensifying',
  /spawnTornado\(xTexCoord, 0\.18\);/.test(appSource));

/* ------------------------------------------------------- GPU: the vortex */

check('the boundary pass declares the tornado slot uniforms',
  /uniform\s+sampler2D\s+tornadoDataTex;/.test(boundaryShader) &&
  /uniform\s+int\s+tornadoCount;/.test(boundaryShader));
check('the circulation is a Rankine vortex: solid-body core, 1/r skirt',
  /rCells < coreRadius\s*\?\s*rCells \/ coreRadius\s*:\s*coreRadius \/ max\(rCells, coreRadius\)/.test(boundaryShader));
check('boundary-layer inflow converges on the axis and fades with height',
  /float inflowH = clamp\(1\.0 - dyCells \/ max\(columnCells \* 0\.35, 3\.0\), 0\.0, 1\.0\);/.test(boundaryShader) &&
  /base\[VX\] -= swirlSign \* vTan \* inflowGain \* inflowH;/.test(boundaryShader));
check('cyclostrophic suction (v²/r) entrains air toward the axis',
  /float cyclo = vTan \* vTan \/ max\(rCells, 0\.8\) \* cycloGain/.test(boundaryShader) &&
  /base\[VX\] -= swirlSign \* min\(cyclo, 0\.06\);/.test(boundaryShader));
check('the core updraft grows with height — vortex stretching (∂w/∂z > 0)',
  /float stretch = mix\(0\.45, 1\.45, heightT \* heightT\);/.test(boundaryShader));
check('debris is injected at the tip into the existing smoke field',
  /float debrisHeight = max\(columnCells \* 0\.16, 2\.0\);/.test(boundaryShader) &&
  /water\[SMOKE\] = min\(water\[SMOKE\] \+ strength \* debrisRate \* \(0\.35 \+ loft\) \* groundFactor, 6\.0\);/.test(boundaryShader));
check('a slot with zero strength injects nothing',
  /if \(strength < 0\.02\)\s*\n\s*continue;/.test(boundaryShader) &&
  /if \(tornadoCount > 0\) \{/.test(boundaryShader));
check('injection stops beyond the funnel top (no ghost forces in the stratosphere)',
  /if \(dyCells < -0\.5 \|\| dyCells > columnCells \+ 2\.0\)\s*\n\s*continue;/.test(boundaryShader));

/* ----------------------------------------------------------- rendering */

check('the funnel widens toward the cloud base (trumpet) from a narrow tip',
  /float halfWidth = mix\(coreR \* 1\.35, coreR \* 3\.1, pow\(t, 1\.55\)\);/.test(displayShader));
check('heli striations advect downward with iterNum to sell the rotation',
  /float helix = sin\(dyCells \* 0\.85 \+ dxCells \* 0\.60 \+ iterNum \* 1\.9/.test(displayShader));
check('debris staining browns the tip; the wall cloud rides above the funnel',
  /\(1\.0 - t\) \* \(1\.0 - t\) \* 0\.55\); \/\/ debris staining/.test(displayShader) &&
  /Wall cloud: a scud-dark shelf right above the funnel/.test(displayShader));
check('the funnel composites through the shared premultiplied path',
  /opacity = mix\(opacity, 1\.0, funnelAlpha\);/.test(displayShader) &&
  /finalLight applies below, like clouds/.test(displayShader));

/* -------------------------------------------------- slot pipeline + UI */

check('the slot texture ships RGBA32F with (x, baseY, strength, cloudBase)',
  /tornadoDataBuffer\[i \* 4\] = t\.x;/.test(appSource) &&
  /tornadoDataBuffer\[i \* 4 \+ 2\] = clamp\(t\.strength, 0\.0, 1\.0\);/.test(appSource) &&
  /RGBA32F, MAX_TORNADOES, 1/.test(appSource));
check('boundary sees unit 11, the display pass sees unit 14',
  /uploadTornadoUniforms\(boundaryProgram, 11\)/.test(appSource) &&
  /uploadTornadoUniforms\(realisticDisplayProgram, 14\)/.test(appSource) &&
  /gl\.uniform1i\(locations\.data, unit\);/.test(appSource));
check('formation scan and lifecycle are pumped from the main loop',
  /updateTornadoes\(iterNum\);/.test(appSource) &&
  /tornadoFormationScan\(iterNum\);/.test(appSource));
check('the GUI shows the counter, a clear button, the formation toggle and sensitivity',
  /\.name\('Tornadoes'\)/.test(appSource) &&
  /\.name\('Clear Tornadoes'\)/.test(appSource) &&
  /\.name\('Tornado Formation \(Wind \+ Shear\)'\)/.test(appSource) &&
  /\.name\('Formation Sensitivity'\)/.test(appSource));
check('the Tornado cursor previews the funnel outline',
  /cursor\.w >= 7\./.test(commonDisplay) &&
  /TOOL_TORNADO'\) \{\s*\n\s*cursorType = 7\.0/.test(appSource) &&
  /cursorType >= 7\.0 \? 8\.0/.test(appSource));
check('the help text documents the Tornado tool and genesis',
  /<b>Tornado<\/b>/.test(indexHtml));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

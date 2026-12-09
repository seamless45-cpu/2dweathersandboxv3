// Vapor Generator tool consistency harness.
//
// The Vapor Generator is a mast you place on the terrain (like a Lightning
// Rod) whose tip emits water vapour. It is implemented as a fourth mast type
// in the shared rod-data pipeline: the lightning rod save/place/draw code
// paths stay shared, and the device type rides in rodDataTex.z:
//   0 = ordinary rod, 1 = super rod, 2 = lightning generator, 3 = vapor generator.
// This suite pins the wiring on both sides of that texture so the vapor vent
// can never quietly become a lightning rod (or vice versa).
//
// Usage: node tests/check-vapor-generator.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const appSource = read('app.js');
const boundaryShader = read('shaders/fragment/boundaryShader.frag');
const displayShader = read('shaders/fragment/realisticDisplayShader.frag');
const locationShader = read('shaders/fragment/lightningLocationShader.frag');
const commonDisplay = read('shaders/commonDisplay.glsl');
const uiSource = read('aero-ui.js');

let passed = 0, failed = 0;
function check(name, condition, detail) {
  if (condition) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (detail ? '\n     ' + detail : '')); }
}

/* ------------------------------------------------------------------ the tool */

check('the Vapor Generator tool exists in the tool list',
  /'Vapor Generator'\s*:\s*'TOOL_VAPOR_GENERATOR'/.test(appSource));
check('the contextmenu prevention routes the vapor tool like the rods',
  /if \(guiControls\.tool == 'TOOL_LIGHTNING_ROD' \|\| guiControls\.tool == 'TOOL_SUPER_LIGHTNING_ROD' \|\| guiControls\.tool == 'TOOL_LIGHTNING_GENERATOR' \|\| guiControls\.tool == 'TOOL_VAPOR_GENERATOR' \|\| guiControls\.tool == 'TOOL_TORNADO'\)\s*\n\s*e\.preventDefault\(\)/.test(appSource));
check('left click places, right click removes, touch places the vapor tool',
  (appSource.match(/guiControls\.tool == 'TOOL_VAPOR_GENERATOR'/g) || []).length >= 5);
check('placement stamps the mast with isVapor',
  /lightningRods\.push\(\{ x : rodX[^}]*isVapor : isVapor \}\)/.test(appSource));
check('the vapor tool places a vapor vent, not a rod or generator',
  /const isVaporTool = \(\) => guiControls\.tool == 'TOOL_VAPOR_GENERATOR'/.test(appSource) &&
  /isVaporTool\(\)\);/.test(appSource));
check('vapor generators and rods are removed independently of each other',
  /tryRemoveNearestLightningRod\(simXpos, simYpos, vaporOnly = false\)/.test(appSource) &&
  /if \(vaporOnly \? !rod\.isVapor : !!rod\.isVapor\)/.test(appSource));
check('placing a mast stores the vapor flag before uploading rod data',
  /isVapor : isVapor \}\)/.test(appSource));

/* --------------------------------------------------- the rod-data pipeline */

check('vapor generators ride rodDataTex with z = 3',
  /sorted\[i\]\.isVapor \? 3\.0 : \(sorted\[i\]\.isGenerator \? 2\.0 : \(sorted\[i\]\.isSuper \? 1\.0 : 0\.0\)\)/.test(appSource));
check('lightning capture already skips every non-ordinary mast type',
  /if \(rod\.z > 1\.5\) continue; \/\/ a lightning generator or vapor generator never collects/.test(locationShader));
check('the boundary pass samples the shared rod data texture',
  /uniform\s+sampler2D\s+rodDataTex/.test(boundaryShader) &&
  (appSource.match(/uploadLightningRodUniforms\(boundaryProgram\)/g) || []).length >= 1);

/* --------------------------------------------------------- the emission */

check('the boundary shader declares the vapor uniforms',
  /uniform\s+float\s+vaporIntensity01;/.test(boundaryShader) &&
  /uniform\s+float\s+vaporTipRadiusCells;/.test(boundaryShader) &&
  /uniform\s+float\s+rodHeight;/.test(boundaryShader));
check('the production radius is ~12 screen px, about 5 cells at the default grid',
  /const VAPOR_TIP_RADIUS_PX = 12;/.test(appSource) &&
  /VAPOR_TIP_RADIUS_PX \* \(sim_res_y \|\| 300\) \/ Math\.max\(displayHeightPx/.test(appSource));
check('vapor is emitted only inside the production disc around the tip',
  /float tipY = rodInfo\.y \+ rodHeight \* texelSize\.y;/.test(boundaryShader) &&
  /float distCells = length\(vec2\(dxCells, dyCells\)\);/.test(boundaryShader) &&
  /if \(distCells >= vaporTipRadiusCells\)\s*\n\s*continue;/.test(boundaryShader));
check('the disc has a smooth falloff, adds vapour, and pushes the plume up',
  /float weight = smoothstep\(vaporTipRadiusCells, 0\.0, distCells\);/.test(boundaryShader) &&
  /water\[TOTAL\] \+= vaporMassRate \* vaporIntensity01 \* weight;/.test(boundaryShader) &&
  /base\[VY\] \+= vaporBuoyancy \* vaporIntensity01 \* weight \* pushScale;/.test(boundaryShader));
check('only mast type 3 emits',
  /rodInfo\.z < 2\.5 \|\| rodInfo\.z >= 3\.5/.test(boundaryShader));
check('zero or missing intensity emits nothing',
  /if \(rodCount > 0 && vaporIntensity01 > 0\.0\) \{/.test(boundaryShader) &&
  (appSource.match(/vaporIntensity01/g) || []).length >= 2);
check('the emission lives inside the fluid branch, not in walls',
  (() => { const fluid = boundaryShader.indexOf('if (wall[DISTANCE] != 0) {');
           const emission = boundaryShader.indexOf('// Vapor generators: every placed vent');
           return fluid >= 0 && emission > fluid && emission - fluid < 20000; })());

/* ------------------------------------------------------- what it looks like */

check('vapor generators draw as banded vent stacks, not copper rods',
  /isVaporRod/.test(displayShader) &&
  /Aviation warning bands/.test(displayShader) &&
  /float bandPhase = step\(0\.5, fract\(alongRod \* 3\.5/.test(displayShader));
check('the vent has an open mouth and a steam shimmer',
  /Open vent mouth/.test(displayShader) && /steam shimmer/.test(displayShader));
check('lightning generators keep their dome and cannot be mistaken for vents',
  /isGeneratorRod = rodInfo\.z > 1\.5 && rodInfo\.z < 2\.5;/.test(displayShader));
check('the placement cursor previews the vent and the production disc',
  /VAPOR GENERATOR: cursor\.w >= 6/.test(commonDisplay) &&
  /cursor\.w >= 6\./.test(commonDisplay) &&
  /TOOL_VAPOR_GENERATOR'\) \{\s*\n\s*cursorType = 6\.0/.test(appSource));

/* ------------------------------------------------------------------ UI copy */

check('the vapor slider writes boundaryProgram directly',
  /'Vapor Intensity \(%\)'/.test(appSource) &&
  /vaporIntensity01'\), clamp\(guiControls\.vaporIntensity, 0\.0, 100\.0\) \/ 100\.0\)/.test(appSource));
check('a dedicated clear removes only vapor generators',
  /'Clear Vapor Generators'/.test(appSource) &&
  /lightningRods = lightningRods\.filter\(rod => !rod\.isVapor\)/.test(appSource));
check('the rod counter no longer counts vapor vents as masts',
  /if \(rod\.isVapor\) vapor\+\+;\s*\n\s*else masts\+\+;/.test(appSource));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

// Verification harness for the super land.
//
// Spec: a brown land wall type that is 10x more sensitive to sunlight, so it
// absorbs and produces more heat; it stores more heat and moisture and has more
// evaporation than ordinary land; it is painted with its own tool and never
// burns, so no fire rule applies to it.
//
// The model has no explicit heat capacity. "Stores more heat" is mapped to two
// things: it absorbs 10x the sunlight (more heat in) and it emits half the
// longwave of ordinary land (less heat out), so it keeps the heat it gets.
// Rain and melt soak in 3x as much; soil evaporation is 3x ordinary land.
//
// The GPU companion test, tests/gpu-super-land.js, checks the 10x sun ratio on
// the real boundary shader.
//
// Usage: node tests/check-super-land.js

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const appSource = read('app.js');
const common = read('shaders/common.glsl');
const advection = read('shaders/fragment/advectionShader.frag');
const boundary = read('shaders/fragment/boundaryShader.frag');
const realistic = read('shaders/fragment/realisticDisplayShader.frag');
const lighting = read('shaders/fragment/lightingShader.frag');
const humidity = read('shaders/fragment/humidityDisplayShader.frag');
const setup = read('shaders/fragment/setupShader.frag');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log('PASS ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (detail ? '\n     ' + detail : ''));
  }
}

/* --------------------------------------------------------------- wall type */

check('common.glsl defines WALLTYPE_SUPER_LAND 8 (fits the Int8 wall texture, no clash with other wall types)',
  /#define WALLTYPE_SUPER_LAND 8 \/\/ super land/.test(common) &&
  (() => {
    const ids = [...common.matchAll(/#define WALLTYPE_\w+ (\d+)\b/g)].map((m) => Number(m[1]));
    return ids.length === new Set(ids).size && ids.every((id) => id >= 0 && id <= 127);
  })());

check('common.glsl defines isGroundWall covering land and super land',
  /bool isGroundWall\(int t\) \{ return t == WALLTYPE_LAND \|\| t == WALLTYPE_SUPER_LAND; \}/.test(common));

check('setupShader (world generator) never makes super land',
  !/SUPER_LAND/.test(setup));

/* ------------------------------------------------------------- brush tool */

check('User Interaction tool dropdown exposes Super Land after Super Lake',
  /'Super Lake' : 'TOOL_SUPER_LAKE',\s*\n\s*'Super Land' : 'TOOL_SUPER_LAND',/.test(appSource));

check('super land brush paints inputType 25 (free slot after the super lake 24)',
  /else if \(guiControls\.tool == 'TOOL_SUPER_LAND'\)\s*\n\s*inputType = 25;/.test(appSource));

check('advectionShader turns inputType 25 into WALLTYPE_SUPER_LAND and sets it as a wall',
  /case 25:\s*\n\s*wall\[TYPE\] = WALLTYPE_SUPER_LAND;[^\n]*\n\s*setWall = true;/.test(advection));

/* -------------------------------------------- ground rules shared with land */

check('ground checks in advection, boundary and realistic display accept super land (isGroundWall)',
  (advection.match(/isGroundWall\(/g) || []).length >= 9 &&
  (boundary.match(/isGroundWall\(/g) || []).length >= 5 &&
  (realistic.match(/isGroundWall\(/g) || []).length >= 2);

check('the land colour, vegetation and drag rules apply to super land',
  /isGroundWall\(wall\[TYPE\]\)\s*\n?\s*\|\|\s*wall\[TYPE\] == WALLTYPE_FIRE\)\s*\n\s*surfaceDrag/.test(boundary) ||
  /else if \(isGroundWall\(wall\[TYPE\]\) \|\| wall\[TYPE\] == WALLTYPE_FIRE\)\s*\n\s*surfaceDrag/.test(boundary));

/* ----------------------------------------------- fire: ordinary land only */

check('ordinary land only: setting fire in advection (inputType 13) does not accept super land',
  /if \(wall\[DISTANCE\] == 0 && wall\[TYPE\] == WALLTYPE_LAND && wallAboveFire\[DISTANCE\] != 0 &&/.test(advection) &&
  !/isGroundWall\(wall\[TYPE\]\) && wallAboveFire/.test(advection));

check('ordinary land only: plane-crash fire does not accept super land',
  /if \(wall\[TYPE\] == WALLTYPE_LAND && wall\[VERT_DISTANCE\] == 0 &&/.test(advection));

check('ordinary land only: lightning strike ignition does not accept super land',
  /if \(!treeBurst && wall\[TYPE\] == WALLTYPE_LAND && strikeFireHash < 0\.1\)/.test(boundary));

check('ordinary land only: power-line ignition does not accept super land',
  /wall\[TYPE\] == WALLTYPE_LAND && wall\[VEGETATION\] >= 25\) \{ \/\/ ordinary land only: super land does not burn/.test(boundary));

/* --------------------------------- 10x sun, more heat and moisture, evaporation */

check('common.glsl gives super land its multipliers: sun 10x, IR 0.5x, moisture 3x, evaporation 3x',
  /#define SUPER_LAND_SUN_MULT 10\.0\b/.test(common) &&
  /#define SUPER_LAND_IR_MULT 0\.5\b/.test(common) &&
  /#define SUPER_LAND_MOISTURE_MULT 3\.0\b/.test(common) &&
  /#define SUPER_LAND_EVAP_MULT 3\.0\b/.test(common));

check('the sun term absorbs 10x on super land, after albedo, before the heating constant',
  /lightPower \*= \(1\. - albedoTotal\);\s*\n\s*if \(wall\[TYPE\] == WALLTYPE_SUPER_LAND\)\s*\n\s*lightPower \*= SUPER_LAND_SUN_MULT;[^\n]*\n\s*lightPower \*= lightHeatingConst;/.test(boundary));

check('super land keeps the land albedo (same soil and vegetation rules as land)',
  /if \(isGroundWall\(wall\[TYPE\]\)\s*\n#ifndef DISABLE_BUILT_WALLS_BND\s*\n\s*\|\| wall\[TYPE\] == WALLTYPE_FIRE/.test(boundary));

check('super land emits half the longwave of land in the IR budget (heat is kept)',
  /case WALLTYPE_SUPER_LAND:[^\n]*\n\s*IR_up = IR_emitted\(realTemp\) \* SUPER_LAND_IR_MULT;/.test(lighting));

check('super land soaks in 3x the rain and melt moisture',
  /float soilStorage = wall\[TYPE\] == WALLTYPE_SUPER_LAND \? SUPER_LAND_MOISTURE_MULT : 1\.0;/.test(boundary) &&
  /depositionMassToSoilWaterMm \* soilStorage, 0\.0, 1000\.0\)/.test(boundary));

check('super land evaporates 3x ordinary land in both the air layer and the surface layer',
  /\* \(wall\[TYPE\] == WALLTYPE_SUPER_LAND \? SUPER_LAND_EVAP_MULT : 1\.0\);/.test(boundary) &&
  (boundary.match(/SUPER_LAND_EVAP_MULT/g) || []).length === 2);

/* ------------------------------------------------------------- brown colour */

check('the realistic display renders super land brown, even where it is vegetated',
  /const vec3 superLandBrownCol = vec3\(0\.36, 0\.22, 0\.11\);/.test(realistic) &&
  /if \(wall\[TYPE\] == WALLTYPE_SUPER_LAND\)\s*\n\s*surfCol = mix\(surfCol, superLandBrownCol, 0\.75\);/.test(realistic));

check('the humidity display shows super land like land (same dark shade)',
  /case WALLTYPE_SUPER_LAND:\s*\n\s*case WALLTYPE_LAND:\s*\n\s*fragmentColor = vec4\(vec3\(0\.10\), 1\.\);/.test(humidity));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

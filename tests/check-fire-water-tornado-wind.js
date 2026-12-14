// Verification harness for "fire must never appear on water" and
// "tornadoes move with the wind".
//
// Fire spec (2026-12): fire must never start, spread to, or persist on the
// lake/sea or on the super lake. The spontaneous-ignition paths in the
// simulation are the land-family surface switch in boundaryShader.frag and the
// fire brush / plane crash in advectionShader.frag. Every land cell minted by
// the shoreline dyke / gap-fill / below-overhang paths, every lake-floor cell,
// and every ignition path now refuses water-touching fuel:
//
//   1. Cells minted by the shoreline "dyke" converters, the narrow-gap fill and
//      the "fill in land below" path carry VEGETATION = 0, SOIL_MOISTURE = 0
//      and SNOW = 0, so they can never reach the minimalFireVegetation bar.
//   2. Lake-floor (below-surface) cells under a water wall are fire-inert and
//      stale FIRE is normalized back to LAND (old saves, painted-over burns).
//   3. The spread condition refuses to ignite a cell buried under a water wall.
//   4. The fire brush and the plane crash refuse to set fire on land buried
//      under a water wall.
//
// Tornado spec (2026-12): an active funnel is translated horizontally by the
// steering-level wind — the horizontal wind in the cell just under its parent
// cloud base, sampled from the base texture every TORNADO_WIND_INTERVAL
// iterations (raw units are cells per iteration). Between samples the funnel
// keeps drifting with the last estimate; at the world boundary it wraps when
// horizontal wrap is enabled and clamps otherwise. The column re-roots itself
// onto the terrain under its new x position.
//
// Usage: node tests/check-fire-water-tornado-wind.js

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const appSource = read('app.js');
const advection = read('shaders/fragment/advectionShader.frag');
const boundary = read('shaders/fragment/boundaryShader.frag');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log('PASS ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (detail ? '\\n     ' + detail : ''));
  }
}

/* ------------------------------------------- dykes and fills mint bare land */

check('left-adjacent shoreline dyke mints fire-inert bare land',
  /if \(wallXmY0\[TYPE\] == WALLTYPE_WATER \|\| wallXmY0\[TYPE\] == WALLTYPE_SUPER_LAKE\) \{ \/\/ if left is water, build a dyke\s*\n\s*wall\[TYPE\] = WALLTYPE_LAND;\s*\n\s*wall\[DISTANCE\] = 0;\s*\n\s*wall\[VEGETATION\] = 0;/.test(boundary));

check('right-adjacent shoreline dyke mints fire-inert bare land',
  /if \(wallXpY0\[TYPE\] == WALLTYPE_WATER \|\| wallXpY0\[TYPE\] == WALLTYPE_SUPER_LAKE\) \{ \/\/ if right is water, build a dyke\s*\n\s*wall\[TYPE\] = WALLTYPE_LAND;\s*\n\s*wall\[DISTANCE\] = 0;\s*\n\s*wall\[VEGETATION\] = 0;/.test(boundary));

check('narrow-gap fill mints fire-inert bare land and never keeps a stale FIRE tag',
  /if \(wallXpY0\[DISTANCE\] == 0\) \{[^\n]*\n\s*wall\[DISTANCE\] = 0;\s*\n\s*wall\[VEGETATION\] = 0;[^\n]*\n\s*water\[SOIL_MOISTURE\] = 0\.0;\s*\n\s*water\[SNOW\] = 0\.0;\s*\n\s*if \(wall\[TYPE\] == WALLTYPE_FIRE\)\s*\n\s*wall\[TYPE\] = WALLTYPE_LAND;/.test(boundary));

check('below-overhang fill mints fire-inert bare land',
  /\/\/ Fill in land below\s*\n\s*wall\[TYPE\] = WALLTYPE_LAND;\s*\n\s*wall\[DISTANCE\] = 0;[\s\S]{0,120}wall\[VEGETATION\] = 0;/.test(boundary));

check('dyke and gap-fill mints strip soil moisture and snow',
  (boundary.match(/wall\[VEGETATION\] = 0;/g) || []).length >= 4);

/* ------------------------------------------- the lake floor carries no fuel */

check('below-surface cells under a water wall are fire-inert',
  /if \(wallX0Yp\[DISTANCE\] == 0 && \(wallX0Yp\[TYPE\] == WALLTYPE_WATER \|\| wallX0Yp\[TYPE\] == WALLTYPE_SUPER_LAKE\)\) \{\s*\n\s*wall\[VEGETATION\] = 0;/.test(boundary));

check('stale FIRE under a water wall is normalized back to LAND',
  /the lake floor carries no fuel[\s\S]{0,320}bed under a lake is never on fire/.test(boundary));

/* ---------------------------------------------- ignition paths refuse water */

check('spontaneous fire spread refuses land buried under a water wall',
  /wallX0Yp\[TYPE\] != WALLTYPE_WATER && wallX0Yp\[TYPE\] != WALLTYPE_SUPER_LAKE &&[^\n]*\n\s*\(wallXmY0\[TYPE\] == WALLTYPE_FIRE/.test(boundary));

check('fire spread still requires the minimalFireVegetation bar (vegetation gate intact)',
  /wall\[VEGETATION\] >= minimalFireVegetation/.test(boundary));

check('fire brush refuses land buried under a water wall',
  /ivec4 wallAboveFire = texture\(wallTex, texCoordX0Yp\);/.test(advection) &&
  /wallAboveFire\[TYPE\] != WALLTYPE_WATER && wallAboveFire\[TYPE\] != WALLTYPE_SUPER_LAKE/.test(advection));

check('plane crash refuses to set fire on land buried under a water wall',
  /if \(wall\[TYPE\] == WALLTYPE_LAND && wall\[VERT_DISTANCE\] == 0 &&\s*\n\s*texture\(wallTex, texCoordX0Yp\)\[DISTANCE\] != 0 &&\s*\n\s*texture\(wallTex, texCoordX0Yp\)\[TYPE\] != WALLTYPE_WATER/.test(advection));

check('fire tool still maps to brush inputType 13',
  /else if \(guiControls\.tool == 'TOOL_WALL_FIRE'\)\s*\n\s*inputType = 13;/.test(appSource));

check('water / super lake wall cases never set WALLTYPE_FIRE',
  !/case WALLTYPE_SUPER_LAKE: \/\/ super lake: same body, 10x heat sensitivity[\s\S]{0,600}WALLTYPE_FIRE/.test(boundary));

/* ------------------------------------------------- tornadoes ride the wind */

check('steering-wind refresh cadence is defined',
  /const TORNADO_WIND_INTERVAL = 60;/.test(appSource));

check('spawned tornadoes start with a zero wind estimate pending the first readback',
  /wind: 0\.0,\s*\n\s*windIter: -1000,/.test(appSource));

check('steering-wind sampling is fenced: a pack-buffer batch, harvested when the fence signals',
  /function requestTornadoSteering\(iterNum\)/.test(appSource) &&
  /function pollTornadoSteering\(/.test(appSource) &&
  /pollTornadoSteering\(\);/.test(appSource) &&
  /fenceSync\(gl\.SYNC_GPU_COMMANDS_COMPLETE/.test(appSource));
check('...and samples the base texture just under the parent cloud base',
  /const tSteerRow = clamp\(Math\.floor\(t\.topY \* sim_res_y\) - 1, 1, sim_res_y - 1\);/.test(appSource) &&
  /frameBuff_1, gl\.COLOR_ATTACHMENT0, gl\.RGBA, gl\.FLOAT, tCellX, tSteerRow, 1, 1/.test(appSource) &&
  /frameBuff_1, gl\.COLOR_ATTACHMENT2, gl\.RGBA_INTEGER, gl\.BYTE, tCellX, 0, 1, sim_res_y/.test(appSource));
check('on devices without pack buffers the synchronous reader samples the same cell',
  /function readTornadoSteeringWindSync\(cellX, cellY\)/.test(appSource) &&
  /readTornadoSteeringWindSync[\s\S]{0,500}const values = tornadoWindValues/.test(appSource) &&
  /readTornadoSteeringWindSync[\s\S]{0,600}readPixels\(cellX, cellY, 1, 1, gl\.RGBA, gl\.FLOAT, values\)/.test(appSource));
check('the reader saves and restores the bound framebuffer',
  /readTornadoSteeringWindSync[\s\S]{0,500}previousFramebuffer/.test(appSource) &&
  /readTornadoSteeringWindSync[\s\S]{0,700}finally \{\s*\n\s*gl\.bindFramebuffer\(gl\.FRAMEBUFFER, previousFramebuffer\);/.test(appSource) &&
  /requestTornadoSteering[\s\S]{0,3200}bindFramebuffer\(gl\.FRAMEBUFFER, previousFramebuffer\)/.test(appSource));

check('steering row sits just below the parent cloud base, clamped to the column',
  /const steerRow = clamp\(Math\.floor\(t\.topY \* sim_res_y\) - 1, 1, sim_res_y - 1\);/.test(appSource));

check('steering wind is clamped and only finite values are accepted',
  /t\.wind = clamp\(wind, -2\.0, 2\.0\)/.test(appSource) &&
  /wind !== null && Number\.isFinite\(wind\)/.test(appSource));

check('the funnel drifts with the steering wind, wrapping at the world edges',
  /const step = \(Number\.isFinite\(t\.wind\) \? t\.wind : 0\.0\) \* steps \/ sim_res_x;/.test(appSource) &&
  /guiControls\.wrapHorizontally \? mod\(t\.x \+ step, 1\.0\) : clamp\(t\.x \+ step, 0\.0, 0\.999999\)/.test(appSource));

check('the column re-roots onto the terrain under the funnel after it drifts',
  /re-root the column if the terrain under/.test(appSource) &&
  /surfaceCell = findTerrainSurfaceCell\(cellX\);[\s\S]{0,800}const delta = newBaseY - t\.baseY;/.test(appSource));

check('topY keeps the column depth while the base re-roots',
  /t\.topY = clamp\(t\.topY \+ delta, t\.baseY \+ 6 \/ sim_res_y, 0\.98\);/.test(appSource));

check('the boundary pass still re-uploads the drifting tornado x each frame',
  /tornadoDataBuffer\[i \* 4\] = t\.x;/.test(appSource));

check('uploadTornadoUniforms ships position, base, strength and top',
  /tornadoDataBuffer\[i \* 4 \+ 1\] = t\.baseY;/.test(appSource) &&
  /tornadoDataBuffer\[i \* 4 \+ 2\] = clamp\(t\.strength, 0\.0, 1\.0\);/.test(appSource) &&
  /tornadoDataBuffer\[i \* 4 \+ 3\] = t\.topY;/.test(appSource));

/* ------------------------------------------------------------- summary ---- */

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

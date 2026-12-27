// Tornado feature consistency harness.
//
// Tornadoes share the rod-pipeline infrastructure on the GPU (a slot texture,
// uploaded uniforms) but their physics lives in the boundary shader
// (Rankine-vortex circulation: boundary-layer inflow, a stretched core
// updraft, cyclostrophic suction, a screen-plane swirl at the base, a broad
// smooth wind-gust skirt, and pressure-deficit condensation of local water
// vapor — tornadoes emit no dust, smoke, or spray, and the visible funnel is
// condensed humidity on the ordinary cloud path, not a painted tube). Genesis scans
// the whole world each interval: deep convection + boundary-layer wind shear
// + low-level rotation, all three required, on a fixed bar (no sensitivity
// knob). This suite pins both sides of that contract so a future refactor
// can't silently turn the tornado into an ordinary brush.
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
  /'Tornado \/ Waterspout'\s*:\s*'TOOL_TORNADO'/.test(appSource));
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

check('the genesis scan reads cloud depth, wind shear, low-level rotation and terrain — asynchronously',
  /function requestTornadoScan\(/.test(appSource) &&
  /frameBuff_1, gl\.COLOR_ATTACHMENT1, gl\.RGBA, gl\.FLOAT/.test(appSource) &&   // water: cloud water in .g
  /frameBuff_1, gl\.COLOR_ATTACHMENT0, gl\.RGBA, gl\.FLOAT/.test(appSource) &&   // base: wind in .r, vertical motion in .g
  /curlFrameBuff, gl\.COLOR_ATTACHMENT0, gl\.RED, gl\.FLOAT/.test(appSource) &&  // out-of-plane vorticity
  /frameBuff_1, gl\.COLOR_ATTACHMENT2, gl\.RGBA_INTEGER, gl\.BYTE/.test(appSource) && // wall: solid
  /function pollTornadoScan\(/.test(appSource) &&
  /pollTornadoScan\(\);/.test(appSource));
check('the frame loop never waits for the scan GPU work (fenced PBO batch)',
  /tornadoScanReadback \= \{ batch : null/.test(appSource) &&
  /fenceSync\(gl\.SYNC_GPU_COMMANDS_COMPLETE/.test(appSource) &&
  /getBufferSubData/.test(appSource) &&
  /function readTornadoScanSync\(/.test(appSource)); // synchronous fallback kept
check('formation is gated on BOTH shear and rotation — one ingredient is never enough',
  /const shearThreshold = 0\.052 \/ vorticityGenesis;/.test(appSource) &&
  /const rotationThreshold = 0\.0019 \/ vorticityGenesis;/.test(appSource) &&
  /best\.shear < shearThreshold \|\| best\.rotation < rotationThreshold/.test(appSource));
check('the vorticity slider scales tornado formation: 0 blocks all geneses, factory 0.005 is baseline, max 0.020 boosts 4x',
  /const TORNADO_VORTICITY_REFERENCE = 0\.005;/.test(appSource) &&
  /fluidParams_folder\.add\(guiControls, 'vorticity', 0\.0, 0\.020, 0\.001\)/.test(appSource) &&
  /\.name\('Vorticity'\)/.test(appSource) &&
  !/\.name\('Vorticity \(Tornado Rate\)'\)/.test(appSource) &&
  /const vorticityGenesis = clamp\(guiControls\.vorticity \/ TORNADO_VORTICITY_REFERENCE, 0\.0, 4\.0\);/.test(appSource) &&
  /if \(vorticityGenesis <= 0\.05\) \{/.test(appSource) &&
  /iterNum - lastTornadoGenesisIteration < TORNADO_GENESIS_COOLDOWN \/ vorticityGenesis/.test(appSource));
check('formation also requires a coherent mesocyclone, not random swirl',
  /const TORNADO_COHERENCE_MIN = 0\.38;/.test(appSource) &&
  /coherence = Math\.abs\(signedSum\) \/ absSum/.test(appSource) &&
  /best\.coherence < TORNADO_COHERENCE_MIN/.test(appSource));
check('auto-genesis is rate-limited: a cooldown separates one funnel from the next',
  /const TORNADO_GENESIS_COOLDOWN = 3000;/.test(appSource) &&
  /iterNum - lastTornadoGenesisIteration < TORNADO_GENESIS_COOLDOWN \/ vorticityGenesis/.test(appSource) &&
  /lastTornadoGenesisIteration = Number\.isFinite\(iterNum\)/.test(appSource));
check('formation requires low-level vortex stretching (dW/dz > 0), the actual spin-up mechanism',
  /stretch = \(wHigh \/ Math\.max\(nHigh, 1\)\) - \(wLow \/ Math\.max\(nLow, 1\)\)/.test(appSource) &&
  /best\.stretch < 0\.002/.test(appSource));
check('only deep convection qualifies as a parent storm',
  /if \(cloudBase < 0 \|\| cloudCells < 8 \|\| cloudMax < 0\.48\) continue; \/\/ needs deep convection/.test(appSource));
check('a parent storm must actually feed the funnel — feed >= 0.30 or no genesis',
  /best\.feed < 0\.30/.test(appSource) &&
  /parent storm is too weak to feed a funnel/.test(appSource));
check('the genesis scan interval is widened along with the cooldown',
  /const TORNADO_SCAN_INTERVAL = 480;/.test(appSource));
check('the formation bar is fixed; the Formation Sensitivity knob is gone',
  !/tornadoSensitivity/.test(appSource) &&
  /a bar well above ordinary rotating cumulus/.test(appSource));
check('the genesis toggle defaults into guiControls_default so old save files keep working',
  /tornadoFormation : true,/.test(appSource));
check('the toggle gates the scan outright',
  /if \(!guiControls\.tornadoFormation\) \{/.test(appSource));
check('a harvest lands after the toggle turns off and spawns nothing',
  /tornadoScanReadback\.batch = null;\s*\n\s*\/\/ The toggle can turn off[\s\S]*?if \(!guiControls\.tornadoFormation\) \{\s*\n\s*lastTornadoScanNote = '';\s*\n\s*return;/.test(appSource));
check('per-funnel steering and terrain re-roots are fenced too, not synchronous reads',
  /function requestTornadoSteering\(/.test(appSource) &&
  /function pollTornadoSteering\(/.test(appSource) &&
  /pollTornadoSteering\(\);/.test(appSource) &&
  /function refreshTornadoSteering\(/.test(appSource));
check('existing funnels are re-pinned to the real cloud base and fed by the storm',
  /t\.topY = \(col\.cloudBase \+ 0\.5\) \/ sim_res_y;/.test(appSource) &&
  /t\.fed = Math\.max\(0\.0, \(t\.fed \|\| 0\.0\) \* 0\.5 - 0\.02\);/.test(appSource) &&
  /Math\.abs\(c\.x - cellX\) <= 5/.test(appSource));

/* ------------------------------------------------------------ lifecycle */

check('stretching: spin-up outpaces spin-down (angular-momentum intensification)',
  /const rate = target > t\.strength \? 0\.016 : \(ropeOut > 0 \? 0\.014 : 0\.009\);/.test(appSource));
check('starved funnels rope out and are dropped within a bounded dissipation window',
  /const dissipated = t\.age >= maxAge \+ TORNADO_DISSIPATION_TAIL;/.test(appSource) &&
  /return !dissipated && \(t\.strength >= 0\.02 \|\| t\.age < 60\);/.test(appSource) &&
  /const TORNADO_DISSIPATION_TAIL = 240;/.test(appSource));
check('every funnel rolls a lifespan at spawn, scales with vorticity, and ropes out over the last stretch of it',
  /const TORNADO_BASE_LIFESPAN = 2000;/.test(appSource) &&
  /const TORNADO_LIFESPAN_SPREAD = 0\.35;/.test(appSource) &&
  /maxAge: Math\.round\(TORNADO_BASE_LIFESPAN \* lifespanRoll \* lifespanVortScale\),/.test(appSource) &&
  /const ropeOut = clamp\(\(lifeFrac - 0\.72\) \/ 0\.28, 0, 1\);/.test(appSource) &&
  /target \*= 1\.0 - ropeOut;/.test(appSource));
check('the visible funnel narrows with the same rope-out as its wind',
  /const targetFunnelSize = clamp\(\(t\.baseFunnelSize \+ condensationBoost\) \* \(1\.0 - 0\.65 \* ropeOut\), 0\.10, 1\.0\);/.test(appSource) &&
  /const sizeRate = ropeOut > 0\.0 \? 0\.020 : 0\.008;/.test(appSource));
check('spawn strength is low; the storm does the intensifying',
  /spawnTornado\(xTexCoord, 0\.18, best\.surface, best\.surfaceType\);/.test(appSource));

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
check('the core updraft peaks low/mid and is capped near the funnel top — no runaway overshoot',
  /float stretch = mix\(0\.42, 1\.05, heightT \* heightT\);/.test(boundaryShader) &&
  /stretch \*= 1\.0 - smoothstep\(0\.62, 1\.0, heightT\) \* 0\.62;/.test(boundaryShader));
check('the funnel is pressure-deficit condensation of the local water vapor',
  /float uncondensed = max\(water\[TOTAL\] - water\[CLOUD\], 0\.0\);/.test(boundaryShader) &&
  /float satCapacity = maxWater\(realTemp\);/.test(boundaryShader) &&
  /float dryness = clamp\(\(water\[TOTAL\] - 0\.90 \* satCapacity\) \/ max\(0\.60 \* satCapacity, 1e-3\), 0\.0, 1\.0\);/.test(boundaryShader) &&
  /float condense = min\(effectiveStrength \* core \* dryness \* condenseRate, uncondensed\);/.test(boundaryShader) &&
  /water\[CLOUD\] \+= condense;/.test(boundaryShader));
check('the vortex condensation is a small fraction of the background over-saturation path (no cloud pump-up)',
  /const float condenseRate = 0\.004;/.test(boundaryShader) &&
  !/condenseRate = 0\.010/.test(boundaryShader) &&
  !/condenseRate = 0\.030/.test(boundaryShader) &&
  !/water\[TOTAL\] \* 0\.30/.test(boundaryShader) &&
  !/0\.30 \* satCapacity/.test(boundaryShader) &&
  !/0\.70 \* satCapacity/.test(boundaryShader));
check('the funnel actually swirls and expands from condensation + vorticity',
  /float swirlWeight = max\(0\.0, 1\.0 - dyCells \/ max\(columnCells \* 0\.45, 3\.0\)\);/.test(boundaryShader) &&
  /vec2 tangent = vec2\(-radial\.y, radial\.x\) \/ radLen;/.test(boundaryShader) &&
  /base\[VX\] \+= tangent\.x \* vTan \* swirlGain \* effectiveStrength \* swirlWeight;/.test(boundaryShader) &&
  /base\[VY\] \+= tangent\.y \* vTan \* swirlGain \* effectiveStrength \* swirlWeight;/.test(boundaryShader) &&
  /float condensationScale = 1\.0 \+ 0\.35 \* max\(dryness, smoothstep\(0\.45, 2\.2, water\[CLOUD\]\)\);/.test(boundaryShader) &&
  /vec4 funnelGeometry = tornadoFunnelGeometry\(strength, funnelSizeParam, vorticity\);/.test(boundaryShader) &&
  /float baseCoreRadius = funnelGeometry\.y \* condensationScale;/.test(boundaryShader) &&
  /float influenceCells = funnelGeometry\.z \* condensationScale;/.test(boundaryShader));
const tornadoForcing = boundaryShader.slice(boundaryShader.indexOf('if (tornadoCount > 0)'), boundaryShader.indexOf('if (nextToWall)', boundaryShader.indexOf('if (tornadoCount > 0)')));
check('tornado gusts fade smoothly across a broad wind-only footprint without emitting smoke or spray',
  /float gustRadius = influenceCells \* 3\.75;/.test(tornadoForcing) &&
  /float gustFalloff = 1\.0 - smoothstep\(influenceCells \* 2\.35, gustRadius, rCells\);/.test(tornadoForcing) &&
  /float effectiveStrength = strength \* vortStrengthMult \* gustFalloff;/.test(tornadoForcing) &&
  /Tornadoes alter the wind and humidity fields only/.test(tornadoForcing) &&
  !/water\[SMOKE\]\s*\+=/.test(tornadoForcing) &&
  !/water\[PRECIPITATION\]\s*\+=/.test(tornadoForcing));
check('a slot with zero strength injects nothing',
  /if \(strength < 0\.02\)\s*\n\s*continue;/.test(boundaryShader) &&
  /if \(tornadoCount > 0\) \{/.test(boundaryShader));
check('injection stops beyond the funnel top (no ghost forces in the stratosphere)',
  /if \(dyCells < -0\.5 \|\| dyCells > columnCells \+ 2\.0\)\s*\n\s*continue;/.test(boundaryShader));

/* ----------------------------------------------------------- rendering */

check('the cosmetic animated funnel is gone from the display shader',
  !/tornadoDataTex|tornadoCount|funnelCol|funnelCoverage|helix|debrisSpread/.test(displayShader));
check('the funnel is visible only as condensed cloud in the sim',
  /water\[CLOUD\] \+= condense/.test(boundaryShader) &&
  !/uniform sampler2D tornadoDataTex/.test(displayShader));

/* -------------------------------------------------- slot pipeline + UI */

check('zero-funnel frames skip the per-iteration slot upload',
  /if \(n0 === 0 && tornadoZeroApplied\.has\(program\)\) return;/.test(appSource) &&
  /if \(n === 0\)\s*\n\s*tornadoZeroApplied\.add\(program\);/.test(appSource) &&
  /else\s*\n\s*tornadoZeroApplied\.delete\(program\);/.test(appSource));

check('the slot texture ships RGBA32F with (x, baseY, strength, cloudBase)',
  /tornadoDataBuffer\[i \* 4\] = t\.x;/.test(appSource) &&
  /tornadoDataBuffer\[i \* 4 \+ 2\] = clamp\(t\.strength, 0\.0, 1\.0\);/.test(appSource) &&
  /RGBA32F, MAX_TORNADOES, 1/.test(appSource));
check('boundary sees unit 11; the display pass no longer binds the funnel slots',
  /uploadTornadoUniforms\(boundaryProgram, 11\)/.test(appSource) &&
  !/uploadTornadoUniforms\(realisticDisplayProgram/.test(appSource) &&
  /gl\.uniform1i\(locations\.data, unit\);/.test(appSource));
check('formation scan and lifecycle are pumped from the main loop',
  /updateTornadoes\(iterNum\);/.test(appSource) &&
  /tornadoFormationScan\(iterNum\);/.test(appSource));
check('the GUI shows the counter, a clear button and the formation toggle (no sensitivity)',
  /\.name\('Tornadoes'\)/.test(appSource) &&
  /\.name\('Clear Tornadoes'\)/.test(appSource) &&
  /\.name\('Tornado Formation \(Wind \+ Shear\)'\)/.test(appSource) &&
  !/\.name\('Formation Sensitivity'\)/.test(appSource) &&
  !/tornadoSensitivity/.test(appSource));
check('the Tornado cursor previews the funnel outline',
  /cursor\.w >= 7\./.test(commonDisplay) &&
  /TOOL_TORNADO'\) \{\s*\n\s*cursorType = 7\.0/.test(appSource) &&
  /cursorType >= 7\.0 \? 8\.0/.test(appSource));
check('the help text documents the Tornado tool and genesis',
  /<b>Tornado \/ Waterspout<\/b>/.test(indexHtml));
check('excessive lifting and secondary curl formation are damped inside tornado columns',
  /float tornadoVortDamp = 1\.0;/.test(boundaryShader) &&
  /tornadoVortDamp = min\(tornadoVortDamp, 1\.0 - 0\.88 \* radialMask \* topMask\);/.test(boundaryShader) &&
  /\* tornadoVortDamp;/.test(boundaryShader) &&
  /const float updraftGain = 0\.008;/.test(boundaryShader) &&
  /float targetUpdraft = 0\.11 \* effectiveStrength \* core \* stretch;/.test(boundaryShader));
check('EF scale wind speed is decoupled from funnel width via tornadoFunnelSizes and windScale',
  /uniform\s+vec4\s+tornadoFunnelSizes;/.test(boundaryShader) &&
  /const tornadoFunnelSizeBuffer = new Float32Array\(MAX_TORNADOES\);/.test(appSource) &&
  /gl\.uniform4fv\(locations\.sizes, tornadoFunnelSizeBuffer\);/.test(appSource) &&
  /const funnelSize = 0\.10 \+ Math\.random\(\) \* 0\.90;/.test(appSource) &&
  /\(t\.windScale \?\? 1\.0\)/.test(appSource));
check('waterspouts use the same wind-only footprint without particle mist injection',
  /float gustRadius = influenceCells \* 3\.75;/.test(boundaryShader) &&
  !/waterspoutMistRate|waterspoutMistCap/.test(boundaryShader));

// --- Damage-based EF rating and tornado wind (see tornadoDamageShader.frag) ---
const commonGlsl = read('shaders/common.glsl');
const damageShader = read('shaders/fragment/tornadoDamageShader.frag');
check('the EF rating is the peak wind that reached trees, buildings, rods, or generators',
  /function tornadoEfLabel\(mph\)/.test(appSource) &&
  /if \(!\(mph >= 86\)\) return 'EF0';/.test(appSource) &&
  /if \(mph < 111\) return 'EF1';/.test(appSource) &&
  /if \(mph < 136\) return 'EF2';/.test(appSource) &&
  /if \(mph < 166\) return 'EF3';/.test(appSource) &&
  /if \(mph < 200\) return 'EF4';/.test(appSource) &&
  !/tornadoEfLabel\(t\.strength\)/.test(appSource) &&
  /const strongest = Math\.max\.apply\(Math, tornadoes\.map\(t => t\.damageMph \?\? 0\)\);/.test(appSource) &&
  /tornadoEfLabel\(t\.damageMph \?\? 0\)/.test(appSource));
check('the damage rating is a fenced readback, never a synchronous stall in the frame loop',
  /function requestTornadoDamage\(iterNum\)/.test(appSource) &&
  /requestTornadoDamage\(iterNum\);\n/.test(appSource) &&
  /const sync = gl\.fenceSync\(gl\.SYNC_GPU_COMMANDS_COMPLETE, 0\);/.test(appSource) &&
  /gl\.clientWaitSync\(batch\.sync, 0, 0\)/.test(appSource) &&
  (appSource.match(/pollTornadoDamage\(\);/g) || []).length === 2 &&
  /tornadoDamageProgram = createProgram\(simVertexShader, tornadoDamageShader\);/.test(appSource) &&
  /'tornadoDamageShader\.frag',/.test(appSource));
check('a funnel keeps its peak damage wind; the rating is never lowered when the funnel weakens',
  /if \(mph > \(t\.damageMph \?\? 0\)\) \{\s*t\.damageMph = mph;/.test(appSource));
check('the damage pass rates trees, buildings, and rods and is limited to the funnel footprint',
  /tornadoSurfaceRaw\(t\.z, float\(abs\(dx\)\), fParam, vorticity\)/.test(damageShader) &&
  /if \(w\[VEGETATION\] > 50\)/.test(damageShader) &&
  /WALLTYPE_URBAN \|\| w\[TYPE\] == WALLTYPE_INDUSTRIAL/.test(damageShader) &&
  /float mph = tornadoSurfaceRaw\(t\.z, abs\(dxr\), fParam, vorticity\) \* windScale;/.test(damageShader) &&
  /damageOut = vec4\(maxTree, maxBuilding, maxRod, 0\.0\);/.test(damageShader));
check('damage search reach comes from the shared funnel geometry',
  /vec4 funnelGeometry = tornadoFunnelGeometry\(t\.z, fParam, vorticity\);/.test(damageShader) &&
  /int damageReach = min\(MAX_DAMAGE_REACH, int\(ceil\(funnelGeometry\.z \+ 2\.0\)\)\);/.test(damageShader) &&
  /for \(int dx = -damageReach; dx <= damageReach; dx\+\+\)/.test(damageShader) &&
  /vec4 tornadoFunnelGeometry\(float strength, float funnelSizeParam, float vort\)/.test(commonGlsl));
check('the funnel wind is one shared function; forcing and damage use the same surface speed',
  /float tornadoSurfaceRaw\(float strength, float rCells, float funnelSizeParam, float vort\)/.test(commonGlsl) &&
  /return min\(v \* 0\.85, TORNADO_MAX_WIND_RAW\);/.test(commonGlsl) &&
  /tornadoSurfaceRaw\(t\.z, rCells, fParam, vorticity\) \* windScale/.test(boundaryShader) &&
  /float vWind = min\(vTan, TORNADO_MAX_WIND_RAW\);/.test(boundaryShader) &&
  !/tornadoWindMph = max\(tornadoWindMph, length\(base\.xy\)/.test(boundaryShader));
check('tornado wind stays below the solver sound-speed limit (1 raw unit = 1 cell per iteration)',
  (() => { const m = commonGlsl.match(/#define TORNADO_MAX_WIND_RAW ([0-9.]+)/); return !!m && parseFloat(m[1]) > 0.5 && parseFloat(m[1]) < 1.0; })());
check('surface wind is strong: the inflow layer is pulled toward the funnel speed, one-sided and ambient-safe',
  /float windRelax = 0\.20 \* \(1\.0 - smoothstep\(0\.30, 0\.90, heightT\)\);/.test(boundaryShader) &&
  /base\[VX\] \+= \(swirlSign > 0\.0 \? min\(dvInflow, 0\.0\) : max\(dvInflow, 0\.0\)\) \* windRelax;/.test(boundaryShader));
check('trees bend from ~55 mph and uproot from ~90 mph; buildings are damaged from ~105 and destroyed from ~135 mph',
  /float treeBend = smoothstep\(55\.0, 80\.0, tornadoWindMph\);/.test(boundaryShader) &&
  /float treeUproot = smoothstep\(90\.0, 115\.0, tornadoWindMph\);/.test(boundaryShader) &&
  /float structDamage = smoothstep\(105\.0, 135\.0, tornadoWindMph\);/.test(boundaryShader) &&
  /structDestroy = smoothstep\(135\.0, 165\.0, tornadoWindMph\);/.test(boundaryShader) &&
  /wall\[TYPE\] = WALLTYPE_LAND;\s*\/\/ rubble/.test(boundaryShader));
check('the boundary pass gets the cell-size mph factor (cells per iteration to mph)',
  /uniform float mphPerRaw;/.test(boundaryShader) &&
  /const mphPerRaw = tornadoMphPerRaw\(\);/.test(appSource) &&
  /msToMPH\(cellHeight \/ \(3600 \* timePerIteration\)\)/.test(appSource) &&
  /gl\.uniform1f\(getUniformLoc\(program, 'mphPerRaw'\), mphPerRaw\);/.test(appSource));


// The rating is optional. If its shader fails to build (a driver rejects it, or a
// stale shader file is served), the start must go on with the rating off, not stop.
check('a failed tornado damage shader disables only the rating',
  /const OPTIONAL_SHADER_FILES = new Set\(\[[^\]]*'tornadoDamageShader\.frag'[^\]]*\]\)/.test(appSource)
  && /OPTIONAL_SHADER_FILES\.has\(nameIn\)[\s\S]{0,200}return null/.test(appSource)
  && /if \(tornadoDamageShader\) \{[\s\S]{0,200}try \{[\s\S]{0,120}createProgram\(simVertexShader, tornadoDamageShader\)[\s\S]{0,200}catch/.test(appSource)
  && /if \(!tornadoDamageProgram \|\| tornadoDamageBatch/.test(appSource));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

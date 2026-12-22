// Regression checks for mobile/desktop lag-spike eliminations and
// tornado <-> waterspout shoreline transition mechanics.
//
// Usage: node tests/check-lag-spike-fixes.js

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const eventFrag = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'lightningEventShader.frag'), 'utf8');
const gateFrag = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'tornadoGateShader.frag'), 'utf8');
const boundaryFrag = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'boundaryShader.frag'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

let passed = 0;
let failed = 0;

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log('PASS ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (detail ? '\n     ' + detail : ''));
  }
}

/* ------------------------------------------- 1. No mid-frame gl.flush() */

const readbackSlices = [
  ['createLightningReadback', app.indexOf('function createLightningReadback('), app.indexOf('function createLightningEventGate(')],
  ['createPrecipitationCountReadback', app.indexOf('function createPrecipitationCountReadback('), app.indexOf('function createHdrFBO(')],
  ['capeHoverReadback', app.indexOf('function pollCapeHoverReadback('), app.indexOf('function updateDiagnosticOverlays(')],
  ['SoundSystem', app.indexOf('    updateAmbientSound('), app.indexOf('    #cancelAmbientSoundReadback(')],
  ['tornadoScan', app.indexOf('  function requestTornadoScan('), app.indexOf('  function abortTornadoScanBatch(')],
  ['tornadoSteering', app.indexOf('  function requestTornadoSteering('), app.indexOf('  function pollTornadoSteering(')],
  ['weatherStation', app.indexOf('  function tryEnqueueWeatherStationReadback('), app.indexOf('  function measureWeatherStationsSync(')]
];

for (const [label, start, end] of readbackSlices) {
  assert(start >= 0 && end > start, 'missing slice for ' + label);
  check(label + ' contains no mid-frame gl.flush()', !/gl\.flush\s*\(/.test(app.slice(start, end)));
}

/* -------------------------- 2. Tool placement never blocks on GPU readback */

const surfaceToolSlice = app.slice(app.indexOf('function requestSurfaceCellAtClientPoint('), app.indexOf('function placeWeatherBalloonAtClientPoint('));
const stationToolSlice = app.slice(app.indexOf('function placeWeatherStationAtClientPoint('), app.indexOf('function placeWeatherBalloonAtClientPoint('));
const balloonToolSlice = app.slice(app.indexOf('function placeWeatherBalloonAtClientPoint('), app.indexOf('function tryEnqueueWeatherStationReadback('));
check('station and balloon placement use fenced terrain reads instead of synchronous column readPixels',
  surfaceToolSlice.includes('requestTerrainColumn(simXpos') &&
  stationToolSlice.includes('requestSurfaceCellAtClientPoint') &&
  balloonToolSlice.includes('requestSurfaceCellAtClientPoint') &&
  !/findSimYposAboveSurfaceAt\(/.test(surfaceToolSlice + stationToolSlice + balloonToolSlice) &&
  !/readBalloonSample\(/.test(balloonToolSlice));

/* ------------------------- Persistent WebGL query objects */

const drawGateStart = app.indexOf('  let bloomQuery = null;');
const drawGateEnd = app.indexOf('  // Set up Textures', drawGateStart);
const drawGateSource = app.slice(drawGateStart, drawGateEnd);
const drawGateRuntime = app.slice(app.indexOf('  function draw(frameTimestamp)'), app.indexOf('  function adjIterPerFrame'));
const profilerSource = app.slice(app.indexOf('function createGpuPerformanceProfiler('), app.indexOf('// global framebuffers for measurements'));
check('opt-in GPU timer profiler reuses its query object across sparse samples',
  profilerSource.includes('timerQuery = null') &&
  /timerQuery \|\| \(timerQuery = gl\.createQuery\(\)\)/.test(profilerSource) &&
  !/gl\.deleteQuery\(/.test(profilerSource));

check('bloom/lightning/precipitation gate queries are retained and reused between results',
  drawGateSource.includes('let bloomQuery = null;') &&
  drawGateSource.includes('let lightActQuery = null;') &&
  drawGateSource.includes('let precipQuery = null;') &&
  /gl\.deleteQuery\(bloomQuery\)/.test(drawGateSource) &&
  !/gl\.deleteQuery\((?:bloomQueryPending|lightActQueryPending|precipQueryPending)\)/.test(drawGateSource) &&
  /!bloomQuery\)\s*bloomQuery = gl\.createQuery\(\)/.test(drawGateRuntime) &&
  /!lightActQuery\)\s*lightActQuery = gl\.createQuery\(\)/.test(drawGateRuntime) &&
  /!precipQuery\)\s*precipQuery = gl\.createQuery\(\)/.test(drawGateRuntime) &&
  /gl\.deleteQuery\(/.test(drawGateSource));

/* ----------------------------- Flashlight/brush shader hot path */

check('flashlight keeps the brush-capable advection variant disabled',
  /const noUserInputAdv = !leftMousePressed \|\| inputType <= 0;/.test(app));
check('circular brush shader rejects fragments outside its bounds before sqrt/smoothstep',
  /if \(abs\(vecFromMouse\.x\) < brushRadius && abs\(vecFromMouse\.y\) < brushRadius\)\s*\{\s*float distFromMouse = length\(vecFromMouse\);\s*weight = smoothstep\(brushRadius, 0\., distFromMouse\);/.test(boundaryFrag + '\\n' + fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'advectionShader.frag'), 'utf8')));

/* -------------------------- 3. Aircraft telemetry readback is async */

const aircraftStart = app.indexOf('    #updateAirSamples(Xpos, Ypos)');
const aircraftMoveStart = app.indexOf('    move()\n    {', aircraftStart);
const aircraftMoveEnd = app.indexOf('\n    }', aircraftMoveStart);
const aircraftSampling = app.slice(aircraftStart, aircraftMoveStart);
const aircraftMove = app.slice(aircraftMoveStart, aircraftStart + 12000);
check('aircraft telemetry is sampled via reusable fenced PBOs, not sync readPixels in move()',
  aircraftSampling.includes('gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)') &&
  aircraftSampling.includes('gl.getBufferSubData') &&
  aircraftMove.includes('this.#updateAirSamples(Xpos, Ypos)') &&
  !/gl\.readPixels\(/.test(aircraftMove));

/* ------------------------------- 4. GPU frame-in-flight pacing (2 .. 4) */

// The limit became a window in round 6: two frames is the floor, four the ceiling, and
// it widens while the gate is costing ticks (see tests/check-gpu-frame-window.js for the
// full contract). What must not change is the shape of the gate itself - skip the frame,
// keep polling readbacks, and never leave a submitted frame unbounded.
check('MAX_IN_FLIGHT_GPU_FRAMES is 2 and draw() skips frame submission at the window limit',
  /const MAX_IN_FLIGHT_GPU_FRAMES = 2;/.test(app) &&
  /const MAX_IN_FLIGHT_GPU_FRAMES_CEILING = 4;/.test(app) &&
  /if \(gpuFrameFences\.length >= gpuFrameWindow\)\s*\{\s*\n[^}]*pollPendingGpuReadbacks\(\);\s*\n\s*return;\s*\n\s*\}/.test(app) &&
  /const frameFence = gl\.fenceSync\(gl\.SYNC_GPU_COMMANDS_COMPLETE, 0\);\s*\n\s*if \(frameFence\)\s*\n\s*gpuFrameFences\.push\(frameFence\);/.test(app));

check('GPU frame fences and readback pools reset on webglcontextlost and setupTextures',
  /canvas\.addEventListener\('webglcontextlost'[\s\S]{0,400}clearGpuFrameFences\(\)/.test(app) &&
  /async function setupTextures\(\)\s*\{[\s\S]{0,400}clearGpuFrameFences\(\)/.test(app) &&
  /async function setupTextures\(\)\s*\{[\s\S]{0,500}tornadoMaxSurfaceRow = -1;/.test(app));

/* ------------------------------- 3. Persistent PBO & TypedArray reuse */

check('tornado scan and steering reuse persistent PBOs and crop to tornadoMaxSurfaceRow',
  /function acquireTornadoScanPool\(/.test(app) &&
  /const scanRows = tornadoMaxSurfaceRow >= 0/.test(app) &&
  /if \(!pack\.reusable\)\s*\n\s*gl\.deleteBuffer\(pack\.pbo\);/.test(app) &&
  /function acquireTornadoSteerSlot\(/.test(app) &&
  /if \(inputType >= 10 && inputType !== 23\)\s*\n\s*tornadoMaxSurfaceRow = -1;/.test(app));

check('weather stations, CAPE hover, soundingGraph, generator rods, and airplane reuse buffers',
  /function acquireStationSlot\(/.test(app) &&
  /capeHoverReadback\.pbo/.test(app) &&
  /resetGeneratorRodReadback/.test(app) &&
  /this\.pbos/.test(app.slice(app.indexOf('var soundingGraph ='), app.indexOf('  soundingGraph.init();'))) &&
  /#baseSample = new Float32Array/.test(app) &&
  /#wallSample = new Int8Array/.test(app));

/* ----------------- 4. Lightning superboltOnly & Tornado clear-sky gate */

// Filtering to superbolts when sound is off dropped ordinary-strike camera shake and
// power-line damage (and marked those strikes as already handled), so the probe asks
// for every class; the shader filter stays available.
check('lightning event gate reports every strike class, so ordinary strikes still shake and damage lines',
  /uniform bool superboltOnly;/.test(eventFrag) &&
  /lightningEventGate\.request\(lightningDataTextures\[lightningDataSrc\], iterNum, lightningReadbackGeneration, false\);/.test(app) &&
  !/lightningSuperboltOnly/.test(app));

check('weather balloon readings batch into one fenced PBO snapshot instead of one blocking readPixels per balloon',
  /function updateWeatherBalloons\(\)[\s\S]*?gl\.bindBuffer\(gl\.PIXEL_PACK_BUFFER, weatherBalloonReadbackPbo\)[\s\S]*?gl\.fenceSync/.test(app) &&
  !/function updateWeatherBalloons\(\)[\s\S]*?readBalloonSample\(balloon\.x, balloon\.y\)/.test(app) &&
  /pollWeatherBalloonReadback\(\)/.test(app));

check('tornadoGateShader.frag checks cloud >= 0.48 up to maxScanRow and is precached in sw.js',
  /uniform int maxScanRow;/.test(gateFrag) &&
  /\.g >= 0\.48/.test(gateFrag) &&
  sw.includes("'./shaders/fragment/tornadoGateShader.frag'") &&
  /function createTornadoEventGate\(/.test(app) &&
  /function pollTornadoGate\(/.test(app));

// Exercise createTornadoEventGate state machine in a VM.
{
  const gateSrc = app.slice(app.indexOf('function createTornadoEventGate('), app.indexOf('// Sharper mip filtering'));
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(gateSrc, ctx);
  let avail = false, result = 0, queries = 0, deletes = 0;
  const mockGL = {
    FRAMEBUFFER_BINDING: 1, CURRENT_PROGRAM: 2, VIEWPORT: 3, VERTEX_ARRAY_BINDING: 4,
    COLOR_WRITEMASK: 5, ACTIVE_TEXTURE: 6, TEXTURE0: 7, TEXTURE_BINDING_2D: 8,
    TEXTURE_2D: 9, FRAMEBUFFER: 10, ANY_SAMPLES_PASSED: 11, TRIANGLE_STRIP: 12,
    QUERY_RESULT_AVAILABLE: 13, QUERY_RESULT: 14,
    createQuery: () => ({ id: ++queries }),
    deleteQuery: () => { deletes++; },
    getQueryParameter: (_, p) => p === 13 ? avail : result,
    getUniformLocation: (_, n) => n,
    getParameter: (p) => p === 3 ? [0, 0, 10, 10] : p === 5 ? [true, true, true, true] : 0,
    activeTexture() {}, bindTexture() {}, bindFramebuffer() {}, viewport() {}, colorMask() {},
    useProgram() {}, uniform1i() {}, uniform2i() {}, bindVertexArray() {},
    beginQuery() {}, drawArrays() {}, endQuery() {}
  };
  const gate = ctx.createTornadoEventGate(mockGL, {}, {}, {});
  assert.strictEqual(gate.poll(1), null);
  assert.strictEqual(gate.request({}, 600, 300, 120, 480, 1), true);
  assert.strictEqual(gate.poll(1), 'pending');
  avail = true; result = 0;
  assert.deepStrictEqual({ ...gate.poll(1) }, { found: false, iteration: 480 });
  avail = false; result = 1;
  assert.strictEqual(gate.request({}, 600, 300, 120, 960, 1), true);
  avail = true;
  assert.deepStrictEqual({ ...gate.poll(1) }, { found: true, iteration: 960 });
  // Generation bump cancels in-flight query cleanly
  avail = false;
  gate.request({}, 600, 300, 120, 1440, 1);
  assert.strictEqual(gate.poll(2), null);
  assert.strictEqual(deletes, 3);
  passed++;
  console.log('PASS createTornadoEventGate state transitions and reset');
}

/* --------------------- 5. Tornado <-> waterspout shoreline transitions */

check('wind-only tornado forcing no longer surface-samples particle emission roots',
  !/rootWall\[VERT_DISTANCE\]/.test(boundaryFrag) &&
  !/waterspoutMistRate|debrisSmokeCap/.test(boundaryFrag));

check('app.js handles tornado <-> waterspout transitions, shoreline rechecks, and landfall dissipation',
  /originWasLand:\s*!\(surfaceType === 2 \|\| surfaceType === 7\)/.test(app) &&
  /function applyTornadoSurfaceTransition\(/.test(app) &&
  /t\.landfallDissipating = true;/.test(app) &&
  /t\.waterIterations = \(t\.waterIterations \|\| 0\) \+ steps;/.test(app) &&
  /if \(t\.surfaceCellX !== cellX && elapsed >= 150\)/.test(app));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

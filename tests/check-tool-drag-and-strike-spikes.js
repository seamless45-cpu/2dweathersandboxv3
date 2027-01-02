// The two spikes the .47 profile could not explain, round 8.
//
// 1. Dragging any tool froze for about a second and then recovered.
// 2. Every lightning strike produced a harsh, sudden spike.
//
// Neither is in the simulation: the .47 report showed CPU max 7.7 ms and no
// section anywhere near a frame. Both turn out to be work that runs *around* the
// frame, which is why the per-section profile was blind to it:
//
// Downloads. Every readback here ends in getBufferSubData (or readPixels into a
//    client array), and that is a driver pipeline flush, not a copy. The
//    2026-12-13 phone profile already recorded 4.4 ms median / 74.2 ms max for
//    the lightning slot download with the fence ALREADY_SIGNALED - the stall was
//    inside the driver, waiting for a frame that was still queued. A strike asks
//    for exactly one such download, so every strike had a chance of paying it.
//    Downloads now go through gpuDownloadsDeferred(): they are only issued on a
//    frame whose GPU queue had already drained when the frame started, with a
//    starve guard so a device that is permanently a frame behind still gets its
//    thunder, shake and rod counts.
// Dragging. A canvas mousedown with no default suppressed lets the browser start
//    a native text selection or element drag under the pointer; that selection is
//    then composited over a canvas that is still redrawing - the freeze. app.js
//    had removed the blanket preventDefault() because it broke dat.gui, and the
//    canvas half of it was never restored. It is restored on the canvas only, and
//    index.html declares user-select/user-drag/touch-action for the same reason.
//    Pointer moves are also coalesced to one update per rendered frame: a
//    high-rate mouse or pen fires far more events than there are frames.
//
// Usage: node tests/check-tool-drag-and-strike-spikes.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = html.replace(/\/\*[\s\S]*?\*\//g, '');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (error) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (error && error.message ? error.message : error));
  }
}

function sliceBlock(source, opening) {
  const start = source.indexOf(opening);
  assert(start >= 0, opening + ' not found');
  let depth = 0, sawBrace = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') { depth++; sawBrace = true; }
    else if (source[i] === '}') {
      depth--;
      if (sawBrace && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('unbalanced braces after ' + opening);
}

/* ------------------------------------------------ 1. the download gate exists */

check('downloads are gated on an idle GPU queue, not on a timer', () => {
  const constLine = /const GPU_DOWNLOAD_STARVE_FRAMES = (\d+);/.exec(app);
  assert(constLine, 'GPU_DOWNLOAD_STARVE_FRAMES is missing');
  assert.strictEqual(Number(constLine[1]), 4, 'the starve guard is bounded by a constant, not a mood');
  const gate = sliceBlock(app, 'function gpuDownloadsDeferred()');
  assert(/if \(!gpuQueueBusy\)/.test(gate), 'the gate must key on the queue state, not on a counter');
  assert(/gpuDownloadDeferralFrames >= GPU_DOWNLOAD_STARVE_FRAMES/.test(gate),
    'the starve guard must let a download through eventually');
});

check('the queue state is sampled before the frame submits any work', () => {
  const assign = app.indexOf('gpuQueueBusy = gpuFrameFences.length > 0;');
  assert(assign > 0, 'gpuQueueBusy is never assigned');
  const drawStart = app.indexOf('function draw(frameTimestamp)');
  assert(assign > drawStart, 'gpuQueueBusy must be set inside draw()');
  // It must precede the first thing in the frame that can queue GPU work.
  const firstPoll = app.indexOf('pollWeatherBalloonReadback();', assign);
  assert(firstPoll > assign, 'gpuQueueBusy must be sampled before the first poll of the frame');
  // ...and after the fence sweep that tells it whether the queue drained.
  const sweep = app.lastIndexOf('gl.deleteSync(gpuFrameFences.shift());', assign);
  assert(sweep > drawStart && sweep < assign, 'the fence sweep must run before the sample');
});

/* --------------------------------------- 2. the gate behaves, not just exists */

function loadGate() {
  const consts = app.slice(app.indexOf('const GPU_DOWNLOAD_STARVE_FRAMES'),
                           app.indexOf('function gpuDownloadsDeferred()'));
  const fn = sliceBlock(app, 'function gpuDownloadsDeferred()');
  // let/const in the sandbox are lexical, so the test drives them through setters
  // rather than through properties on the sandbox object.
  const harness = '\nthis.gate = gpuDownloadsDeferred;' +
    '\nthis.setBusy = v => { gpuQueueBusy = v; };' +
    '\nthis.newFrame = () => { gpuDeferralLoggedThisFrame = false; };' +
    '\nthis.state = () => ({frames : gpuDownloadDeferralFrames, deferrals : gpuDownloadDeferralsTotal,' +
    ' forced : gpuDownloadForcedTotal});';
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(consts + fn + harness, sandbox);
  return sandbox;
}

check('an idle GPU never defers a download', () => {
  const s = loadGate();
  s.setBusy(false);
  for (let i = 0; i < 10; i++) {
    s.newFrame();
    assert.strictEqual(s.gate(), false, 'an idle queue must never defer');
  }
  assert.strictEqual(s.state().deferrals, 0);
});

check('a busy GPU defers, then starves the guard and retries once', () => {
  const s = loadGate();
  s.setBusy(true);
  const results = [];
  for (let frame = 0; frame < 8; frame++) {
    s.newFrame();
    results.push(s.gate());
  }
  // Four frames defer, the fifth allows one shared retry, then a fresh window
  // starts. A permanently busy GPU must not poll every tick forever.
  assert.deepStrictEqual(results, [true, true, true, true, false, true, true, true]);
  assert.strictEqual(s.state().deferrals, 7);
  assert.strictEqual(s.state().forced, 1, 'the bounded retry is counted, not silent');
});

check('a forced retry is shared and does not leak into the next frame', () => {
  const s = loadGate();
  s.setBusy(true);
  for (let frame = 0; frame < 4; frame++) {
    s.newFrame();
    assert.strictEqual(s.gate(), true);
  }
  s.newFrame();
  assert.strictEqual(s.gate(), false, 'the starvation window opens the retry');
  assert.strictEqual(s.gate(), false, 'every consumer shares that retry');
  s.newFrame();
  assert.strictEqual(s.gate(), true, 'the next busy frame starts a fresh deferral');
  assert.strictEqual(s.gate(), true, 'the new deferral is shared too');
});

check('one deferral per frame, however many sites ask', () => {
  const s = loadGate();
  s.setBusy(true);
  s.newFrame();
  assert.strictEqual(s.gate(), true);
  assert.strictEqual(s.gate(), true); // the balloon poll, the graph poll, ...
  assert.strictEqual(s.state().frames, 1, 'several sites in one frame are still one frame');
});

check('the gate resets as soon as the GPU catches up', () => {
  const s = loadGate();
  s.setBusy(true);
  s.newFrame();
  s.gate();
  assert.strictEqual(s.state().frames, 1);
  s.setBusy(false);
  s.newFrame();
  assert.strictEqual(s.gate(), false);
  assert.strictEqual(s.state().frames, 0, 'a drained queue proves nothing is starving');
});

/* -------------------------------------------- 3. every download site consults it */

check('the batch poller is gated as a whole', () => {
  const body = sliceBlock(app, 'function pollPendingGpuReadbacks()');
  const firstStatement = body.slice(body.indexOf('{') + 1).trim().split('\n')[0].trim();
  assert(/if \(gpuDownloadsDeferred\(\)\)/.test(body), 'pollPendingGpuReadbacks must be gated');
  assert(body.indexOf('if (gpuDownloadsDeferred())') < body.indexOf('acknowledgeManualLightning'),
    'the gate must come before any poll, or the first one still downloads');
  assert(firstStatement.length > 0);
});

check('skipped ticks harvest readbacks without submitting a new tornado query', () => {
  const body = sliceBlock(app, 'function pollPendingGpuReadbacks()');
  // This function is called by the cap/fence early-return paths, which do not
  // add a frame fence. pollTornadoGate() can dispatch another scan, so leaving
  // it here would poll that new query again on the next skipped tick.
  assert(!/pollTornadoGate\(\)/.test(body),
    'skipped-frame harvesting must leave tornado gate dispatch to a rendered frame');
  assert(/pollTornadoScan\(\)/.test(body), 'already-fenced scan data must still be harvested');
  const draw = sliceBlock(app, 'function draw(frameTimestamp)');
  assert(/if \(!gpuDownloadsDeferred\(\)\) \{[\s\S]*?pollTornadoGate\(\);/.test(draw),
    'the rendered-frame path must still harvest and dispatch the tornado gate');
});

check('direct tornado and generator-rod polls use the same busy-frame gate', () => {
  const draw = sliceBlock(app, 'function draw(frameTimestamp)');
  assert(/if \(!gpuDownloadsDeferred\(\)\) \{[\s\S]*?pollTornadoGate\(\);[\s\S]*?pollStormLabelScan\(\);/.test(draw),
    'the direct tornado batch must be deferred as a whole');
  assert(/if \(!gpuDownloadsDeferred\(\)\)\s*\n\s*pollGeneratorRodReadback\(\);/.test(draw),
    'generator-rod status and download must not poll through a busy queue');
});

check('both lightning downloads are gated at the frame boundary', () => {
  const helper = sliceBlock(app, 'function pollLightningReadbacksAtFrameBoundary(lightningActive = false)');
  assert(/const deferDownload = gpuDownloadsDeferred\(\);/.test(helper),
    'both snapshots must share the busy-GPU decision');
  assert(/manualLightningReadback\.poll\(deferDownload\)/.test(helper),
    'manual strikes must not download through the unguarded path');
  assert(/return !SETUP_MODE && !guiControls\.paused \? lightningReadback\.poll\(lightningActive \|\| deferDownload\) : null;/.test(helper),
    'natural strikes must keep both the active-flash and frame-boundary gates in live play');
  assert(/manualLightningReadback\.poll\(deferDownload\)/.test(helper),
    'the manual pending flag must not defer its own acknowledgement');
  assert(/manualLightningReadbackPending \|\| lightningActiveDetected \|\| lightActQueryPending\);/.test(app),
    'a pending strike-activity probe must conservatively stage the natural download');
  assert(/if \(atmosphereResetRequested\)\s*return null;/.test(helper),
    'an atmosphere reset must invalidate snapshots before they are harvested');

  const calls = [];
  const context = {
    gpuDownloadsDeferred: () => false,
    manualLightningReadback: { hasPending: () => true, poll: defer => { calls.push(['manual', defer]); return null; } },
    lightningReadback: { hasPending: () => true, poll: defer => { calls.push(['natural', defer]); return null; } },
    acknowledgeManualLightning: () => {},
    atmosphereResetRequested: false,
    SETUP_MODE: false,
    guiControls: { paused: false }
  };
  vm.createContext(context);
  vm.runInContext(helper + '\nthis.pollLightning = pollLightningReadbacksAtFrameBoundary;', context);
  context.pollLightning(true);
  assert.strictEqual(calls[0][0], 'manual');
  assert.strictEqual(calls[0][1], false, 'active-flash state must not defer manual acknowledgement');
  assert.strictEqual(calls[1][0], 'natural');
  assert.strictEqual(calls[1][1], true, 'natural strikes must remain staged during an active flash');

  let idleGateCalls = 0;
  context.manualLightningReadback.hasPending = () => false;
  context.lightningReadback.hasPending = () => false;
  context.gpuDownloadsDeferred = () => { idleGateCalls++; return false; };
  context.pollLightning(true);
  assert.strictEqual(idleGateCalls, 0, 'idle frames must not advance the download starvation counter');

  const draw = sliceBlock(app, 'function draw(frameTimestamp)');
  const queueSample = draw.indexOf('gpuQueueBusy = gpuFrameFences.length > 0;');
  const harvest = draw.indexOf('let completedLightning = pollLightningReadbacksAtFrameBoundary(lightningActiveAtFrameBoundary);');
  const frameBegin = draw.indexOf("gpuProfiler.begin('frame')");
  assert(queueSample >= 0 && harvest > queueSample && harvest < frameBegin,
    'the snapshots must be harvested after queue sampling but before frame submission');
  const afterFrameBegin = draw.slice(frameBegin);
  assert(!/lightningReadback\.poll\(|manualLightningReadback\.poll\(\)/.test(afterFrameBegin),
    'no lightning snapshot may be downloaded after simulation commands are queued');
});

check('no periodic readback was left downloading on a busy frame', () => {
  const sites = {
    'precipitation count': /if \(!gpuDownloadsDeferred\(\)\)\s*\n\s*applyPrecipitationCount\(precipitationCountReadback\.poll\(\)\)/,
    'weather station': /if \(!gpuDownloadsDeferred\(\)\)\s*\n\s*pollWeatherStationReadback\(\)/,
    'weather balloon': /function pollWeatherBalloonReadback\(\)\s*\{[\s\S]{0,400}?gpuDownloadsDeferred\(\)/,
    'ambient sound': /#pollAmbientSoundReadback\(\)\s*\{[\s\S]{0,400}?gpuDownloadsDeferred\(\)/,
    'sounding graph column': /poll : function\(\) \{\s*\n\s*if \(!this\.sync\) return false;\s*\n\s*if \(gpuDownloadsDeferred\(\)\) return false;/,
    'aircraft telemetry': /#aircraftSampleSync && !gpuDownloadsDeferred\(\)/
  };
  for (const [name, pattern] of Object.entries(sites))
    assert(pattern.test(app), name + ' still downloads regardless of the queue');
});

/* ------------------------------------------------ 4. dragging a tool is a drag */

const mouseDown = sliceBlock(app, 'function mouseDownEvent(e)');

check('mousedown suppresses the browser default on the canvas only', () => {
  assert(/if \(e\.target === canvas \|\| e\.target === graphCanvas\)\s*\n\s*e\.preventDefault\(\);/.test(mouseDown),
    'a canvas drag must not start a native text selection or element drag');
  // The blanket preventDefault() is what broke dat.gui; it must not come back as the
  // first statement of the handler, where it would swallow every click on the page.
  const handlerBody = mouseDown.slice(mouseDown.indexOf('{') + 1).trim();
  assert(!/^e\.preventDefault\(\);/.test(handlerBody),
    'an unconditional preventDefault() at the top of mouseDownEvent breaks dat.gui');
  assert(!/event\.preventDefault\(\);\s*\/\/ caused problems/.test(app),
    'the old blanket call is commented out, not restored');
  assert(!/preventDefault\(\);\s*\/\/ caused problems with dat\.gui/.test(app),
    'the old blanket call is commented out, not restored');
});

check('a canvas press takes focus off panel controls, so shortcuts keep working', () => {
  // preventDefault stops the press from moving focus, and the keydown handler ignores
  // keys while a form control has focus, so the handler has to blur it itself.
  let blurred = 0, prevented = 0;
  const canvas = {}, graphCanvas = {};
  const document = { body: {}, activeElement: { blur: () => blurred++ } };
  const handler = new Function('canvas', 'graphCanvas', 'document', `return (${mouseDown});`)(canvas, graphCanvas, document);
  const press = target => handler({ target, button: 3, preventDefault: () => prevented++ });
  press(canvas);
  assert.strictEqual(blurred, 1, 'a press on the simulation canvas must blur the focused control');
  press({});
  assert.strictEqual(blurred, 1, 'presses elsewhere must leave focus alone');
  assert.strictEqual(prevented, 1);
});

check('the canvas cannot be dragged or selected at all', () => {
  assert(/canvas\.addEventListener\('dragstart', function\(e\) \{ e\.preventDefault\(\); \}\)/.test(app),
    'a dragstart that slips past mousedown must still be refused');
  assert(/canvas\.addEventListener\('selectstart', function\(e\) \{ e\.preventDefault\(\); \}\)/.test(app),
    'selectstart on the canvas starts the same selection');
  const rule = /#mainCanvas\s*\{([^}]*)\}/.exec(css);
  assert(rule, '#mainCanvas rule missing');
  assert(/user-select\s*:\s*none/.test(rule[1]), 'the canvas must not be selectable');
  assert(/-webkit-user-drag\s*:\s*none/.test(rule[1]), 'the canvas must not be natively draggable');
  assert(/touch-action\s*:\s*none/.test(rule[1]), 'touch gestures on the canvas must stay cancelled');
});

check('pointer moves are coalesced to one update per frame', () => {
  assert(/window\.addEventListener\('mousemove', queuePointerPreviewPosition\);/.test(app), 'the mousemove listener is gone');
  const listener = sliceBlock(app, 'function queuePointerPreviewPosition(event)');
  assert(!/getCanvasDisplayRect\(\)/.test(listener),
    'the listener must not resolve the canvas rect per event; a 240 Hz pen does that 240 times a second');
  // Terrain setup previews immediately; while simulating the position is only recorded.
  assert(/else \{\s*pendingPointerClientX = event\.clientX;\s*pendingPointerClientY = event\.clientY;/.test(listener),
    'the position must be recorded');
  const apply = sliceBlock(app, 'function applyPendingPointerPosition()');
  assert(/if \(pendingPointerClientX === null\)/.test(apply), 'an unchanged pointer is not a move');
  assert(/TOOL_WALL_SEA/.test(apply) && /TOOL_SUPER_LAKE/.test(apply),
    'the lake/sea y-lock must survive the move into the frame');
  assert(/middleMousePressed/.test(apply), 'panning must survive the move into the frame');
  // It has to be applied before anything reads mouseX: the brush, CAPE hover, the graph.
  const call = app.indexOf('applyPendingPointerPosition();');
  const drawStart = app.indexOf('function draw(frameTimestamp)');
  const queueSample = app.indexOf('gpuQueueBusy = gpuFrameFences.length > 0;');
  assert(call > drawStart && call < queueSample,
    'the coalesced position must be applied at the top of the frame');
});

check('the brush still paints from the same coordinates', () => {
  // mouseX/mouseY keep their meaning: the coalescing only changes *when* they update.
  assert(/mouseXinSim = .*mouseX/.test(app), 'the brush must still read mouseX');
  const apply = sliceBlock(app, 'function applyPendingPointerPosition()');
  assert(/\(guiControls\.tool == 'TOOL_WALL_SEA' \|\| guiControls\.tool == 'TOOL_SUPER_LAKE'\) && leftMousePressed/.test(apply),
    'the lake/sea y-lock moved out of the listener but must not be dropped');
  assert(/pendingPointerForcesY \|\|/.test(apply),
    'the press itself must set y, or a lake is planted at the last hovered height');
});

/* --------------------------------- 5. brush input does not force full bloom */

check('brush and strike inputs leave bloom to its setting and bright-pixel gate', () => {
  assert(!/const bloomForcedActive/.test(app), 'no tool or strike forces the full-screen bloom pyramid');
  assert(/bright pixels|bright-pass/.test(app),
    'the bright-pixel gate remains explicit in the bloom implementation');
  assert(/const bloomFullNeeded = bloomDetectedBright \|\| !drawGateQuerySupported;/.test(app),
    'real scene highlights must still trigger bloom through the normal bright-pass gate');
  assert(!/lightningBloomParity/.test(app), 'a strike must not select the raw whole-scene bloom branch');
  assert(/vec3 lightning = sceneCol - background;/.test(fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8')),
    'the bounded bolt/background isolation remains in the bright pass');
  assert(!/hasFireOrBuiltWalls.*bloomForcedActive|bloomForcedActive.*hasFireOrBuiltWalls/.test(app),
    'fire and built walls still use their actual scene brightness');
});

/* --------------------------------------- 6. the report can prove it next round */

check('the report exposes the gate, so the next profile can attribute it', () => {
  assert(/gpuDownloads: \{deferralsTotal : gpuDownloadDeferralsTotal/.test(app),
    'weatherPerformanceReport must report the download gate');
  assert(/forcedTotal : gpuDownloadForcedTotal/.test(app));
  assert(/starveFrames : GPU_DOWNLOAD_STARVE_FRAMES/.test(app));
});

/* ------------------------------- 7. nothing that made a strike feel right moved */

check('strike feedback is still driven by the same queries, not by the download', () => {
  assert(/lightningEventGate\.request\(lightningDataTextures\[lightningDataSrc\]/.test(app),
    'the per-frame 1x1 gate that detects a strike must stay on the GPU');
  assert(/soundSystem\.soundThunder\(/.test(app), 'thunder must still play per strike');
  assert(/triggerOrdinaryLightningCameraShake\(/.test(app), 'camera shake must still fire per strike');
  assert(/damagePowerLinesFromStrike\(/.test(app), 'power line damage must still be applied');
  // The gate must never be what decides *whether* a strike happened: only when it downloads.
  // The order matters: the gate answers whether a slot is worth downloading, so it is
  // polled before the readback request, never after it.
  const gatePoll = app.indexOf('const lightningEventReady = lightningEventGate.poll(');
  const request = app.indexOf('const request = lightningReadback.request(');
  assert(gatePoll > 0 && request > gatePoll,
    'the strike must still be detected by the event gate poll, before any readback is requested');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

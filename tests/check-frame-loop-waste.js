// The frame loop's remaining per-frame waste, executed rather than grepped.
//
// Three things ran on every single animation frame and did work that only a
// change justifies:
//
//   - the storm/tornado labels wrote style.display, className, textContent and
//     transform for up to twelve DOM nodes every frame (and rewrote the hidden
//     layer's display every frame when there was nothing to show),
//   - the diagnostic overlay rewrote the legend's hidden flag and two classes
//     every frame, and re-hid the CAPE tooltip every frame,
//   - the camera-shake path returned four fresh {x, y} objects per frame, and
//     the temporal-view check allocated a three-element array plus a closure
//     for .some().
//
// The functions are pulled out of app.js and run against a counting fake DOM,
// so the assertions are about writes actually made, not about source text.
//
// Usage: node tests/check-frame-loop-waste.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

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

// Slice one function (or any brace block) out of app.js by its opening text.
function sliceBlock(source, opening, label) {
  const start = source.indexOf(opening);
  assert(start >= 0, (label || opening) + ' not found in app.js');
  let depth = 0, sawBrace = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') { depth++; sawBrace = true; }
    else if (ch === '}') {
      depth--;
      if (sawBrace && depth === 0)
        return source.slice(start, i + 1);
    }
  }
  throw new Error('unbalanced braces after ' + (label || opening));
}

/* ------------------------------------------------------------------ fake DOM */

function makeNode() {
  const node = {
    writes: 0,
    children: [],
    style: {},
    className: '',
    textContent: '',
    hidden: false,
    classList: {
      sets: [],
      toggle(name, on) { node.classList.sets.push([name, !!on]); node.writes++; }
    },
    appendChild(child) { node.children.push(child); return child; },
    setAttribute() { node.writes++; }
  };
  Object.defineProperty(node, 'firstChild', { get() { return node.children[0]; } });
  Object.defineProperty(node, 'lastChild', { get() { return node.children[node.children.length - 1]; } });
  node.style = {
    _display: '',
    _transform: '',
    get display() { return this._display; },
    set display(v) { node.writes++; this._display = v; },
    get transform() { return this._transform; },
    set transform(v) { node.writes++; this._transform = v; }
  };
  // className / textContent count as writes too.
  let className = '', textContent = '', hidden = false;
  Object.defineProperty(node, 'hidden', {
    get() { return hidden; },
    set(v) { if (v !== hidden) node.writes++; hidden = v; }
  });
  // hidden was initialised above through the plain property; start the write
  // count after the fixture is built.
  node.writes = 0;
  Object.defineProperty(node, 'className', {
    get() { return className; },
    set(v) { if (v !== className) node.writes++; className = v; }
  });
  Object.defineProperty(node, 'textContent', {
    get() { return textContent; },
    set(v) { if (v !== textContent) node.writes++; textContent = v; }
  });
  return node;
}

function makeTextNode() {
  const el = makeNode();
  return el;
}

/* -------------------------------------------------- storm / tornado labels */

check('labels: a steady frame writes nothing; a camera move writes only transforms', () => {
  const declarations = app.match(/let stormLabelsShown = false;\s*\n\s*let stormLabelsShownCount = 0;/);
  assert(declarations, 'the label show-state declarations are missing from app.js');
  const renderSrc = sliceBlock(app, 'function renderStormLabels()', 'renderStormLabels');

  const layer = makeNode();
  const state = {
    guiControls: { showStormLabels: true, showTornadoLabels: true, displayMode: 'DISP_REAL', wrapHorizontally: true },
    SETUP_MODE: false,
    airplaneMode: false,
    sim_res_x: 100,
    sim_res_y: 50,
    activeStormCells: [],
    activeMicrobursts: [],
    tornadoes: [{ x: 0.5, topY: 0.4, isWaterspout: false, damageMph: 90 }],
    stormLabelNodes: [],
    stormLabelsLayer: layer,
    stormLabelsShown: false,
    stormLabelsShownCount: 0,
    displayWidth: 800,
    displayHeight: 400,
    cameraShift: 0
  };

  const sandbox = {
    ...state,
    clamp: (v, lo, hi) => Math.min(Math.max(v, lo), hi),
    mod: (a, b) => ((a % b) + b) % b,
    Boolean,
    Math,
    document: {
      createElement() {
        const node = makeNode();
        // firstChild / lastChild are the two spans the labels use
        node.appendChild(makeTextNode());
        node.appendChild(makeTextNode());
        return node;
      }
    },
    getStormLabelsLayer: () => layer,
    getCanvasDisplayWidth: () => sandbox.displayWidth,
    getCanvasDisplayHeight: () => sandbox.displayHeight,
    simToScreenX: cellX => cellX * (sandbox.displayWidth / sandbox.sim_res_x) + sandbox.cameraShift,
    simToScreenY: row => sandbox.displayHeight - row * (sandbox.displayHeight / sandbox.sim_res_y),
    tornadoEfLabel: speed => 'EF' + Math.min(5, Math.floor(speed / 20))
  };
  sandbox.getStormLabelsLayer = () => sandbox.stormLabelsLayer;
  sandbox.guiControls = sandbox.guiControls;
  vm.createContext(sandbox);
  vm.runInContext(declarations[0] + '\n' + renderSrc +
    '\nthis.renderStormLabels = renderStormLabels;\n' +
    'this.getStormLabelsShown = () => stormLabelsShown;' +
    'this.getShownCount = () => stormLabelsShownCount;', sandbox);

  // Frame 1: everything is written (there was nothing on screen before).
  sandbox.renderStormLabels();
  assert(sandbox.getStormLabelsShown(), 'the layer must be shown once there is a label');
  assert.strictEqual(sandbox.getShownCount(), 1, 'one tornado label is placed');
  const firstNode = sandbox.stormLabelNodes[0];
  assert(firstNode, 'a label node must be created');
  assert(firstNode.writes > 0, 'the first frame must actually paint the label');

  // Frame 2: identical camera, identical data — no writes at all.
  const writesAfterFirstFrame = firstNode.writes;
  const layerWrites = layer.writes;
  sandbox.renderStormLabels();
  assert.strictEqual(firstNode.writes, writesAfterFirstFrame,
    'an unchanged label must not rewrite class/text/transform (' +
    (firstNode.writes - writesAfterFirstFrame) + ' writes)');
  assert.strictEqual(layer.writes, layerWrites, 'an unchanged layer must not rewrite display');

  // Frame 3: the camera moves — the transform follows, the text does not.
  sandbox.cameraShift = 40;
  const beforeMove = firstNode.writes;
  sandbox.renderStormLabels();
  assert.strictEqual(firstNode.writes, beforeMove + 1,
    'a camera move must write the transform only (' + (firstNode.writes - beforeMove) + ' writes)');
  assert(/translate\(/.test(firstNode.style.transform), 'the transform must track the camera');

  // Frame 4: the funnel is gone — the layer and the node are hidden once.
  sandbox.tornadoes = [];
  sandbox.renderStormLabels();
  assert.strictEqual(sandbox.getStormLabelsShown(), false, 'the layer must hide when nothing is shown');
  assert.strictEqual(firstNode.style.display, 'none', 'the node must be hidden');
  const hiddenWrites = layer.writes + firstNode.writes;
  sandbox.renderStormLabels();
  sandbox.renderStormLabels();
  assert.strictEqual(layer.writes + firstNode.writes, hiddenWrites,
    'a hidden layer must not be re-hidden every frame');
});

/* -------------------------------------------------- diagnostic overlay */

check('diagnostic legend: steady frames do not rewrite hidden state or classes', () => {
  const marker = app.match(/let lastDiagnosticLegendKey = null;/);
  assert(marker, 'lastDiagnosticLegendKey is missing from app.js');
  const hideSrc = sliceBlock(app, 'function hideCapeHoverTooltip()', 'hideCapeHoverTooltip');
  const overlaySrc = sliceBlock(app, 'function updateDiagnosticOverlays()', 'updateDiagnosticOverlays');

  const legend = makeNode();
  const tooltip = makeNode();
  tooltip.hidden = true;
  tooltip.writes = 0;
  legend.writes = 0;
  const sandbox = {
    lastDiagnosticLegendKey: null,
    diagnosticLegend: legend,
    capeHoverTooltip: tooltip,
    guiControls: { displayMode: 'DISP_REAL' },
    SETUP_MODE: false,
    mouseXinSim: null,
    mouseYinSim: null,
    pollCapeHoverReadback: () => {},
    getUniformLoc: () => null,
    console,
    Math,
    performance
  };
  vm.createContext(sandbox);
  vm.runInContext('let lastDiagnosticLegendKey = null;\n' + hideSrc + '\n' + overlaySrc +
    '\nthis.updateDiagnosticOverlays = updateDiagnosticOverlays;', sandbox);

  sandbox.updateDiagnosticOverlays();
  const afterFirst = legend.writes;
  sandbox.updateDiagnosticOverlays();
  sandbox.updateDiagnosticOverlays();
  assert.strictEqual(legend.writes, afterFirst,
    'repeated frames in DISP_REAL must not touch the legend (' + (legend.writes - afterFirst) + ' writes)');
  assert.strictEqual(afterFirst, 3, 'the first frame applies hidden + the two class toggles');
  assert.strictEqual(tooltip.writes, 0, 'an already-hidden tooltip must not be re-hidden');

  // Switching to the CAPE legend must apply exactly once.
  sandbox.guiControls.displayMode = 'DISP_CAPE';
  sandbox.updateDiagnosticOverlays();
  const afterCape = legend.writes;
  sandbox.updateDiagnosticOverlays();
  sandbox.updateDiagnosticOverlays();
  assert.strictEqual(legend.writes, afterCape, 'the CAPE legend must be written once, not per frame');
  assert.strictEqual(legend.classList.sets.length, 4, 'both modes toggle their own class exactly once');
});

/* ------------------------------------------------------- camera shake */

check('camera shake: offsets are recycled objects, and the maths uses the scaled lifetime', () => {
  const hashAt = app.indexOf('function hashShakeStep(seed, step)');
  const shakeAt = app.indexOf('function getLightningShakeOffset(nowMs)');
  assert(hashAt > 0 && shakeAt > hashAt, 'the shake helpers are not where the test expects them');
  const block = app.slice(hashAt, shakeAt);
  const getShakeSrc = sliceBlock(app.slice(shakeAt), 'function getLightningShakeOffset(nowMs)', 'getLightningShakeOffset');
  const constSrc = [
    'const SHAKE_DURATION_SCALE = 2.5;',
    'const ORDINARY_SHAKE_DURATION_SEC = 0.45 * SHAKE_DURATION_SCALE;',
    'const ORDINARY_SHAKE_DECAY_PER_SEC = 10.0 / SHAKE_DURATION_SCALE;',
    'const FIREWORK_SHAKE_DURATION_SEC = 0.32 * SHAKE_DURATION_SCALE;',
    'const FIREWORK_SHAKE_DECAY_PER_SEC = 13.0 / SHAKE_DURATION_SCALE;',
    'const SUPERBOLT_SHAKE_HZ = 9.0;',
    'const SUPERBOLT_SHAKE_DURATION_MS = 650.0 * SHAKE_DURATION_SCALE;',
    'const SUPERBOLT_SHAKE_PEAK_AMP = 0.024;',
    'const SUPERBOLT_SHAKE_DECAY_PER_SEC = 7.5 / SHAKE_DURATION_SCALE;',
    'const HYPERBOLT_SHAKE_HZ = 11.0;',
    'const HYPERBOLT_SHAKE_DURATION_MS = 12500.0 * SHAKE_DURATION_SCALE;',
    'const HYPERBOLT_SHAKE_PEAK_AMP = 0.450;',
    'const HYPERBOLT_SHAKE_DECAY_PER_SEC = 0.44 / SHAKE_DURATION_SCALE;'
  ].join('\n');

  const sandbox = {
    SETUP_MODE: false,
    guiControls: { cameraShakeEnabled: true },
    canvas_aspect: 1.6,
    cam: { curZoom: 1.0 },
    ordinaryShakeStartTimeMs: -1,
    ordinaryShakePhaseSeed: 0,
    superboltShakeStartTimeMs: -1,
    superboltShakePhaseSeed: 0,
    hyperboltShakeStartTimeMs: -1,
    hyperboltShakePhaseSeed: 0,
    fireworkShakeStartTimeMs: -1,
    fireworkShakePhaseSeed: 0,
    performance,
    Math,
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(constSrc + '\n' + block + '\n' + getShakeSrc, sandbox);

  // Quiet sky: the same zero object every frame.
  const idleA = sandbox.getLightningShakeOffset(1000);
  const idleB = sandbox.getLightningShakeOffset(1016);
  assert.strictEqual(idleA, idleB, 'an idle frame must return the shared zero offset');

  // A superbolt mid-shake: still one object, and it matches the documented curve.
  sandbox.superboltShakeStartTimeMs = 1000;
  sandbox.superboltShakePhaseSeed = 12.5;
  const shakeA = sandbox.getLightningShakeOffset(1250);
  // Read the values out before the next call: the object is shared by design.
  const shakeX = shakeA.x;
  const shakeY = shakeA.y;
  const shakeB = sandbox.getLightningShakeOffset(1250);
  assert.strictEqual(shakeA, shakeB, 'a shaking frame must not allocate a new offset object');
  const elapsedSec = 0.25;
  const decay = Math.exp(-3.0 * elapsedSec);
  const phaseCycles = elapsedSec * 9.0;
  const wave = Math.sin(2 * Math.PI * phaseCycles);
  const angle = sandbox.hashShakeStep(12.5, Math.floor(phaseCycles)) * Math.PI * 2;
  const amp = 0.024 * decay * wave;
  const denom = 1.6 * 1.0;
  assert(Math.abs(shakeX - (amp * Math.cos(angle)) / denom) < 1e-9, 'shake x drifted from the pinned curve');
  assert(Math.abs(shakeY - (amp * Math.sin(angle)) / denom) < 1e-9, 'shake y drifted from the pinned curve');

  // Each former cutoff still has motion in the new, longer envelope, and each
  // shake ends at exactly 2.5 times its former duration.
  const durationCases = [
    ['ordinary', 'getOrdinaryLightningShakeOffset', 'ordinaryShakeStartTimeMs', 450, 1125],
    ['superbolt', 'getSuperboltShakeOffset', 'superboltShakeStartTimeMs', 650, 1625],
    ['hyperbolt', 'getHyperboltShakeOffset', 'hyperboltShakeStartTimeMs', 12600, 31250],
    ['Fireworks', 'getFireworkShakeOffset', 'fireworkShakeStartTimeMs', 320, 800]
  ];
  for (const [name, getter, startVariable, formerCutoff, newDuration] of durationCases) {
    sandbox[startVariable] = 1000;
    const during = sandbox[getter](1000 + formerCutoff);
    assert(Math.hypot(during.x, during.y) > 0, name + ' shake ended before its scaled duration');
    sandbox[startVariable] = 1000;
    const ended = sandbox[getter](1000 + newDuration);
    assert.strictEqual(ended.x, 0, name + ' shake x must stop at the scaled duration');
    assert.strictEqual(ended.y, 0, name + ' shake y must stop at the scaled duration');
  }

  // The master toggle still forgets every pending shake.
  sandbox.superboltShakeStartTimeMs = 1000;
  sandbox.guiControls.cameraShakeEnabled = false;
  const off = sandbox.getLightningShakeOffset(1100);
  assert.strictEqual(off.x, 0);
  assert.strictEqual(off.y, 0);
  assert.strictEqual(sandbox.superboltShakeStartTimeMs, -1, 'the toggle must cancel a pending shake');
});

/* ------------------------------------------------------- resize coalescing */

check('resize: a burst of resize events reallocates the render targets once', () => {
  assert(/const RESIZE_SETTLE_MS = 120;/.test(app), 'RESIZE_SETTLE_MS is missing from app.js');
  const scheduleSrc = sliceBlock(app, 'function scheduleCanvasResize()', 'scheduleCanvasResize');
  const calls = [];
  let rafCallback = null;
  let timer = null;
  const sandbox = {
    resizeAnimationFrame: undefined,
    resizeSettleTimer: undefined,
    RESIZE_SETTLE_MS: 120,
    syncCanvasAspect: () => {},
    requestAnimationFrame: fn => { rafCallback = fn; return 1; },
    clearTimeout: id => { if (timer && timer.id === id) timer = null; },
    setTimeout: (fn, ms) => { timer = { fn, ms, id: calls.length + 100 }; return timer.id; },
    resizeSimulationCanvases: () => { calls.push('resize'); },
    console
  };
  vm.createContext(sandbox);
  vm.runInContext('const RESIZE_SETTLE_MS = 120;\n' + scheduleSrc +
    '\nthis.scheduleCanvasResize = scheduleCanvasResize;', sandbox);

  // Three listeners fire on consecutive frames, as a phone URL bar collapse does.
  for (let frame = 0; frame < 3; frame++) {
    rafCallback = null;
    sandbox.scheduleCanvasResize();
    sandbox.scheduleCanvasResize();
    sandbox.scheduleCanvasResize();
    assert(rafCallback, 'a resize must schedule one animation-frame check');
    rafCallback();  // the frame arrives; the timer is (re)armed
  }
  assert.strictEqual(calls.length, 0, 'no reallocation while the size is still moving');
  assert(timer, 'a settle timer must be pending after the burst');
  assert.strictEqual(timer.ms, 120, 'the settle timer must use RESIZE_SETTLE_MS');

  // The size stops changing: the settle timer fires and reallocates once.
  timer.fn();
  assert.strictEqual(calls.length, 1, 'the settled resize must reallocate exactly once, got ' + calls.length);
  // A later, quiet resize still works (the timer slot was cleared).
  timer = null;
  rafCallback = null;
  sandbox.scheduleCanvasResize();
  rafCallback();
  assert(timer, 'a new resize burst must arm a new settle timer');
  timer.fn();
  assert.strictEqual(calls.length, 2, 'the next settled resize must reallocate again');
});

/* ------------------------------------------------------ source invariants */

check('the temporal view is compared without allocating an array and a closure', () => {
  assert(!/currentTemporalView/.test(app), 'currentTemporalView is still allocated per frame');
  assert(!/\.some\(\(value, index\) => value != temporalPreviousView\[index\]\)/.test(app),
    'the per-frame .some() closure is still there');
  assert(/renderViewX != previousTemporalView\[0\]/.test(app), 'the field-by-field comparison is missing');
  assert(/previousTemporalView\[0\] = renderViewX;/.test(app), 'the previous view must be updated in place');
});

check('the draw loop still takes the shake offset from the same call site', () => {
  assert(/const shakeOffset = getLightningShakeOffset\(performance\.now\(\)\);/.test(app));
  assert(/const renderViewX = cam\.curXpos \+ shakeOffset\.x;/.test(app));
  assert(/const renderViewY = cam\.curYpos \+ shakeOffset\.y;/.test(app));
});

check('the shake getters return no fresh literals on any path', () => {
  const start = app.indexOf('function getOrdinaryLightningShakeOffset(nowMs)');
  const end = app.indexOf('function getLightningShakeOffset(nowMs)');
  const body = app.slice(start, end);
  assert(!/return \{/.test(body), 'a shake getter still returns an object literal');
  assert((body.match(/return shakeOffsetZero;/g) || []).length >= 3, 'the early-outs must share the zero object');
});

check('ambient-sound sample application accumulates without allocating vectors', () => {
  const start = app.search(/\n\s*#applyAmbientSoundSample\(sample\)\s*\n\s*\{/);
  assert(start > 0, 'the ambient sound sample path moved');
  const body = sliceBlock(app.slice(start), '#applyAmbientSoundSample(sample)', '#applyAmbientSoundSample');
  const loopStart = body.indexOf('for (let i = 0; i < sampleWidth; i++)');
  assert(loopStart > 0, 'the wall-type loop is missing');
  const loopEnd = body.indexOf('}', body.indexOf('urbanY += rightGain;'));
  assert(loopEnd > loopStart, 'the wall-type loop end could not be found');
  const loop = body.slice(loopStart, loopEnd);
  assert(!/new Vec2D/.test(loop), 'the per-column loop still allocates Vec2D objects');
  assert(!/\.add\(|\.mult\(/.test(loop), 'the per-column loop still builds vectors');
  assert(/forestX \+= leftGain \* vegetationNorm;/.test(loop), 'the forest left gain sum is missing');
  assert(/beachX \+= leftGain;/.test(loop) && /urbanY \+= rightGain;/.test(loop), 'the beach/urban sums are missing');
  assert(/this\.setAmbientSoundLeftRight\('forest_sound', 'forest\.mp3', forestX \* forestMult, forestY \* forestMult\);/.test(body),
    'the forest level must be handed over as the multiplied sums');
  assert(/distVolumeMult \* 0\.15/.test(body), 'the forest gain weight must stay at 0.15 of the distance volume');
});

/* ------------------------------------------ CAPE hover without :hover */

check('the CAPE tooltip never asks the selector engine per frame', () => {
  assert(!/canvas\.matches\(':hover'\)/.test(app), "matches(':hover') is still evaluated in the frame path");
  assert(/let pointerOverCanvas = false;/.test(app), 'the tracked hover flag is missing');
  assert(/canvas\.addEventListener\('mouseenter', function\(\) \{ pointerOverCanvas = true; \}\);/.test(app) &&
         /canvas\.addEventListener\('mouseleave', function\(\) \{ pointerOverCanvas = false; \}\);/.test(app),
    'the enter/leave listeners are missing');
  assert(/const pointerInside = pointerOverCanvas && mouseX >= 0/.test(app), 'the tooltip must use the tracked flag');
});

check('legend and tooltip: CAPE mode with the pointer away writes nothing', () => {
  const hideSrc = sliceBlock(app, 'function hideCapeHoverTooltip()', 'hideCapeHoverTooltip');
  const overlaySrc = sliceBlock(app, 'function updateDiagnosticOverlays()', 'updateDiagnosticOverlays');
  const legend = makeNode();
  const tooltip = makeNode();
  tooltip.hidden = true;
  tooltip.writes = 0;
  const sandbox = {
    diagnosticLegend: legend,
    capeHoverTooltip: tooltip,
    guiControls: { displayMode: 'DISP_CAPE', wrapHorizontally: true },
    SETUP_MODE: false,
    mouseXinSim: 0.5,
    mouseYinSim: 0.5,
    mouseX: 100,
    mouseY: 100,
    pointerOverCanvas: false,
    canvas: { matches: () => { throw new Error("matches(':hover') must not be called from the frame loop"); } },
    sim_res_x: 100,
    sim_res_y: 50,
    lastCapeHoverUpdateTime: 0,
    capeHoverReadback: { batch: null, column: 0, syncCapable: true },
    capeHoverValues: [0, 0, 0, 0],
    lastCapeHoverKey: null,
    lastCapeHoverLeft: null,
    lastCapeHoverTop: null,
    pollCapeHoverReadback: () => {},
    requestCapeHoverReadback: () => true,
    getCanvasDisplayRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
    console,
    Math,
    performance,
    window: { innerWidth: 1024, innerHeight: 768 }
  };
  vm.createContext(sandbox);
  vm.runInContext('let lastDiagnosticLegendKey = null;\nlet pointerOverCanvas = false;\n' + hideSrc + '\n' + overlaySrc +
    '\nthis.updateDiagnosticOverlays = updateDiagnosticOverlays;', sandbox);
  sandbox.updateDiagnosticOverlays();
  assert.strictEqual(tooltip.hidden, true, 'the tooltip must stay hidden with the pointer away');
  assert.strictEqual(tooltip.writes, 0, 'the hidden tooltip must not be rewritten');
});

/* ------------------------------------- variant pump without a snapshot */

check('the per-frame variant pump does not copy the map', () => {
  assert(!/\[\.\.\.lazyFragmentVariants\.values\(\)\]/.test(app), 'the per-frame snapshot is still there');
  const pumpSrc = sliceBlock(app, 'function pumpLazyFragmentVariants()', 'pumpLazyFragmentVariants');
  const seen = [];
  const entries = new Map();
  for (let i = 0; i < 3; i++)
    entries.set('v' + i, { id: 'v' + i });
  const sandbox = {
    lazyFragmentVariants: entries,
    commitLazyVariant: entry => {
      seen.push(entry.id);
      entries.delete(entry.id);  // the real commit removes the entry when it links
      return entry;
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(pumpSrc + '\nthis.pumpLazyFragmentVariants = pumpLazyFragmentVariants;', sandbox);
  sandbox.pumpLazyFragmentVariants();
  assert.deepStrictEqual(seen, ['v0', 'v1', 'v2'],
    'every pending variant must be visited once, in order, while entries delete themselves');
  assert.strictEqual(entries.size, 0);
});

/* ----------------------------------------------- frame-drop accounting */

check('the performance report counts dropped frames against its own median', () => {
  const profilerSrc = app.slice(app.indexOf('function createGpuPerformanceProfiler('),
    app.indexOf('// global framebuffers for measurements'));
  assert(/frameDrops: frameDropSummary\(frameIntervals\)/.test(profilerSrc),
    'the report does not expose frameDrops');
  const gl = {
    QUERY_RESULT_AVAILABLE: 3, QUERY_RESULT: 4,
    getExtension: () => null,     // no timer queries: this is about the interval accounting
    getParameter: () => 0
  };
  let now = 0;
  const sandbox = {performance: {now: () => now}, Object, Number, Math};
  vm.createContext(sandbox);
  vm.runInContext(profilerSrc + '\nthis.createGpuPerformanceProfiler = createGpuPerformanceProfiler;', sandbox);
  const profiler = sandbox.createGpuPerformanceProfiler(gl, true);

  // Seven intervals: six at 16 ms and one 352 ms hitch.
  const frames = [0, 16, 32, 48, 400, 416, 432, 448];
  for (const t of frames) {
    now = t;
    profiler.frame(0);
    profiler.finish();
  }
  const report = profiler.report();
  assert(report.frameDrops, 'frameDrops is missing from the report');
  assert.strictEqual(report.frameDrops.frames, 7, 'every interval after the first frame must be counted');
  assert.strictEqual(report.frameDrops.medianMs, 16, 'the median interval is the steady 16 ms');
  assert.strictEqual(report.frameDrops.over2xMedian, 1, 'exactly one frame was more than twice the median');
  assert.strictEqual(report.frameDrops.over3xMedian, 1, 'the 352 ms hitch is also more than three times it');
  assert.strictEqual(report.frameDrops.worstMs, 352, 'the worst interval must be reported');

  // A steady 120 Hz run reports no drops.
  const steady = sandbox.createGpuPerformanceProfiler(gl, true);
  now = 0;
  for (let i = 0; i < 12; i++) {
    now = i * 8.3333;
    steady.frame(0);
    steady.finish();
  }
  const steadyReport = steady.report();
  assert.strictEqual(steadyReport.frameDrops.over2xMedian, 0, 'a steady run must not report drops');
  assert.strictEqual(steadyReport.frameDrops.worstMs < 9, true, 'a steady 120 Hz run stays under 9 ms');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

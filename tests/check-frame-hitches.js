// Frame hitches that no app profiler can see.
//
// Three sources were found in round 7 by auditing the things that run *outside*
// draw(): the browser's own compositing of the page over the canvas, dat.gui's
// per-frame listen loop, and the bolt artwork upload, which the worker delivers as
// its own task between two animation frames. None of the three ever showed up in the
// CPU sections of a weatherPerformanceReport(), which is exactly why they survived
// five rounds of profiling.
//
// 1. Compositor. `backdrop-filter` on anything over the WebGL canvas means the blur
//    behind that element is re-sampled from a canvas that changes every frame, and
//    `box-shadow` / `text-shadow` / `background-position` animations are paint
//    properties, so animating them on always-visible chrome repaints that chrome on
//    every animation frame for as long as the page is open. All of it belongs to the
//    compositor, not to script, so it lands in the gap between frames.
// 2. dat.gui. listen() puts a controller in a list that dat.gui's own rAF loop walks
//    once per frame, writing input.value (and slider fill styles) unconditionally -
//    37 controllers here. installDatGuiListenMemo wraps updateDisplay with a value
//    memo so the DOM is only touched when a value actually changed.
// 3. Bolt artwork. A 5-12.5 MB RG8 tile plus its mip chain used to go up in one
//    texImage2D, from the worker's message task. It now goes up 256 KB at a time,
//    one band per rendered frame, and the tile only counts as ready at the end.
//
// Usage: node tests/check-frame-hitches.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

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

// CSS with comments removed, so prose about backdrop-filter is not a declaration.
const css = html.replace(/\/\*[\s\S]*?\*\//g, '');

/* --------------------------------------------------------- 1. the compositor */

check('nothing over the live canvas samples a blurred backdrop', () => {
  assert(!/backdrop-filter\s*:/.test(css),
    'a backdrop-filter is back in index.html; every frame the canvas changes it must be re-blurred');
});

check('the body backdrop drift stops when the canvas is shown', () => {
  assert(/body\.simulation-started\s*\{[^}]*animation\s*:\s*none/.test(css),
    'the full-viewport background animation must stop once the simulation starts');
  assert(/document\.body\.classList\.add\('simulation-started'\)/.test(app),
    'app.js must add the simulation-started class, or the rule never applies');
});

check('no paint-only property is animated on always-visible chrome', () => {
  // box-shadow, text-shadow and background-position cannot be composited: animating
  // them repaints on every frame. Only the loading strip may do it.
  const animatedBlocks = [...css.matchAll(/([^{}]+)\{([^{}]*animation\s*:[^{};]+)\}/g)];
  const offenders = [];
  for (const [, selector, body] of animatedBlocks) {
    if (/animation\s*:\s*none/.test(body))
      continue;
    const sel = selector.trim().replace(/\s+/g, ' ');
    if (/loadingScreen/.test(sel))
      continue; // the loader is a different phase, and it is removed before play
    offenders.push(sel);
  }
  assert.deepStrictEqual(offenders, [],
    'these selectors still animate, and the only allowed one is the loading screen');
});

check('the canvas itself is not filtered, faded or blended', () => {
  const canvasRule = /#mainCanvas\s*\{([^}]*)\}/.exec(css);
  assert(canvasRule, '#mainCanvas rule missing');
  const body = canvasRule[1];
  assert(!/filter\s*:/.test(body), 'a filter on the canvas forces a per-frame filter pass');
  assert(!/mix-blend-mode\s*:/.test(body), 'blend modes make the canvas compositing cost per-frame');
  assert(!/opacity\s*:/.test(body), 'a faded canvas is composited every frame');
});

check('the HUD and loader have no neon rainbow glow', () => {
  assert(!/rainbowHudGlow|rainbowTextGlow|loadingRainbow/.test(css),
    'rainbow neon keyframes must stay removed');
  assert(!/\.main-nav, \.simulation-clock, \.diagnostic-legend\s*\{\s*box-shadow/.test(css),
    'the HUD must not receive a rainbow box-shadow override');
  assert(!/#loadingScreen > div:first-child\s*\{[^}]*linear-gradient/.test(css),
    'the loading progress must use its neutral inline green/black colors');
});

/* ------------------------------------------------------------ 2. dat.gui loop */

const memoSource = sliceBlock(app, 'function installDatGuiListenMemo(library)');

function makeFakeDatGui(values) {
  // Minimal stand-in for dat.gui: a GUI whose prototype.listen registers the
  // controller (so the patch must forward the call) and a controller that counts
  // how often its DOM-writing updateDisplay actually runs.
  function GUI() {}
  GUI.prototype.listen = function (controller) {
    if (!this.listening)
      this.listening = [];
    this.listening.push(controller);
    return controller;
  };
  const controller = {
    writes: 0,
    value: values[0],
    getValue() { return this.value; },
    updateDisplay() { this.writes++; }
  };
  return { library: { GUI }, gui: new GUI(), controller };
}

check('installDatGuiListenMemo patches listen once and forwards the registration', () => {
  const { library, gui, controller } = makeFakeDatGui([1]);
  const sandbox = { result: null };
  vm.createContext(sandbox);
  vm.runInContext(memoSource + '\nthis.install = installDatGuiListenMemo;', sandbox);
  sandbox.install(library);
  gui.listen(controller);
  assert.strictEqual(gui.listening.length, 1, 'listen() must still register the controller');
  assert.strictEqual(library.GUI.prototype.__listenMemoInstalled, true);
  const patched = library.GUI.prototype.listen;
  sandbox.install(library); // second call is a no-op, not a double wrap
  assert.strictEqual(library.GUI.prototype.listen, patched, 'install must be idempotent');
});

check('an unchanged value writes nothing; a changed value writes once', () => {
  const { library, gui, controller } = makeFakeDatGui([7]);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(memoSource + '\nthis.install = installDatGuiListenMemo;', sandbox);
  sandbox.install(library);
  gui.listen(controller);
  // dat.gui's rAF loop, 60 frames of an idle status string
  for (let i = 0; i < 60; i++)
    controller.updateDisplay();
  assert.strictEqual(controller.writes, 1, 'the first frame draws, the next 59 must not');
  controller.value = 8;
  controller.updateDisplay();
  assert.strictEqual(controller.writes, 2, 'a real change must paint on that frame');
  controller.updateDisplay();
  assert.strictEqual(controller.writes, 2, 'and then go quiet again');
});

check('the memo is installed before the GUI is built', () => {
  const setup = app.indexOf('function setupDatGui(strGuiControls)');
  const install = app.indexOf('installDatGuiListenMemo(dat);', setup);
  const construct = app.indexOf('new dat.GUI()', setup);
  assert(install > setup && construct > install,
    'installDatGuiListenMemo(dat) must run before any controller can call listen()');
});

/* ------------------------------------------------------- 3. bolt artwork upload */

check('the artwork level is allocated without a single byte of data', () => {
  assert(/gl\.texImage2D\(gl\.TEXTURE_2D, 0, gl\.RG8, artwork\.width, artwork\.height, 0, gl\.RG, gl\.UNSIGNED_BYTE, null\)/.test(app),
    'the tile must be allocated with null data and filled by bands');
  assert(!/gl\.texImage2D\(gl\.TEXTURE_2D, 0, gl\.RG8, artwork\.width, artwork\.height, 0, gl\.RG, gl\.UNSIGNED_BYTE, artwork\.data\)/.test(app),
    'the one-shot 12 MB upload is back');
});

check('each band uploads exactly its rows from the same buffer', () => {
  const pump = sliceBlock(app, 'function pumpLightningTextureUpload()');
  assert(/artwork\.data\.subarray\(job\.nextRow \* rowBytes, \(job\.nextRow \+ rows\) \* rowBytes\)/.test(pump),
    'bands must be views on the worker buffer, not copies');
  assert(/job\.nextRow \+= rows;/.test(pump));
  assert(/if \(job\.nextRow < artwork\.height\)\s*\n\s*return true;/.test(pump),
    'the upload must stop after one band and resume next frame');
  assert(/const LIGHTNING_UPLOAD_BAND_BYTES = 262144;/.test(app),
    'band size must stay small enough to be invisible');
});

check('a tile only counts as ready once the last band and the mips are done', () => {
  const pump = sliceBlock(app, 'function pumpLightningTextureUpload()');
  const readyAt = pump.indexOf('lightningTexturesReady = job.index + 1;');
  const mipAt = pump.indexOf('gl.generateMipmap(gl.TEXTURE_2D);');
  assert(readyAt > mipAt && mipAt > 0, 'ready must be set after the mip chain');
  assert(!/lightningTexturesReady = job\.index \+ 1;/.test(app.slice(0, app.indexOf('function generateLightningTexture('))),
    'nothing else may mark a tile ready');
  const workerHandler = sliceBlock(app, 'lightningGeneratorWorker.onmessage = event => {');
  assert(!/lightningTexturesReady\s*=/.test(workerHandler),
    'the worker handler must not mark the tile ready any more');
});

check('the pump runs once per frame before the display samples the tile', () => {
  const drawStart = app.indexOf('function draw(frameTimestamp)');
  const pumpAt = app.indexOf('pumpLightningTextureUpload();', drawStart);
  const bindAt = app.indexOf('lightningTextures[lightningTexNum]', drawStart);
  assert(pumpAt > drawStart && bindAt > pumpAt,
    'the band must be uploaded before the display pass reads the texture');
});

check('only one tile is in flight at a time, and a lost context drops it', () => {
  const starter = sliceBlock(app, 'function startLightningTextureWorker()');
  assert(/if \(pendingLightningUpload\)\s*\n\s*return;/.test(starter),
    'a second tile must not start while the first is still banding');
  assert(/pendingLightningUpload = null; \/\/ a banded artwork upload cannot continue into a dead context/.test(app),
    'context loss must drop the in-flight artwork');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

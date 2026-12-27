'use strict';

// Contract tests for the bundled bolt artwork and the opt-in fixed schedule.
// These intentionally use no browser or network so they also cover offline starts.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {installOffscreenCanvas} = require('./ic-canvas-stub');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources/lightning/artwork.json'), 'utf8'));

assert.strictEqual(manifest.version, 1);
assert.strictEqual(manifest.tiles.length, 2, 'two fixed artwork tiles are required');
const hashes = new Set();
for (const [index, tile] of manifest.tiles.entries()) {
  assert.strictEqual(tile.index, index);
  assert.strictEqual(tile.width, 2500);
  assert.strictEqual(tile.height, 5000);
  assert.strictEqual(tile.path.length, 512);
  assert(tile.bottomU >= 0.05 && tile.bottomU <= 0.95);
  const file = path.join(ROOT, tile.image);
  const png = fs.readFileSync(file);
  assert.strictEqual(png.readUInt32BE(16), tile.width, tile.image + ' width');
  assert.strictEqual(png.readUInt32BE(20), tile.height, tile.image + ' height');
  const hash = crypto.createHash('sha256').update(png).digest('hex');
  assert.strictEqual(hash, tile.sha256, tile.image + ' hash');
  hashes.add(hash);
}
assert.strictEqual(hashes.size, 2, 'the two artwork tiles must be distinct');

const buildVersion = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8')
  .match(/const VERSION = '([^']+)'/)[1];
assert(app.includes(`fetch('resources/lightning/artwork.json?v=${buildVersion}')`));
assert(app.includes('loadPreGeneratedLightningArtwork(job.index)'));
assert(app.includes('generateLightningTexture(job.index, artwork)'));
assert(app.includes('startLegacyLightningTextureWorker(job, finish)'),
  'the legacy generator is only a fallback');
assert(app.includes('new Float32Array(entry.path)'));

// Execute the real schedule functions with a small deterministic harness.
const scheduleDeclaration = app.slice(app.indexOf('const FIXED_LIGHTNING_SCHEDULE'),
  app.indexOf('var horizontalDisplayMult'));
const scheduleFunctions = app.slice(app.indexOf('  function startFixedLightningSchedule()'),
  app.indexOf('  function queueArtificialLightningAtClientPoint'));
const context = {
  iterNum : 100,
  pendingArtificialLightning : [],
  fixedLightningDemo : {enabled : false, status : 'Off'}
};
vm.createContext(context);
vm.runInContext(scheduleDeclaration + '\n' + scheduleFunctions + `
  let fixedScheduleStartIteration = -1;
  let fixedScheduleNextEvent = 0;
  let fixedScheduleHoldUntil = -1;
  let fixedScheduleRun = 0;
`, context);
context.startFixedLightningSchedule();
assert.strictEqual(context.fixedLightningDemo.enabled, true);
context.iterNum = 114; // start is 115; no event is due yet
context.updateFixedLightningSchedule();
assert.strictEqual(context.pendingArtificialLightning.length, 0);
context.iterNum = 145; // first event is at offset 30
context.updateFixedLightningSchedule();
assert.strictEqual(context.pendingArtificialLightning.length, 1);
assert.strictEqual(context.pendingArtificialLightning[0].variant, 'ordinary_cg');
assert.strictEqual(context.pendingArtificialLightning[0].fixedSchedule, true);
context.updateFixedLightningSchedule(); // the same iteration must not duplicate it
assert.strictEqual(context.pendingArtificialLightning.length, 1);
context.iterNum = 295; // second event is at offset 180
context.updateFixedLightningSchedule();
assert.strictEqual(context.pendingArtificialLightning.length, 2);
assert.strictEqual(context.pendingArtificialLightning[1].variant, 'intra_cloud');
// Stopping removes scheduled work but never removes a manual/natural queue item.
context.pendingArtificialLightning.push({variant : 'manual'});
context.stopFixedLightningSchedule();
assert.strictEqual(context.fixedLightningDemo.enabled, false);
assert.deepStrictEqual(context.pendingArtificialLightning.map(strike => strike.variant), ['manual']);

const locationShader = fs.readFileSync(path.join(ROOT, 'shaders/fragment/lightningLocationShader.frag'), 'utf8');
// The schedule is additive: natural storm initiation and generator scans remain
// active while it runs, and stop/start does not suppress either source.
assert(!locationShader.includes('fixedLightningScheduleActive'));
assert(!app.includes("getUniformLoc(lightningLocationProgram, 'fixedLightningScheduleActive')"));
assert(app.includes('if (iterNum > lastLightningGeneratorScanIteration + 2 && iterNum % 15 === 0)'));
assert(!app.includes('!fixedLightningDemo.enabled && iterNum > lastLightningGeneratorScanIteration'));
assert(app.includes('fixedLightningDemo.enabled || iterNum <= manualLightningActiveUntil'),
  'scheduled ground strikes must retain boundary effects with precipitation off');

// A natural strike can share an iteration with a scheduled one. Exercise the
// real acknowledgement function with the slot's metadata row populated.
const acknowledgeSource = app.slice(app.indexOf('  function acknowledgeManualLightning('),
  app.indexOf('\n  function hashShakeStep', app.indexOf('  function acknowledgeManualLightning(')));
assert(acknowledgeSource.includes('artificialSlot'), 'schedule readback must check artificial metadata');
const ackStrike = {variant : 'ordinary_cg', fixedSchedule : true, scheduleRun : 7};
const ackSamples = new Float32Array(48);
const ackShakes = [];
const ackContext = {
  manualLightningReadbackPending : true,
  lightningReadbackGeneration : 1,
  fixedScheduleRun : 7,
  fixedScheduleHoldUntil : -1,
  numLightningSlots : 6,
  manualSlotReadback : ackSamples,
  pendingArtificialLightning : [ackStrike],
  artificialLightningStatus : {},
  manualLightningActiveUntil : -1,
  countedSlotStartIter : new Float64Array(6),
  lightningRods : [],
  lightningRodCaptures : 0,
  updateLightningRodStatus : () => {},
  guiControls : {sound : false},
  soundSystem : null,
  lastLightningSoundIteration : 0,
  lastPlayedLightningSoundIteration : -1,
  triggerOrdinaryLightningCameraShake : () => ackShakes.push('ordinary'),
  triggerSuperboltCameraShake : () => ackShakes.push('superbolt'),
  triggerHyperboltCameraShake : () => ackShakes.push('hyperbolt')
};
vm.createContext(ackContext);
vm.runInContext(acknowledgeSource, ackContext);
const ackSample = {strike : ackStrike, iteration : 100, generation : 1};
ackSamples.set([0.2, 0.8, 100, 2], 0); // natural slot; metadata z remains zero
ackContext.acknowledgeManualLightning(ackSample);
assert.strictEqual(ackContext.pendingArtificialLightning.length, 1,
  'a natural slot must not consume the scheduled event');
assert.strictEqual(ackContext.manualLightningActiveUntil, -1);
assert.strictEqual(ackShakes.length, 0);
ackSamples[26] = -1; // artificial metadata row for slot 0
ackContext.acknowledgeManualLightning(ackSample);
assert.strictEqual(ackContext.pendingArtificialLightning.length, 0);
assert.strictEqual(ackContext.manualLightningActiveUntil, 604);
assert.strictEqual(ackContext.fixedScheduleHoldUntil, 1300);
assert.deepStrictEqual(ackShakes, ['ordinary']);

// The optional random source is real generator input, not just a seeded metadata field.
const restoreCanvas = installOffscreenCanvas();
try {
  const generator = require(path.join(ROOT, 'lightningGenerator.js'));
  const upstream = fs.readFileSync(path.join(ROOT, 'upstreamLightningGenerator.js'), 'utf8');
  function render(seed) {
    const sandbox = {OffscreenCanvas : global.OffscreenCanvas, random : generator.makeRng(seed)};
    vm.createContext(sandbox);
    vm.runInContext(upstream, sandbox);
    const artwork = vm.runInContext('generateUpstreamLightningBolt(120, 240, 1, 1, random)', sandbox).data;
    generator.addCloseUpDetail(artwork, 120, 240, 1, sandbox.random);
    return artwork;
  }
  const first = render(12345);
  const repeated = render(12345);
  const different = render(54321);
  assert.deepStrictEqual(first, repeated, 'same seed must reproduce identical pixels');
  assert.notDeepStrictEqual(first, different, 'different seeds must produce different bolts');
  assert(first.some(value => value !== 0), 'seeded bolt must contain artwork');
} finally {
  restoreCanvas();
}

console.log('Pre-generated artwork, deterministic seeds, and fixed schedule checks passed');

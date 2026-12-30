'use strict';
// Startup precompiles the fresh-scene strike family only. Rare combinations
// are requested lazily and keep drawing a layout-safe fallback while linking.
const assert = require('assert'), fs = require('fs'), vm = require('vm');

const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('function realisticBandDefs(f)');
assert(start >= 0, 'realisticBandDefs is defined');
const end = app.indexOf('\n}\n', start) + 3;
const vmDefs = vm.runInNewContext(app.slice(start, end) + '\nrealisticBandDefs;', {});
const defs = flags => [...vmDefs(flags)];

const idleKey = defs({
  singleMrt: true, lightning: false, rods: false, cursor: false, power: false,
  canSplit: true, disableAboveSky: true
});
assert.deepStrictEqual(idleKey, [
  'SINGLE_MRT_DISPLAY', 'DISABLE_LIGHTNING_DISPLAY', 'DISABLE_RODS_DISPLAY', 'DISABLE_CURSOR_DISPLAY',
  'DISABLE_POWER_LINES_DISPLAY', 'DISABLE_SUBSURFACE_DISPLAY', 'DISABLE_ABOVE_SKY_DISPLAY'
], 'idle key');

const freshSceneStrikeKey = defs({
  singleMrt: false, lightning: true, colorCache: true, rods: false, cursor: false, power: false,
  canSplit: true, disableAboveSky: false
});
assert.deepStrictEqual(freshSceneStrikeKey, [
  'LIGHTNING_COLOR_CACHE', 'DISABLE_RODS_DISPLAY', 'DISABLE_CURSOR_DISPLAY', 'DISABLE_POWER_LINES_DISPLAY', 'DISABLE_SUBSURFACE_DISPLAY'
], 'fresh-scene strike key');
assert(!defs({
  singleMrt: false, lightning: true, colorCache: false, rods: false, cursor: false, power: false,
  canSplit: true, disableAboveSky: false
}).includes('LIGHTNING_COLOR_CACHE'), 'incomplete state must retain the compatibility variant');

// The startup family includes both strike states across the key dimensions,
// but no eager 16-mask matrix of rod/power combinations.
const queueStart = app.indexOf('for (const lightning of [false, true])');
const queueEnd = app.indexOf('// Do not eagerly compile the full 48-key matrix', queueStart);
assert(queueStart >= 0 && queueEnd > queueStart, 'fresh-scene variants are queued before optional variants are deferred');
const startupQueue = app.slice(queueStart, queueEnd);
assert.match(startupQueue, /queueRealisticBuild\(realisticBandDefs\(\{/);
assert.match(startupQueue, /rods : false, cursor, power : false, canSplit, disableAboveSky/);
assert.match(startupQueue, /for \(const lightning of \[false, true\]\)/);
assert.match(startupQueue, /for \(const cursor of \[false, true\]\)/);
assert.doesNotMatch(app, /for \(let mask = 0; mask < 16; mask\+\+\)/,
  'the unused 48-key feature matrix must not lengthen every simulation load');
assert.match(app, /getRealisticDisplayVariant\(bandDefs, false\) \|\| realisticFallbackProgram\(bandDefs\)/,
  'unbuilt optional keys must draw with a linked fallback');
assert.match(app, /if \(STRUCTURAL_REALISTIC_DEFS\.some\(x => d\.includes\(x\) !== defs\.includes\(x\)\)\)/,
  'fallbacks must preserve attachment layout');
assert.match(app, /const bandDefs = realisticBandDefs\(\{/,
  'the render path must use the shared key builder');

console.log('Fresh-scene strike variants are ready at load; optional display combinations use structural fallbacks.');

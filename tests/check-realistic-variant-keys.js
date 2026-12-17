'use strict';
// The realistic-display precompile and the per-frame render path must build the
// same #define keys. Both call realisticBandDefs() in app.js; this check evaluates
// that function as shipped and pins the keys a strike and an idle frame request.
const assert = require('assert'), fs = require('fs'), vm = require('vm');

const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('function realisticBandDefs(f)');
assert(start >= 0, 'realisticBandDefs is defined');
const end = app.indexOf('\n}\n', start) + 3;
const vmDefs = vm.runInNewContext(app.slice(start, end) + '\nrealisticBandDefs;', {});
// Arrays from the vm realm fail deepStrictEqual on prototype, so copy them into this realm.
const defs = (flags) => [...vmDefs(flags)];

const idleKey = defs({
  singleMrt: true, lightning: false, rods: false, cursor: false, power: false, vectors: false,
  canSplit: true, disableAboveSky: true, urban: false, runway: false
});
assert.deepStrictEqual(idleKey, [
  'SINGLE_MRT_DISPLAY', 'DISABLE_LIGHTNING_DISPLAY', 'DISABLE_RODS_DISPLAY', 'DISABLE_CURSOR_DISPLAY',
  'DISABLE_POWER_LINES_DISPLAY', 'DISABLE_VECTORS_DISPLAY', 'DISABLE_SUBSURFACE_DISPLAY',
  'DISABLE_ABOVE_SKY_DISPLAY', 'DISABLE_URBAN_INDUS_DISPLAY', 'DISABLE_RUNWAY_DISPLAY'
], 'idle frame key');

// A strike with rods and power lines, cursor off: no SINGLE_MRT, lightning and rods live.
const strikeKey = defs({
  singleMrt: false, lightning: true, rods: true, cursor: false, power: true, vectors: false,
  canSplit: true, disableAboveSky: false, urban: false, runway: false
});
assert.deepStrictEqual(strikeKey, [
  'DISABLE_CURSOR_DISPLAY', 'DISABLE_VECTORS_DISPLAY', 'DISABLE_SUBSURFACE_DISPLAY',
  'DISABLE_URBAN_INDUS_DISPLAY', 'DISABLE_RUNWAY_DISPLAY'
], 'strike key');

// Built walls and a visible vector field are live, so their flags drop out of the key.
const wallsKey = defs({
  singleMrt: false, lightning: true, rods: false, cursor: false, power: false, vectors: true,
  canSplit: true, disableAboveSky: true, urban: true, runway: true
});
assert(!wallsKey.includes('DISABLE_URBAN_INDUS_DISPLAY') && !wallsKey.includes('DISABLE_RUNWAY_DISPLAY'));
assert(!wallsKey.includes('DISABLE_VECTORS_DISPLAY'));

// Precompile covers the same 16 strike states the runtime can reach, with distinct keys.
const loopStart = app.indexOf('  for (let mask = 0; mask < 16; mask++) {');
const precompile = app.slice(loopStart, app.indexOf('\n  }\n', loopStart) + 4);
assert.match(precompile, /realisticBandDefs\(\{/, 'precompile uses the shared builder');
assert.match(precompile, /singleMrt: !lightning/, 'precompile keys match the idle SINGLE_MRT state');
const keys = new Set();
for (let mask = 0; mask < 16; mask++) {
  const lightning = (mask & 1) !== 0, rods = (mask & 2) !== 0, cursor = (mask & 4) !== 0, power = (mask & 8) !== 0;
  keys.add(defs({
    singleMrt: !lightning, lightning, rods, cursor, power, vectors: false,
    canSplit: !cursor, disableAboveSky: !rods && !power && !cursor, urban: false, runway: false
  }).join('|'));
}
assert.strictEqual(keys.size, 16, 'sixteen distinct precompiled keys');
assert(keys.has(idleKey.join('|')), 'the idle key is precompiled');
assert(keys.has(strikeKey.join('|')), 'the strike key is precompiled');

// The per-frame path builds its key through the same builder.
assert.match(app, /const bandDefs = realisticBandDefs\(\{/, 'frame uses the shared builder');
assert.match(app, /singleMrt: singleMrtNow, lightning: lightningStateNeeded, rods: rodsActiveNow,/);

console.log('Realistic-display variant keys match between precompile and frame, including the idle SINGLE_MRT key.');

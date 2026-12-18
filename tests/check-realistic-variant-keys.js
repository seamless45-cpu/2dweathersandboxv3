'use strict';
// The realistic-display precompile and the per-frame render path must build the
// same #define keys. Both call realisticBandDefs() in app.js; this check evaluates
// that function as shipped and pins the keys a strike and an idle frame request.
// Vector field, built walls and runways are not keys (their code is guarded by wall
// types or by uniforms that are zero when off), so every map shares one program per key.
const assert = require('assert'), fs = require('fs'), vm = require('vm');

const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('function realisticBandDefs(f)');
assert(start >= 0, 'realisticBandDefs is defined');
const end = app.indexOf('\n}\n', start) + 3;
const vmDefs = vm.runInNewContext(app.slice(start, end) + '\nrealisticBandDefs;', {});
const defs = (flags) => [...vmDefs(flags)];

const idleKey = defs({
  singleMrt: true, lightning: false, rods: false, cursor: false, power: false,
  canSplit: true, disableAboveSky: true
});
assert.deepStrictEqual(idleKey, [
  'SINGLE_MRT_DISPLAY', 'DISABLE_LIGHTNING_DISPLAY', 'DISABLE_RODS_DISPLAY', 'DISABLE_CURSOR_DISPLAY',
  'DISABLE_POWER_LINES_DISPLAY', 'DISABLE_SUBSURFACE_DISPLAY', 'DISABLE_ABOVE_SKY_DISPLAY'
], 'idle frame key');

const strikeKey = defs({
  singleMrt: false, lightning: true, rods: true, cursor: false, power: true,
  canSplit: true, disableAboveSky: false
});
assert.deepStrictEqual(strikeKey, ['DISABLE_CURSOR_DISPLAY', 'DISABLE_SUBSURFACE_DISPLAY'], 'strike key');

// No key carries the removed flags.
for (const k of [idleKey, strikeKey])
  assert(!k.some(d => /VECTORS|URBAN|RUNWAY/.test(d)), 'no urban, runway or vector key');

// Precompile enumerates every key the frame can request from the masks, with distinct keys.
const loopStart = app.indexOf('  for (let mask = 0; mask < 16; mask++) {');
const precompile = app.slice(loopStart, app.indexOf('\n  }\n', loopStart) + 4);
assert.match(precompile, /realisticBandDefs\(\{/, 'precompile uses the shared builder');
assert.match(precompile, /singleMrt: !lightning/, 'precompile keys match the idle SINGLE_MRT state');
assert.match(precompile, /for \(const canSplit of \(cursor \? \[false\] : \[true, false\]\)\)/, 'precompile covers both canSplit values');
assert.match(precompile, /for \(const disableAboveSky of \[true, false\]\)/, 'precompile covers both disableAboveSky values');
const keys = new Set();
for (let mask = 0; mask < 16; mask++) {
  const lightning = (mask & 1) !== 0, rods = (mask & 2) !== 0, cursor = (mask & 4) !== 0, power = (mask & 8) !== 0;
  for (const canSplit of (cursor ? [false] : [true, false]))
    for (const disableAboveSky of [true, false])
      keys.add(defs({ singleMrt: !lightning, lightning, rods, cursor, power, canSplit, disableAboveSky }).join('|'));
}
assert.strictEqual(keys.size, 48, 'forty-eight distinct precompiled keys');
assert(keys.has(idleKey.join('|')), 'the idle key is precompiled');
assert(keys.has(strikeKey.join('|')), 'the strike key is precompiled');

// The per-frame path builds its key through the same builder.
assert.match(app, /const bandDefs = realisticBandDefs\(\{/, 'frame uses the shared builder');
assert.match(app, /singleMrt: singleMrtNow, lightning: lightningStateNeeded, rods: rodsActiveNow,/);

console.log('Realistic-display variant keys match between precompile and frame, including the idle SINGLE_MRT key.');

'use strict';
// The active gate already examines six tiny state texels once per frame. Publish
// the last live slot alongside its boolean, so the full-screen shader doesn't
// repeat six state fetches per pixel when only the first slot is active.
const assert = require('assert'), fs = require('fs');
const gate = fs.readFileSync('shaders/fragment/lightningActiveShader.frag', 'utf8');
const scene = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const app = fs.readFileSync('app.js', 'utf8');

assert(/float activeSlotLimit = 0\.0;/.test(gate));
assert(/if \(slotActive > 0\.5\)\s*\n\s*activeSlotLimit = float\(slot \+ 1\);/.test(gate),
  'the published bound must include every active slot, including holes');
assert(/activeOutput = vec4\(anyActive, activeSlotLimit \/ 255\.0, 0\.0, 1\.0\);/.test(gate),
  "the RGBA8 gate's green byte must hold the exclusive slot bound");
assert.equal((scene.match(/slot < lightningStrikeSlotLimit/g) || []).length, 2,
  'both the main channel and rod-lighting slot scans must honor the bound');
assert.equal((scene.match(/lightningStrikeSlotLimit = int\(round\(lightningGateState\.g \* 255\.0\)\);/g) || []).length, 2,
  'both scene branches must decode the same RGBA8 bound');
assert(/new Uint8Array\(\[255, 6, 0, 255\]\)/.test(app),
  'before the first gate draw, initialize to the safe six-slot bound');

function bound(activeSlots) {
  return activeSlots.length ? Math.max(...activeSlots) + 1 : 0;
}
for (const activeSlots of [[], [0], [1], [0, 2], [1, 4], [5]]) {
  const limit = bound(activeSlots);
  const scanned = Array.from({length: limit}, (_, slot) => slot);
  assert(activeSlots.every(slot => scanned.includes(slot)),
    `slot bound ${limit} must not omit live slots ${activeSlots}`);
  assert(limit <= 6, 'the bound must stay inside the fixed slot array');
}
assert.equal(bound([0]), 1, 'the usual single first-slot strike scans one slot rather than six');
assert.equal(bound([0, 2]), 3, 'holes remain safe while slots above the hole are preserved');
assert.equal(bound([5]), 6, 'a live final slot must retain the full scan');
console.log('Lightning full-screen slot loops stop at the highest live slot without dropping any strike.');

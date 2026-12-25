'use strict';
// The worker's close-up detail pass on Niels747's artwork: angular per-row jitter and dim spurs
// that leave the ends and the width alone, and the slits branches cut across the trunk filled.
const assert = require('assert');
const fs = require('fs');
const {addCloseUpDetail, makeRng} = require('../lightningGenerator');

// A straight 9 px trunk (red and green) down an empty tile.
const width = 256, height = 1024, left = 124;
const straight = new Uint8Array(width * height * 2);
for (let y = 0; y < height; y++)
  for (let x = left; x < left + 9; x++)
    straight.fill(255, (y * width + x) * 2, (y * width + x) * 2 + 2);

const data = straight.slice();
addCloseUpDetail(data, width, height, 1, makeRng(624));
const shifts = [];
let spurPixels = 0;
for (let y = 0; y < height; y++) {
  const trunk = [];
  for (let x = 0; x < width; x++) {
    const red = data[(y * width + x) * 2], green = data[(y * width + x) * 2 + 1];
    assert(green >= red, 'green holds the forks and the trunk');
    if (red)
      trunk.push(x);
    else if (green && Math.abs(x - left - 4) > 20)
      spurPixels++;
  }
  // Moved, not thinned, widened or torn.
  assert.strictEqual(trunk.length, 9, `row ${y}`);
  assert.strictEqual(trunk[8] - trunk[0], 8, `row ${y}`);
  if (y > 0)
    assert(Math.abs(trunk[0] - left - shifts[y - 1]) <= 4, `the channel breaks at row ${y}`);
  shifts.push(trunk[0] - left);
}
assert.strictEqual(shifts[0], 0, 'the strike starts where it did');
assert(shifts.slice(-40).every(s => s === 0), 'and meets the ground where it did');
const middle = shifts.slice(80, -120);
const rms = Math.sqrt(middle.reduce((sum, s) => sum + s * s, 0) / middle.length);
assert(rms > 2.5 && Math.max(...shifts.map(Math.abs)) <= 12, `jitter ${rms}`);
assert(spurPixels > 200, `spurs ${spurPixels}`);

// Niels747 paints each branch over the trunk, which leaves thin slits across the channel.
const slit = straight.slice();
for (let y = 500; y < 502; y++) {
  for (let x = left - 8; x < left + 17; x++) {
    slit[(y * width + x) * 2] = 0;
    slit[(y * width + x) * 2 + 1] = 120;
  }
}
addCloseUpDetail(slit, width, height, 1, () => 0.5); // 0.5 is zero jitter
for (let y = 500; y < 502; y++) {
  for (let x = left - 8; x < left + 17; x++) {
    const inside = x >= left && x < left + 9;
    assert.strictEqual(slit[(y * width + x) * 2], inside ? 255 : 0, `slit ${x},${y}`);
    assert.strictEqual(slit[(y * width + x) * 2 + 1], inside ? 255 : 120, `fork ${x},${y}`);
  }
}

// The worker runs it when asked, and the app asks for every tile size.
const worker = fs.readFileSync('lightningGenerator.js', 'utf8');
assert.match(worker, /if \(msg\.detail\)\s*addCloseUpDetail\(packed, width, height, msg\.logicalScale \|\| 1, random\);/);
const posts = fs.readFileSync('app.js', 'utf8').match(/lightningGeneratorWorker\.postMessage\(\{width : .*\}\);/g);
assert.strictEqual(posts.filter(p => p.includes('detail : true')).length, 3, posts.join('\n'));
console.log('Close-up lightning detail: jitter, spurs and slit fill keep the channel whole');

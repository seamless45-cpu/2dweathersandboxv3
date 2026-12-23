'use strict';
// Each lightning variant keeps its own share of the bolt tile's kinking, by type and polarity.
// The worker sends the trunk's smoothed path and its kinks off it; the display either slides the
// artwork's rows part of the way to that path, or draws the path as a stroke. The channel must
// survive both.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const {trunkPath, makeRng} = require('../lightningGenerator');

// A 9 px trunk: one broad bend with angular kinks on it.
const width = 512, height = 2048;
const random = makeRng(2912);
const knots = Array.from({length : height / 32 + 2}, () => random() * 2 - 1);
const noise = y => {
  const i = Math.floor(y / 32);
  return knots[i] + (knots[i + 1] - knots[i]) * (y / 32 - i);
};
const bend = y => width / 2 + 60 * Math.sin(Math.PI * y / (height - 1));
const centres = Array.from({length : height}, (_, y) => Math.round(bend(y) + 12 * noise(y)));
const tile = centreAt => {
  const data = new Uint8Array(width * height * 2);
  centreAt.forEach((c, y) => data.fill(255, (y * width + c - 4) * 2, (y * width + c + 5) * 2));
  return data;
};

const path = trunkPath(tile(centres), width, height);
assert.strictEqual(path.length, 512, '256 pairs of smoothed path and kink');
const smoothAt = i => path[2 * i], kinkAt = i => path[2 * i + 1];
assert.strictEqual(kinkAt(0), 0, 'the strike starts where it did');
assert.strictEqual(kinkAt(255), 0, 'and ends where it did');
assert(Math.abs(smoothAt(0) * width - (centres[0] + 0.5)) < 0.01);
assert(Math.abs(smoothAt(255) * width - (centres[height - 1] + 0.5)) < 0.01);

// Where adaptedUpstreamArtwork puts the channel for a variant keeping `keep` of the kinking.
const sample = (at, y) => {
  const x = y / (height - 1) * 255, i = Math.min(Math.floor(x), 254);
  return (at(i) + (at(i + 1) - at(i)) * (x - i)) * width;
};
const slid = keep => centres.map((c, y) => c + 0.5 - (1 - keep) * sample(kinkAt, y)); // artwork rows
const drawn = keep => centres.map((_, y) => sample(smoothAt, y) + keep * sample(kinkAt, y)); // stroke
const roughness = line => Math.sqrt(line.reduce((sum, c, y) => sum + (c - bend(y)) ** 2, 0) / height);
const full = slid(1);
assert(full.every((c, y) => c === centres[y] + 0.5), 'a full share draws the tile as it is');
const lines = [slid(0.85), slid(0.75), drawn(0.6), drawn(0.45), drawn(0.35), drawn(0.15)];
lines.reduce((rougher, line) => {
  assert(roughness(line) < rougher, `${roughness(line)} is not smoother than ${rougher}`);
  line.forEach((c, y) => assert(y === 0 || Math.abs(c - line[y - 1]) < 5, `the channel breaks at row ${y}`));
  return roughness(line);
}, roughness(full));
assert(roughness(drawn(0.15)) < 0.5 * roughness(full), 'positive channels run visibly smoother');

// A trunk without kinks has none.
const straight = trunkPath(tile(centres.map((_, y) => 200 + Math.round(y / 40))), width, height);
assert(straight.every((v, k) => k % 2 === 0 || Math.abs(v) * width < 0.6));

// The real worker posts them with the artwork.
const {installOffscreenCanvas} = require('./ic-canvas-stub');
installOffscreenCanvas();
let posted;
const context = {OffscreenCanvas : global.OffscreenCanvas, postMessage : message => posted = message};
vm.createContext(context);
for (const file of ['upstreamLightningGenerator.js', 'lightningGenerator.js'])
  vm.runInContext(fs.readFileSync(file, 'utf8'), context);
context.onmessage({data : {width : 256, height : 512, logicalScale : 0.1, detail : true}});
assert.strictEqual(posted.path.length, 512);
assert(posted.path.every((v, k) => k % 2 === 0 ? v > 0 && v < 1 : Math.abs(v) < 0.25));
assert(posted.path.some((v, k) => k % 2 === 1 && v !== 0));

// Each variant's share: negative leaders stay kinked, positive ones run smoother.
const shader = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const expression = shader.match(/\n    channelJaggedness = ([\s\S]*?);\n/)[1];
const flags = ['isExternalPositive', 'isHyperbolt', 'isSuperbolt', 'isGeneratorStrike', 'isCloudToCloud',
               'isPositiveCC', 'isPositiveIC', 'isFlash'];
const evaluate = new Function(...flags, `return ${expression};`);
const share = (...set) => evaluate(...flags.map(flag => set.includes(flag)));
const negativeCG = share(), negativeCC = share('isCloudToCloud'), negativeIC = share('isFlash');
const positiveIC = share('isFlash', 'isPositiveIC');
const positiveCC = share('isCloudToCloud', 'isPositiveCC');
const positiveCG = share('isExternalPositive');
const superbolt = share('isExternalPositive', 'isSuperbolt');
const hyperbolt = share('isExternalPositive', 'isSuperbolt', 'isHyperbolt');
assert.strictEqual(negativeCG, 1, 'ordinary negative CG is the tile itself');
assert(negativeCG > negativeCC && negativeCC > negativeIC);
assert(negativeIC > positiveIC && negativeCC > positiveCC && negativeCG > positiveCG);
assert(positiveIC > positiveCC && positiveCC > positiveCG);
assert(positiveCG > superbolt && superbolt > hyperbolt && hyperbolt > 0);

// Ordinary CG samples its artwork directly and is left alone; every other variant goes through
// the adapted sampler, which the app feeds the path of the bound tile. The artwork is slid only
// for the negative cloud discharges; positive variants and the generator draw the path.
const functionBody = name => shader.slice(shader.indexOf(name), shader.indexOf('\n}', shader.indexOf(name)));
assert(!/lightningPath|channelJaggedness/.test(functionBody('vec3 displayLightning(')));
const sampler = functionBody('float adaptedUpstreamArtwork(');
const cut = Number(sampler.match(/if \(channelJaggedness >= ([\d.]+)\)/)[1]);
assert(negativeCC >= cut && negativeIC >= cut);
assert(positiveIC < cut && positiveCC < cut && positiveCG < cut && share('isGeneratorStrike') < cut);
const app = fs.readFileSync('app.js', 'utf8');
assert.match(app, /lightningPaths\[i\]\.set\(artwork\.path\);/);
assert.strictEqual(app.match(/'lightningPath'\), lightningPaths\[lightningTexNum\]\);/g).length, 2);
console.log('Lightning variant jaggedness: by type and polarity, ends fixed, channel whole');

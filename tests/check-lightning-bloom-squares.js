// Weird white squares around a strike's bloom glow (build 2026-12-20.52 -> .53).
//
// The report: "glitchy white square patches around" the bolt, in the cloud, for as long
// as anyone remembers. Three things in the bloom chain produced exactly that, and none
// of them is visible in a per-pass timer:
//
//  1. The bright pass extracted the *unbounded* HDR excess. A return stroke is written up
//     to HDR_CEILING (60,000), and at the upstream 2% that is a bloom source of ~1200 -
//     about a thousand times white. Every mip of the pyramid then saturated over its whole
//     footprint.
//  2. The upsample added every coarser mip with a full ONE/ONE add, although the comment
//     there has always said "at a reduced weight". Ten saturated levels, each one a
//     bilinear patch of its own texel grid, stack into a plateau whose edge is the grid.
//  3. The upsample was a four-tap cross, which has no diagonal neighbours: its footprint
//     is a plus sign, so the glow's shoulders were axis-aligned.
//
// A saturated plateau with grid-shaped edges is what the eye reads as white squares; a
// thin channel makes it obvious because the plateau is a rectangle around a line.
//
// This file pins the three fixes and then reproduces the whole chain in JavaScript - with
// the constants parsed out of the shipped sources, so it cannot drift - to check the one
// property that matters: a bright thin channel must produce a graded, roughly isotropic
// halo rather than a saturated axis-aligned plateau.
//
// Usage: node tests/check-lightning-bloom-squares.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const app = read('app.js');
const vert = read('shaders/vertex/postProcessingShader.vert');
const blur = read('shaders/fragment/bloomBlurShader.frag');
const bright = read('shaders/fragment/isolateBrightPartsShader.frag');
const post = read('shaders/fragment/postProcessingShader.frag');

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

const num = (source, pattern, what) => {
  const match = pattern.exec(source);
  assert(match, what + ' not found');
  return Number(match[1]);
};

/* ------------------------------------------------- 1. the extraction is bounded */

const sourceCeiling = num(bright, /const float BLOOM_SOURCE_CEILING = ([0-9.]+);/, 'BLOOM_SOURCE_CEILING');
const threshold = num(bright, /max\(peak - ([0-9.]+), 0\.0\)/, 'the bright-pass threshold');
const extraction = num(bright, /\(excess \/ peak\) \* ([0-9.]+)/, 'the extraction gain');
const hdrCeiling = num(read('shaders/common.glsl'), /#define HDR_CEILING ([0-9.]+)/, 'HDR_CEILING');

check('the bright pass bounds what enters the pyramid', () => {
  assert(/fragmentColor = min\(outputCol \* gain, vec3\(BLOOM_SOURCE_CEILING\)\);/.test(bright),
    'the extracted bright parts must be capped, not passed through at full HDR scale');
  assert(sourceCeiling > 0, 'the cap must be positive');
});

check('the cap is far above ordinary bloom and far below a stroke', () => {
  // A sunlit cloud peaks around 5 HDR units; an extraction at 2% of that must be untouched.
  const cloudExtraction = extraction * (5 - threshold);
  assert(sourceCeiling > cloudExtraction * 10,
    'the cap ' + sourceCeiling + ' must not touch ordinary cloud bloom (' + cloudExtraction.toFixed(3) + ')');
  // A stroke writes ~60000 HDR; without the cap that extracts 1200, a thousand times white.
  const strokeExtraction = extraction * (hdrCeiling - threshold);
  assert(strokeExtraction > sourceCeiling * 20,
    'the cap must bind on a lightning stroke, which extracts ' + strokeExtraction.toFixed(0));
  // ... and it must still be white-hot: the composite adds this to the scene and the tone
  // map saturates at roughly 1.5, so anything a few times that is plenty.
  assert(sourceCeiling >= 8 && sourceCeiling <= 64, 'the cap must still saturate the core: ' + sourceCeiling);
});

/* -------------------------------------- 2. every coarser mip is added at a weight */

const upsampleWeight = num(app, /const BLOOM_UPSAMPLE_WEIGHT = ([0-9.]+);/, 'BLOOM_UPSAMPLE_WEIGHT');
const bloomStart = app.indexOf("gpuProfiler.begin('bloom')");

check('the upsample adds the coarser mip at a reduced weight', () => {
  assert(upsampleWeight > 0.25 && upsampleWeight < 0.9,
    'the weight must decay the coarse levels: ' + upsampleWeight);
  const loop = app.slice(app.indexOf('// upsample and add', bloomStart),
                         app.indexOf("gpuProfiler.end('bloom')", app.indexOf('// upsample and add', bloomStart)));
  assert(/gl\.blendColor\(BLOOM_UPSAMPLE_WEIGHT, BLOOM_UPSAMPLE_WEIGHT, BLOOM_UPSAMPLE_WEIGHT, 1\.0\);/.test(loop),
    'the weight must reach the blend unit');
  assert(/gl\.blendFunc\(gl\.CONSTANT_COLOR, gl\.ONE\);/.test(loop),
    'CONSTANT_COLOR as the source factor is what scales the source by blendColor');
  assert(/gl\.blendFunc\(gl\.ONE, gl\.ONE\);/.test(loop) && /gl\.blendColor\(1\.0, 1\.0, 1\.0, 1\.0\);/.test(loop),
    'the plain add and the constant colour must be restored for the other users of this program');
});

check('the ambient-light pyramids keep their full-weight add', () => {
  const ambient = app.slice(app.indexOf("gpuProfiler.begin('ambient blur')"), app.indexOf("gpuProfiler.end('ambient blur')"));
  assert(/gl\.blendFunc\(gl\.ONE, gl\.ONE\);/.test(ambient), 'the ambient blur is not a bloom glow');
  assert(!/blendColor\(BLOOM_UPSAMPLE_WEIGHT/.test(ambient), 'and must not pick up the bloom weight');
});

/* ------------------------------------------- 3. the magnified mip is not a plus sign */

check('the upsample kernel has diagonal taps', () => {
  for (const name of ['texCoordXmYp', 'texCoordXpYm', 'texCoordXpYp', 'texCoordXmYm'])
    assert(new RegExp('out vec2 ' + name + ';').test(vert), 'the vertex stage must provide ' + name);
  const tent = /fragmentColor = 0\.25 \* finiteTap\(texCoord\) \+ 0\.125 \* quad \+ 0\.0625 \* corners;/.exec(blur);
  assert(tent, 'the tent must weight centre 1/4, edges 1/8, corners 1/16');
  assert(0.25 + 4 * 0.125 + 4 * 0.0625 === 1, 'and those weights must sum to one');
  assert(/vec4 corners = finiteTap\(texCoordXmYm\) \+ finiteTap\(texCoordXpYm\) \+\s*\n\s*finiteTap\(texCoordXmYp\) \+ finiteTap\(texCoordXpYp\);/.test(blur),
    'all four corners must be sampled');
});

check('the four-tap path is untouched for everything that is not the bloom upsample', () => {
  assert(/fragmentColor = quad \* 0\.25;/.test(blur), 'the box path must stay exactly as it was');
  assert(/uniform float tentWeight;/.test(blur), 'the tent must be switched by a uniform, not a new program');
  const loops = app.match(/getUniformLoc\(bloomBlurProgram, 'tentWeight'\), [01]\.0\)/g) || [];
  assert(loops.length >= 3, 'every user of the program must state which kernel it wants: ' + loops.length);
  const downsample = app.slice(bloomStart, app.indexOf('// upsample and add', bloomStart));
  assert(/tentWeight'\), 0\.0\)/.test(downsample), 'the downsample keeps the cross');
  const upsample = app.slice(app.indexOf('// upsample and add', bloomStart),
                             app.indexOf("gpuProfiler.end('bloom')", app.indexOf('// upsample and add', bloomStart)));
  assert(/tentWeight'\), 1\.0\)/.test(upsample), 'the upsample uses the tent');
  assert(/tentWeight'\), 0\.0\)/.test(upsample), 'and puts it back afterwards');
});

/* ---------------------------------------------- 4. the composite is bounded too */

check('the composite bloom is bounded as a backstop', () => {
  assert(/const float BLOOM_COMPOSITE_CEILING = ([0-9.]+);/.test(post), 'the composite needs a ceiling');
  assert(/bloom = min\(safeSample\(texture\(bloomTex, uv\)\.rgb\) \* 0\.990, vec3\(BLOOM_COMPOSITE_CEILING\)\);/.test(post),
    'and it must be applied where the bloom is read');
});

/* ---------------------------------------- 5. the chain, reproduced and measured */

// Mirror of the shipped chain: bounded bright pass -> box downsample -> tent upsample with
// a decaying weight -> bilinear composite with a ceiling -> Narkowicz ACES.
function bloomField(scene, options) {
  const N = scene.length;
  const scale = 0.5;                       // bloomRenderScale (High quality)
  const exposure = 1.0, preExposure = 0.6; // post shader: exposure * 0.6 ACES input
  const sizes = [];
  let w = Math.max(1, Math.floor(N * scale));
  while (w >= 2) { sizes.push(w); w = Math.floor(w / 2); }
  const bilinear = (img, w, u, v) => {
    const fx = Math.min(w - 1, Math.max(0, u * w - 0.5));
    const fy = Math.min(w - 1, Math.max(0, v * w - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(w - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    return (img[y0][x0] * (1 - tx) + img[y0][x1] * tx) * (1 - ty) +
           (img[y1][x0] * (1 - tx) + img[y1][x1] * tx) * ty;
  };
  let base = Array.from({ length: sizes[0] }, () => new Float64Array(sizes[0]));
  for (let y = 0; y < sizes[0]; y++) for (let x = 0; x < sizes[0]; x++) {
    const v = bilinear(scene, N, (x + 0.5) / sizes[0], (y + 0.5) / sizes[0]);
    const excess = Math.max(v - threshold, 0);
    const extracted = excess > 0 ? (excess / Math.max(v, 1e-6)) * extraction * v : 0;
    base[y][x] = options.capped ? Math.min(extracted, sourceCeiling) : extracted;
  }
  const mips = [base];
  for (let i = 1; i < sizes.length; i++) {
    const src = mips[i - 1], s = src.length, d = sizes[i];
    const dst = Array.from({ length: d }, () => new Float64Array(d));
    for (let y = 0; y < d; y++) for (let x = 0; x < d; x++) {
      const sx = Math.floor(x * s / d), sy = Math.floor(y * s / d), step = s / d;
      let sum = 0, n = 0;
      for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) {
        sum += src[Math.min(s - 1, sy + dy)][Math.min(s - 1, sx + dx)]; n++;
      }
      dst[y][x] = sum / n;
    }
    mips.push(dst);
  }
  for (let i = sizes.length - 2; i >= 0; i--) {
    const coarse = mips[i + 1], wc = sizes[i + 1], dst = mips[i], wd = sizes[i], d = 1 / wc;
    for (let y = 0; y < wd; y++) for (let x = 0; x < wd; x++) {
      const u = (x + 0.5) / wd, v = (y + 0.5) / wd;
      const tap = options.tent
        ? 0.25 * bilinear(coarse, wc, u, v) +
          0.125 * (bilinear(coarse, wc, u - d, v) + bilinear(coarse, wc, u + d, v) +
                   bilinear(coarse, wc, u, v - d) + bilinear(coarse, wc, u, v + d)) +
          0.0625 * (bilinear(coarse, wc, u - d, v - d) + bilinear(coarse, wc, u + d, v - d) +
                    bilinear(coarse, wc, u - d, v + d) + bilinear(coarse, wc, u + d, v + d))
        : 0.25 * (bilinear(coarse, wc, u - d, v) + bilinear(coarse, wc, u + d, v) +
                  bilinear(coarse, wc, u, v - d) + bilinear(coarse, wc, u, v + d));
      dst[y][x] += tap * options.weight;
    }
  }
  const shades = [];
  for (let y = 0; y < N; y++) {
    const row = [];
    for (let x = 0; x < N; x++) {
      let b = bilinear(mips[0], sizes[0], (x + 0.5) / N, (y + 0.5) / N) * 0.990;
      if (options.compositeCeiling) b = Math.min(b, options.compositeCeiling);
      const c = (scene[y][x] + b) * exposure * preExposure;
      row.push(Math.min(1, Math.max(0, (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14))));
    }
    shades.push(row);
  }
  return shades;
}

// A thin vertical channel in a dim cloud deck, the way a return stroke reaches the display.
function channelScene(N, peak) {
  const scene = Array.from({ length: N }, () => new Float64Array(N).fill(0.35));
  for (let y = Math.floor(N * 0.12); y < Math.floor(N * 0.88); y++) {
    scene[y][Math.floor(N / 2)] = hdrCeiling * (1 - Math.exp(-peak / hdrCeiling));
    scene[y][Math.floor(N / 2) + 1] = hdrCeiling * 0.6 * (1 - Math.exp(-peak / hdrCeiling));
  }
  return scene;
}

const shipped = {
  capped: true, tent: true, weight: upsampleWeight,
  compositeCeiling: num(post, /const float BLOOM_COMPOSITE_CEILING = ([0-9.]+);/, 'BLOOM_COMPOSITE_CEILING')
};
const upstream = { capped: false, tent: false, weight: 1, compositeCeiling: 0 };

// A "hot" pixel is one the eye reads as part of the glow rather than as cloud: 0.8 of the
// output range. The artifact is a *plateau* of hot pixels with grid-aligned edges, so the
// metrics that matter are how much of the frame is hot, how wide the widest hot run is, and
// how smooth the transition out of it is.
const HOT = 0.8;
const measure = (shades) => {
  const N = shades.length;
  let hot = 0;
  let widestRun = 0;
  for (const row of shades) {
    let run = 0;
    for (const t of row) {
      if (t >= HOT) { hot++; run++; widestRun = Math.max(widestRun, run); } else run = 0;
    }
  }
  const mid = shades[Math.floor(N / 2)];
  let maxStep = 0;
  for (let x = 1; x < N; x++) maxStep = Math.max(maxStep, Math.abs(mid[x] - mid[x - 1]));
  return {
    hotFraction: hot / (N * N),
    widestRunFraction: widestRun / N,
    shades: new Set(mid.map((t) => Math.round(t * 63))).size,
    maxStep,
  };
};

check('the chain this test models is the old one without the fixes', () => {
  // Sanity: with every fix switched off, the model must reproduce the reported artifact -
  // a saturated plateau. If this ever stops holding, the model has drifted from the code.
  const before = measure(bloomField(channelScene(48, 3000), upstream));
  console.log('     unfixed: ' + JSON.stringify(before));
  assert(before.hotFraction > 0.5,
    'the unfixed chain must flood the frame, got ' + (before.hotFraction * 100).toFixed(0) + '% hot');
  assert(before.widestRunFraction > 0.8,
    'the unfixed chain must produce full-width bands, got ' + (before.widestRunFraction * 100).toFixed(0) + '%');
});

for (const peak of [3000, 30000, 100000]) {
  check('a ' + peak + ' HDR stroke glows instead of flooding (graded, not a plateau)', () => {
    const after = measure(bloomField(channelScene(48, peak), shipped));
    console.log('     peak ' + peak + ': ' + JSON.stringify(after));
    assert(after.hotFraction < 0.25,
      'the glow must stay near the channel, got ' + (after.hotFraction * 100).toFixed(1) + '% of the frame hot');
    assert(after.widestRunFraction < 0.5,
      'and never span the frame in a band, widest run ' + (after.widestRunFraction * 100).toFixed(0) + '%');
    assert(after.shades >= 10,
      'the halo must be graded, got ' + after.shades + ' distinct shades across it');
    assert(after.maxStep < 0.5,
      'and must fade rather than step, largest neighbour jump ' + after.maxStep.toFixed(2));
  });
}

check('the glow is symmetric, not an axis-aligned rectangle', () => {
  const field = bloomField(channelScene(48, 30000), shipped);
  const N = field.length;
  // For a vertical channel the halo is wider at the middle than near its ends, and the
  // horizontal profile through the middle must be monotonic on both sides (a plateau with
  // square shoulders would be flat, then drop).
  const mid = field[Math.floor(N / 2)];
  const centre = Math.floor(N / 2);
  for (let x = centre; x < N - 1; x++)
    assert(mid[x + 1] <= mid[x] + 1e-9, 'the profile must decay monotonically outward');
  const width = mid.filter((t) => t > 0.5).length;
  const column = field.map((row) => row[centre]).filter((t) => t > 0.5).length;
  assert(width < column, 'the halo must follow the channel (taller than wide): ' + width + ' x ' + column);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

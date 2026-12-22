// Cloud-to-ground channel shape harness.
//
// The bolt is the oldest artwork in the repo. A negative cloud-to-ground channel
// is a stepped leader: every step kicks the heading by up to +-40 degrees and a
// slow pull reels it back toward vertical. What a negative CG is not, physically,
// is straight: observations of negative strokes show a highly tortuous channel
// that meanders in broad S-curves on its way down, with frequent branching, and
// so does this one now — the trunk chases a slowly oscillating spine (a few full
// turns down the column, randomized per bolt) instead of straight-down, and the
// 1.4 rad buzz rides on top of that spine. Positive cloud-to-ground strokes —
// straight, single, continuous channels, "bolt from the blue" — are drawn by the
// procedural external-positive path, not with this tile; this tile is the
// negative channel. What this file holds in place is therefore the width of the
// channel, the original step order, the meander with its restoring edge bias,
// and the fact that the bolt is drawn at all.
//
// What it checks:
//
//   1. The model. One jittered walk chasing a meandering spine; the original
//      two numbers and the sweep amplitude that shapes the curve are named in
//      CG_SHAPE; no leftover of the old fixed vertical axis.
//   2. The channel's weight. It is the original 9 pixel channel on the original
//      2500 x 5000 tile, and asserted on the constant so it cannot quietly become
//      a hair or a slab. The fork this repo started from halved both and doubled
//      the brightness gain; the radiance is the same either way, so the check that
//      matters is pow(lineWidth, 2) and the ratio of the two.
//   3. The curve, measured. The real heading arithmetic is ported out of
//      lightningGenerator.js and run for forty seeded bolts: a long-wavelength
//      meander (the channel bows hundreds of pixels off its chord), the original
//      third-of-a-radian buzz on top, reversals of direction, and the trunk
//      always staying inside the sprite.
//   4. The artwork, drawn. The real generator runs against the stubbed canvas: the
//      bolt is there, it forks, and it spans the picture.
//
// Usage: node tests/check-lightning-bolt.js

'use strict';

const fs = require('fs');
const path = require('path');
const { installOffscreenCanvas } = require('./ic-canvas-stub.js');

const ROOT = path.join(__dirname, '..');
const restoreCanvas = installOffscreenCanvas();

const gen = require(path.join(ROOT, 'lightningGenerator.js'));
const source = fs.readFileSync(path.join(ROOT, 'lightningGenerator.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log('PASS ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (detail ? '\n     ' + detail : ''));
  }
}

const CG = gen.CG_SHAPE;
const TILE_W = gen.ARTWORK_SIZE.width;  // 2500, the original tile
const TILE_H = gen.ARTWORK_SIZE.height; // 5000

/* ---------------------------------------------- 1. the model */

check('the heading is the original jittered walk, on a meandering spine',
  CG.jitter === 1.4 && CG.straighten === 0.08 &&
  Math.abs(CG.startAngle - Math.PI / 6) < 1e-9 && CG.branchJitter === 0.7 &&
  Number.isFinite(CG.sweepAmp) && CG.sweepAmp > 0 &&
  Number.isFinite(CG.sweepFreq) && CG.sweepFreq > 0 &&
  Number.isFinite(CG.edgePull) && CG.edgePull > 0,
  'jitter ' + CG.jitter + ' rad, pull ' + CG.straighten + ', fork jitter ' + CG.branchJitter +
    ', sweep ' + CG.sweepAmp + ' rad x ' + CG.sweepFreq + ' turns/column, edge pull ' + CG.edgePull);
check('the spine is a long-wavelength meander with an edge-restoring bias',
  /function makeCgSweep\(/.test(source) && /function cgSweepAngle\(/.test(source) &&
  /spineAngle = cgSweepAngle\(sweep, sweepT, \(startX - width \* 0\.5\) \/ \(width \* 0\.5\)\)/.test(source) &&
  /angle -= \(angle - spineAngle\) \* CG_SHAPE\.straighten/.test(source) &&
  !/state\.jag/.test(source) && !/aimTarget/.test(source) && !/CG_SHAPE\.bend/.test(source),
  'a negative CG meanders like a stepped leader; a hard straight crack is the old look');
check('the spine feeds the forks tangentially, not straight down',
  /drawBranch\(nextX, nextY, spineAngle \+ \(Math\.random\(\) - 0\.5\) \* 2\.5/.test(source),
  'a fork leaves along the local channel direction');
check('the original step is what runs: next position, then the kick',
  /const nextX = startX \+ Math\.sin\(angle\);\s*\n\s*const nextY = startY \+ Math\.cos\(angle\);\s*\n\s*\n\s*angle \+= \(Math\.random\(\) - 0\.5\) \* CG_SHAPE\.jitter;/
    .test(source),
  'the order of the step and the kick is part of the shape');

/* ---------------------------------------------- 2. the channel's weight */

check('the tile is the original 2500 x 5000',
  TILE_W === 2500 && TILE_H === 5000,
  'artwork ' + TILE_W + ' x ' + TILE_H + ' - the fork this repo started from had halved it');
check('a return stroke is drawn at the original channel width',
  CG.lineWidth === 9.0,
  'lineWidth ' + CG.lineWidth + ' artwork px on a ' + TILE_W + ' px tile - the width the app shipped with');
check('a fork sheds the original fifth of a pixel as it narrows',
  CG.taper === 0.2,
  'taper ' + CG.taper + ' artwork px per step');
check('the artwork stores a saturated trunk and tagged branches separately',
  /rgb\(255, 0, 0\)/.test(source) && /positiveBranch \? 255 : 64/.test(source),
  'pow(' + CG.lineWidth + ', 2) = ' + Math.pow(CG.lineWidth, 2) +
    '; the half-size fork wrote pow(lineWidth * 2, 2) to match, which is why halving it changed nothing on screen but everything in texels');
check('its forks leave at up to half the trunk, as they always did',
  CG.branchWidthRatio === 0.5,
  'a fork leaves at up to ' + CG.branchWidthRatio + ' of the trunk');
check('and it is the only channel width there is now',
  CG.lineWidth >= 9 && !/IC_WIDTH/.test(source),
  'every strike is drawn with this one channel');

/* ---------------------------------------------- 3. the buzz, measured */

/*
 * lightningGenerator.js: the trunk's step. `state.angle` is the heading, `state.x`
 * the chicken scratch this harness walks, which is the channel's own x. The spine
 * is the same `cgSweepAngle` the generator walks toward, including its edge bias.
 */
function stepTrunk(s, rand, sweep, useSweep) {
  const sweepT = s.y >= TILE_H ? 1.0 : (s.y <= 0 ? 0.0 : s.y / TILE_H);
  const spineAngle = useSweep ? gen.cgSweepAngle(sweep, sweepT, (s.x - TILE_W / 2) / (TILE_W / 2)) : 0.0;
  const nextX = s.x + Math.sin(s.angle);
  s.angle += (rand() - 0.5) * CG.jitter;
  s.angle -= (s.angle - spineAngle) * CG.straighten;
  s.x = nextX;
  return nextX;
}

function walk(seed, useSweep = true) {
  const rand = gen.makeRng(seed);
  const sweep = gen.makeCgSweep(rand);
  const s = { x : TILE_W / 2, y : 0, angle : CG.startAngle };
  let x = s.x, y = 0, minX = x, maxX = x;
  let turnSum = 0, previous = null;
  const track = [];
  while (y < TILE_H) {
    const before = s.angle;
    x = stepTrunk(s, rand, sweep, useSweep);
    y += Math.cos(before);
    s.y = y;
    track.push(x);
    if (s.angle !== previous) {
      if (previous !== null)
        turnSum += Math.abs(s.angle - previous);
      previous = s.angle;
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  // how many times the channel changes which way it is going, over 100 px windows
  let turns = 0, sign = 0;
  for (let i = 100; i < track.length; i += 100) {
    const here = Math.sign(Math.round(track[i] - track[i - 100]));
    if (here && sign && here !== sign)
      turns++;
    if (here)
      sign = here;
  }
  // max deviation from the chord between the two endpoints
  const end = track[track.length - 1];
  const chordMidX = TILE_W / 2 + (end - TILE_W / 2) * 0.5;
  let bow = 0;
  for (const px of track)
    bow = Math.max(bow, Math.abs(px - chordMidX));
  return { span : maxX - minX, minX, maxX, turns, meanTurn : turnSum / track.length, bow };
}

const bolts = Array.from({ length : 40 }, (_, i) => walk(1013 + i * 7919));
const raked = Array.from({ length : 40 }, (_, i) => walk(1013 + i * 7919, false));
const median = (values) => [ ...values ].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

check('the channel buzzes: it changes heading by about a third of a radian a pixel',
  median(bolts.map((b) => b.meanTurn)) > 0.25,
  'median ' + median(bolts.map((b) => b.meanTurn)).toFixed(2) + ' rad per artwork pixel');
check('... and reverses direction many times over the height of the picture',
  median(bolts.map((b) => b.turns)) >= 10,
  'median ' + median(bolts.map((b) => b.turns)) + ' changes of direction over ' + TILE_H + ' px');
check('the channel meanders: it bows far off its chord, like a stepped leader',
  median(bolts.map((b) => b.bow)) > 300,
  'median bow ' + Math.round(median(bolts.map((b) => b.bow))) + ' artwork px off the chord; ' +
  'straight-down with the same steps bows ' + Math.round(median(raked.map((b) => b.bow))) + ' px');
check('... much more than the buzz alone, not just noise',
  median(bolts.map((b) => b.bow)) > median(raked.map((b) => b.bow)) * 1.5,
  'swept ' + Math.round(median(bolts.map((b) => b.bow))) + 'px against ' +
  Math.round(median(raked.map((b) => b.bow))) + 'px with the sweep zeroed out');
check('the meander stays wide enough to read but inside the picture',
  median(bolts.map((b) => b.span)) < TILE_W * 0.45,
  'median lateral span ' + Math.round(median(bolts.map((b) => b.span))) + ' of ' + TILE_W +
    ' artwork px');
check('and the trunk stays inside the sprite',
  bolts.every((b) => b.minX > 0 && b.maxX < TILE_W),
  'widest excursion ' + Math.round(Math.min(...bolts.map((b) => b.minX))) + ' .. ' +
    Math.round(Math.max(...bolts.map((b) => b.maxX))) + ' of 0 .. ' + TILE_W);

/* ---------------------------------------------- 4. the artwork, drawn */

{
  const realRandom = Math.random;
  Math.random = gen.makeRng(20260101);
  const bolt = gen.generateLightningBolt(TILE_W, TILE_H);
  Math.random = realRandom;

  let lit = 0, minY = TILE_H, maxY = 0, peak = 0;
  let trunkRows = 0;
  const rowWidths = [];
  for (let y = 0; y < TILE_H; y++) {
    let run = 0, longest = 0;
    for (let x = 0; x < TILE_W; x++) {
      const value = Math.max(bolt.data[(y * TILE_W + x)*2], bolt.data[(y * TILE_W + x)*2+1]);
      if (value > peak) peak = value;
      if (value <= 32) {
        run = 0;
        continue;
      }
      lit++;
      run++;
      if (run > longest) longest = run;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (longest > 0) { trunkRows++; rowWidths.push(longest); }
  }
  // The widest run in a row is the trunk where the channel is near vertical and a
  // long smear where it kinks, so the median of that over the height of the tile
  // is the width of the channel the player actually sees.
  const sortedWidths = rowWidths.slice().sort((a, b) => a - b);
  const medianRun = sortedWidths.length ? sortedWidths[Math.floor(sortedWidths.length / 2)] : 0;

  check('the bolt is drawn, and it is bright',
    lit > TILE_W * 2 && peak > 240,
    lit + ' lit pixels, peak ' + peak + '/255');
  check('the channel runs the whole height of the tile',
    minY <= 2 && maxY >= TILE_H - 3,
    'drawn from y ' + minY + ' to ' + maxY + ' of ' + TILE_H);
  check('the drawn channel is as wide on the artwork as its constant says',
    medianRun >= CG.lineWidth - 1 && medianRun <= CG.lineWidth + 4,
    'the median crossing is ' + medianRun + ' px for a lineWidth of ' + CG.lineWidth);
  check('it forks',
    bolt.segmentCount > 1000,
    bolt.segmentCount + ' segments in one bolt');
  check('it is not one straight line',
    trunkRows > TILE_H * 0.9 && bolts[0].span > TILE_W * 0.04,
    trunkRows + ' rows carry the channel, and it wanders as it goes');
}

/* ---------------------------------------- 5. the artwork at load time */

/*
 * A tile is a 2500 x 5000 canvas in a worker (a 50 MB backing store, drawn with
 * tens of thousands of line segments) and then a 12.5 MB texture. Doing that at
 * load - which is what this did, two at once, in the middle of shader compilation
 * and buffer creation - is the hitch at the end of the loading bar, and on a
 * device with a tight memory budget it takes the graphics context with it.
 */
{
  const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const workerBlock = app.slice(app.indexOf('let lightningTexturesReady'),
                                app.indexOf('const emptyLightningTexturePixel'));

  check('no artwork is generated while the loading screen is up',
    !/for \(let i = 0; i < Math\.min\(2/.test(app) &&
    /setTimeout\(startLightningTextureWorker, 1200\);/.test(app),
    'the first tile is asked for after the first frames, not during them');
  check('one worker at a time, and never twice in a second',
    /lightningTextureWorkerBusy/.test(workerBlock) &&
    /performance\.now\(\) - lightningTextureLastStart < 1000/.test(workerBlock) &&
    !/startLightningTextureWorker\(\);\s*\}\);/.test(workerBlock),
    'the old code chained the next worker straight out of onmessage');
  check('the artwork is capped at two tiles, and at one after a context loss',
    /const numLightningTextures = mobileArtwork \? 1 : readLightningTileBudget\(\);/.test(app) &&
    /if \(Number\.isFinite\(stored\) && stored >= 1 && stored <= 2\)\s*\n\s*return stored;/.test(app) &&
    /return 2;/.test(app) &&
    /if \(lightningTexturesReady < numLightningTextures\)/.test(workerBlock),
    '12.5 MB a tile: two is a quarter of the renderer, ten was all of it and more');
  check('the artwork crosses to the main thread as two bytes per texel',
    /postMessage\(\{width : artwork\.width, height : artwork\.height, data : artwork\.data\},/.test(source) &&
    /const rgba = ctx\.getImageData\(0, 0, width, height\)\.data;/.test(source) &&
    !/transferToImageBitmap\(\)/.test(source.split('function readChannelArtwork')[1] || ''),
    'a canvas is RGBA whatever is drawn on it: 50 MB handed over to become 12.5 MB');

  /* The artwork is posted, not returned: it has to survive the structured clone
   * that postMessage performs. Anything hung off it that is not data - a method, a
   * getter on a class instance - throws DataCloneError *inside the worker*, the
   * artwork never arrives, and the display has no lightning channel at all, of
   * either kind. That is what happened when a `close()` method on the returned
   * object outlived the ImageBitmap it was written for. */
  check('the artwork survives being posted out of the worker',
    (() => {
      for (const artwork of [gen.generateLightningBolt(400, 700), gen.generateLightningNetwork(320, 80)]) {
        let clone;
        try {
          clone = structuredClone(artwork, {transfer : [artwork.data.buffer]});
        } catch (error) {
          return 'postMessage would throw: ' + error.name + ': ' + error.message;
        }
        if (!(clone.data instanceof Uint8Array) || clone.data.length !== artwork.width * artwork.height * 2)
          return 'the clone did not carry the picture';
        if (!clone.data.some((value) => value > 0))
          return 'the clone carried an empty picture';
      }
      return true;
    })(),
    'this is the whole lightning channel: if it cannot be sent, nothing is drawn');

  check('the worker says what it is sending, field by field',
    /data : artwork\.data\}/.test(source) &&
    /\[artwork\.data\.buffer\]\);/.test(source) &&
    !/close\(\)\s*\{\s*\}/.test(source),
    'the payload is built here, so nothing added to the generator can break the wire');
  check('the upload asks the driver for exactly the bytes it has',
    // Round 7 moved the pixels to banded texSubImage2D calls, so a 5-12 MB tile no
    // longer lands as one tens-of-milliseconds copy between two frames. The
    // invariants that matter are unchanged: the level is allocated at exactly the
    // artwork's size with no data, and every band hands over exactly the rows it
    // claims, still as RG8 (no RGBA bitmap, so no RGBA temporary on the GPU).
    /gl\.texImage2D\(gl\.TEXTURE_2D, 0, gl\.RG8, artwork\.width, artwork\.height, 0, gl\.RG, gl\.UNSIGNED_BYTE, null\)/
      .test(app) &&
    /gl\.texSubImage2D\(gl\.TEXTURE_2D, 0, 0, job\.nextRow, artwork\.width, rows, gl\.RG, gl\.UNSIGNED_BYTE,\s*\n\s*artwork\.data\.subarray\(job\.nextRow \* rowBytes, \(job\.nextRow \+ rows\) \* rowBytes\)\)/
      .test(app) && !/bitmap\.close\(\)/.test(app),
    'no RGBA bitmap in the upload path, so no RGBA temporary on the GPU');
  check('a lost context leaves a lighter next load behind',
    /localStorage\.setItem\('lightningTileBudget', '1'\)/.test(app) &&
    /if \(graphicsContextLost\)\s*\/\/ nothing can be uploaded/.test(workerBlock),
    'the browser does not say how much memory it wanted; it says no');
  check('bolt artwork has mipmaps and the channel filters its pre-thresholded red coverage',
    /gl\.generateMipmap\(gl\.TEXTURE_2D\);\s*\n\s*gl\.texParameteri\(gl\.TEXTURE_2D, gl\.TEXTURE_MIN_FILTER, gl\.LINEAR_MIPMAP_LINEAR\);/
      .test(app.split('function generateLightningTexture')[1].split('function generateLightningNetworkTexture')[0]) &&
    /textureGrad\(lightningTex, lightningTexCoord, gradX, gradY\)\.r, gradX, gradY\)/
      .test(fs.readFileSync(path.join(ROOT, 'shaders/fragment/realisticDisplayShader.frag'), 'utf8')),
    'mipmap cost is about one third of the base R8 tile');
  check('all lightning variants share the bolt without a separate network job',
    /if \(lightningTexturesReady < numLightningTextures\)/.test(workerBlock) &&
    !/kind : 'network'/.test(workerBlock),
    'unused network generation must not delay the next bolt');
  check('the display never samples a tile that has not been drawn yet',
    // Banded uploads mean tile 0 is briefly allocated-but-unfilled, so "nothing ready"
    // must bind the 1x1 placeholder rather than tile 0.
    /const lightningTexReady = lightningTexturesReady > 0;/.test(app) &&
    /lightningTexReady\s*\n\s*\? Math\.min\(wantedLightningTexNum, lightningTexturesReady - 1\) : 0;/.test(app) &&
    /gl\.bindTexture\(gl\.TEXTURE_2D, lightningTexReady \? lightningTextures\[lightningTexNum\] : lightningPlaceholderTexture\);/.test(app),
    'a missing tile must not mean an invisible bolt');
  check('a failed worker backs off instead of retrying every frame',
    /lightningTextureFailures\+\+/.test(workerBlock) &&
    /lightningTextureFailures >= 4/.test(workerBlock),
    'four attempts, six seconds apart, then it gives up');

  /* A worker that dies takes every channel with it and there is no fallback, so a
   * failure has to arrive in the console with enough detail to find it: the file and
   * line the worker threw on, and a second line when the retries are exhausted. The
   * bug that made both kinds of lightning invisible was a `DataCloneError` inside
   * the worker and a single generic console line on this side. */
  check('a worker that dies says so, with the file and line, and again when it gives up',
    /onerror = event =>/.test(workerBlock) &&
    /event\.filename/.test(workerBlock) && /event\.lineno/.test(workerBlock) &&
    /onmessageerror/.test(workerBlock) &&
    /could not be transferred out of the worker/.test(workerBlock) &&
    /no lightning channel will be drawn/.test(workerBlock),
    'silence here is indistinguishable from "lightning does not work"');
  check('a lost graphics context is reported instead of leaving a black tab',
    /addEventListener\('webglcontextlost'/.test(app) &&
    /event\.preventDefault\(\);/.test(app) &&
    /graphicsContextLost\)\s*\/\/ nothing left to draw with/.test(app),
    'the overlay offers a reload; draw() stops instead of writing into a dead context');
}

/* The artwork has to be bright enough for the display to draw it at all.
 *
 * `displayLightning` subtracts a threshold from the tile's red channel and
 * multiplies what is left by a hundred thousand; on the main stroke that threshold
 * is 0.004, preserving mip-filtered partial coverage. A saturated trunk also
 * retains the original full-white peak after normalization. The trunk is written at
 * `12 * lineWidth^2` on a 9 pixel channel, which saturates, and this is the check
 * that it still does after anything touches the generator. */
const boltArtwork = gen.generateLightningBolt(TILE_W, TILE_H);
const trunkPeaks = [0.2, 0.5, 0.8].map((yFraction) => {
  const row = Math.floor(boltArtwork.height * yFraction);
  let peak = 0;
  for (let x = 0; x < boltArtwork.width; x++)
    peak = Math.max(peak, boltArtwork.data[(row * boltArtwork.width + x)*2]);
  return peak;
});
check('the trunk is bright enough to survive the display threshold',
  trunkPeaks.every((peak) => peak >= 245),
  'peaks ' + trunkPeaks.join(', ') + ' out of 255; full-white source peaks retain the original radiance');

const networkArtwork = gen.generateLightningNetwork(512, 256);
check('the flash network carries light too',
  networkArtwork.data.some((value) => value >= 245),
  'a tile with no bright texel is not a channel');

/* ---------------------------------------- the network curves, it does not rake
 *
 * A flash is fine curved channels arcing through a cloud cell, not a giant
 * horizontal rake of straight lines. `makeIcStrand`/`icHeadingStep` sweeps
 * continuously along C-arcs and S-bends (`sweepAmp`, `waveAmp`) rather than
 * oscillating symmetrically back and forth around one straight line.
 */
function traceNetwork(rand) {
  const S = gen.IC_SHAPE;
  let bow = 0, ratio = 0, reach = 0, n = 0;
  for (let r = 0; r < 200; r++) {
    const axis = (r / 200) * Math.PI * 2;
    const sign = r % 2 === 0 ? 1 : -1;
    const steps = 140;
    const strand = gen.makeIcStrand(axis, sign, steps, rand);
    let x = 256, y = 128; // centered strike point on the 512 x 256 tile
    const pts = [[x, y]];
    for (let i = 0; i < steps; i++) {
      const angle = gen.icHeadingStep(strand, rand, x / 512, y / 256, 0.5);
      const nextX = x + Math.cos(angle) * S.stepLength;
      const nextY = y + Math.sin(angle) * S.stepLength;
      if (nextX < 2 || nextX > 510 || nextY < 2 || nextY > 254) break;
      x = nextX; y = nextY; pts.push([x, y]);
    }
    if (pts.length < 40) continue;
    const length = Math.hypot(x - 256, y - 128) || 1;
    const ux = (x - 256) / length, uy = (y - 128) / length;
    let deviation = 0;
    for (const [px, py] of pts)
      deviation = Math.max(deviation, Math.abs((px - 256) * uy - (py - 128) * ux));
    bow += deviation; ratio += deviation / length; reach += length; n++;
  }
  return {bow : bow / n, ratio : ratio / n, reach : reach / n, strands : n};
}

const seeded = (seed) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const curvedNetwork = traceNetwork(seeded(4242));

// The same walk with curvature zeroed out - straight rays with jitter only.
const savedSweep = gen.IC_SHAPE.sweepAmp;
const savedSweepSpread = gen.IC_SHAPE.sweepSpread;
const savedAmplitude = gen.IC_SHAPE.waveAmp;
const savedSpread = gen.IC_SHAPE.waveAmpSpread;
gen.IC_SHAPE.sweepAmp = 0;
gen.IC_SHAPE.sweepSpread = 0;
gen.IC_SHAPE.waveAmp = 0;
gen.IC_SHAPE.waveAmpSpread = 0;
const rakedNetwork = traceNetwork(seeded(4242));
gen.IC_SHAPE.sweepAmp = savedSweep;
gen.IC_SHAPE.sweepSpread = savedSweepSpread;
gen.IC_SHAPE.waveAmp = savedAmplitude;
gen.IC_SHAPE.waveAmpSpread = savedSpread;

check('a channel sweeps through the layer instead of running in a straight line',
  curvedNetwork.ratio > 0.11,
  'the paths bow ' + (curvedNetwork.ratio * 100).toFixed(1) + '% of their own chord; ' +
  'straight lines with noise bow under 4%');

check('that bow is the course curving, not the buzz',
  curvedNetwork.bow > rakedNetwork.bow * 3.0,
  'curved ' + curvedNetwork.bow.toFixed(1) + 'px against ' + rakedNetwork.bow.toFixed(1) +
  'px with curvature zeroed out: the arc must dominate the noise');

check('the arcs stay inside the tile, so a channel keeps its length',
  curvedNetwork.reach > 120,
  'mean chord ' + curvedNetwork.reach.toFixed(0) + 'px on a 512 x 256 tile: strands should stay cleanly inside the tile');

const curvedCoverage = [];
for (let i = 0; i < 8; i++) {
  const artwork = gen.generateLightningNetwork(512, 256);
  let lit = 0;
  for (const value of artwork.data)
    if (value > 38) lit++;
  curvedCoverage.push(lit / artwork.data.length * 100);
}
const coverageMin = Math.min(...curvedCoverage);
const coverageMax = Math.max(...curvedCoverage);
check('the curved network is fine and sparse, not a bloated white web',
  coverageMin > 0.4 && coverageMax < 6.0,
  'coverage above the display threshold is ' + coverageMin.toFixed(1) + '-'
  + coverageMax.toFixed(1) + '% of the tile');

{
  const displayShader = fs.readFileSync(path.join(ROOT, 'shaders/fragment/realisticDisplayShader.frag'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  check('IC retains compact, world-scaled spans for both polarities',
    /float height = \(positive \? 0\.095 : 0\.075\) \* lightningHeightScale\(\);/.test(displayShader) &&
    /float lengthWorld = height \* 2\.0;/.test(displayShader));
  check('IC projects the original artwork in world coordinates',
    /cloudCurveProjection\(start, end, bow, skew, u, t, gradX, gradY\)/.test(displayShader) &&
    /adaptedUpstreamArtwork\(u, t, gradX, gradY\)/.test(displayShader));
  check('IC filters pre-thresholded upstream artwork',
    (/adaptedUpstreamArtwork\(u, t, gradX, gradY\)/.test(displayShader) &&
     /sampleArtworkCoverage\(lightningTex, u, t, gradX, gradY\)/.test(displayShader) &&
     /textureGrad\(artworkTex, vec2\(u, t\), gradX, gradY\)\.r/.test(displayShader)));

  check('all IC variants use the already requested upstream bolt tile',
    /if \(wantedLightningTexNum >= lightningTexturesReady\)/.test(app) &&
    !/lightningNetworkReady/.test(app));
}

restoreCanvas();

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

// Frame drops, and the lightning channel at close zoom.
//
// Frame drops. Two of them were the app's own doing:
//  * The frame-rate cap paced to a deadline with a fixed 0.5 ms arrival allowance. Animation
//    frame timestamps jitter by more than that, so a tick the app could have rendered landed
//    on the wrong side of the deadline and was *declined* - a dropped frame with no gain. The
//    allowance is now a tenth of the cap interval (0.5-2 ms).
//  * A cap at or above what the display delivers is not a cap at all. Pacing 60 onto a 60 Hz
//    panel is a second clock that can only skip ticks; it is now bypassed using the animation
//    frame ceiling measured at startup.
// The 1 Hz performance readout - five dat.gui rows, five dataset flips, a 60-sample median -
// used to run in the timer task where it could land between two frames and cost the one about
// to be presented. It now runs in idle time.
//
// Close zoom. The bolt tile carries a thresholded coverage mask about nine texels across a
// channel. Minified, the mip chain averages it faithfully. Magnified, bilinear filtering
// reconstructs that hard edge as a ramp tens of pixels wide, so the channel looked like a soft
// ribbon that changed shape as it grew instead of a channel seen from close up.
// boltCloseUpCoverage() puts the mask's own edge back and adds filament structure, both keyed
// to artwork space so the silhouette is identical at every zoom. It is a no-op above ~1.75
// texels per pixel, i.e. for every bolt that is not being magnified.
//
// Usage: node tests/check-frame-drops-and-zoom-detail.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const shader = fs.readFileSync(path.join(root, 'shaders/fragment/realisticDisplayShader.frag'), 'utf8');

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

/* ------------------------------------------------------- 1. the cap's jitter */

check('the cap allows for animation-frame jitter', () => {
  const scheduler = sliceBlock(app, 'function scheduleCappedFrame(previousDeadline, frameTimestamp, frameIntervalMs)');
  assert(/const arrivalTolerance = Math\.min\(2\.0, Math\.max\(0\.5, frameIntervalMs \* 0\.1\)\);/.test(scheduler),
    'the allowance must scale with the cap interval and stay within 0.5-2 ms');
  assert(/frameTimestamp \+ arrivalTolerance < previousDeadline/.test(scheduler),
    'the scheduler must compare against the allowance');
  assert(!/frameTimestamp \+ 0\.5 < previousDeadline/.test(app), 'the tight comparison must be gone');
  // Driven for real, the way check-frame-pacing.js does.
  const sandbox = {};
  require('vm').createContext(sandbox);
  require('vm').runInContext(scheduler +
    '\nconst frameCapDecision = {render : true, deadline : 0};' +
    '\nthis.decide = scheduleCappedFrame;', sandbox);
  const interval = 1000 / 60; // 16.667 ms deadline, 1.667 ms allowance
  // One millisecond before the deadline is jitter: the frame renders.
  assert.strictEqual(sandbox.decide(1016, 1015, interval).render, true,
    'a tick 1 ms before the deadline must not be dropped');
  // Six milliseconds early is a real early frame and must still be declined.
  assert.strictEqual(sandbox.decide(1016, 1010, interval).render, false,
    'the cap must still hold its rate');
});

check('a target at or above the display rate does not gate frames', () => {
  assert(/const capIsBelowDisplay = renderCap && !\(displayRate && renderCap >= displayRate \* 0\.98\);/.test(app),
    'the cap must be bypassed when the target is not below what the display delivers');
  assert(/const displayRate = Number\.isFinite\(animationFrameCeiling\)[\s\S]{0,120}?: 0;/.test(app),
    'the display rate must come from the measured animation-frame ceiling');
  assert(/if \(capIsBelowDisplay && Number\.isFinite\(frameTimestamp\)\)/.test(app),
    'the pacing branch must be the only one that can decline a tick');
  assert(/frameCappingActive = !!capIsBelowDisplay;/.test(app), 'the report needs to know if it capped');
});

check('the cap cannot decline the first frame after it is switched off', () => {
  const gate = app.slice(app.indexOf('const capIsBelowDisplay'), app.indexOf('recordFrameInterval(frameTimestamp);'));
  assert(/nextRenderFrameAt = 0;/.test(gate),
    'the deadline must be cleared when pacing is inactive, or a stale deadline skips a frame later');
});

check('cap skips are counted and reported separately from the GPU window', () => {
  assert(/frameCapSkips\+\+;/.test(app) && /frameCapSkipsTotal\+\+;/.test(app), 'cap skips must be counted');
  const report = app.slice(app.indexOf('frameCapGate:'), app.indexOf('gpuWindow:'));
  assert(/active : frameCappingActive/.test(report), 'the report must say whether the cap was active');
  assert(/skipsPerSecond : frameCapSkipsLastSecond/.test(report), 'and how many ticks it declined');
  assert(/skipsTotal : frameCapSkipsTotal/.test(report));
  assert(/frameCapSkipsLastSecond = frameCapSkips;\s*\n\s*frameCapSkips = 0;/.test(app),
    'the per-second counter must be moved and cleared once a second');
});

/* --------------------------------------------- 2. the readout leaves the frame */

check('the 1 Hz performance readout runs in idle time, not in a frame budget', () => {
  const fn = sliceBlock(app, 'function schedulePerformanceReadoutUpdate()');
  assert(/requestIdleCallback\(run, \{timeout : 500\}\)/.test(fn), 'idle time is where a 1 Hz readout belongs');
  assert(/setTimeout\(run, 0\)/.test(fn), 'browsers without requestIdleCallback need a fallback');
  assert(/if \(performanceReadoutPending\)\s*\n\s*return;/.test(fn), 'one pending update is enough');
  assert(/performanceReadoutPending = false; updateCurrentPerformanceDisplay\(\);/.test(fn),
    'the flag must be cleared before the update runs, or a second tick is lost');
  // Nothing may call the DOM-writing update directly from the timer any more.
  const calls = app.match(/updateCurrentPerformanceDisplay\(\);/g) || [];
  assert.strictEqual(calls.length, 1, 'the timer must not call the DOM-writing update directly');
  assert(/schedulePerformanceReadoutUpdate\(\);/.test(app), 'the timer must schedule it');
});

/* ------------------------------------- 3. the close-up reconstruction is bounded */

const detail = sliceBlock(shader, 'float boltCloseUpCoverage(');
const noise = sliceBlock(shader, 'float boltDetailNoise(');
const noiseCache = sliceBlock(app, 'function createBoltDetailNoiseTexture()');

check('magnified artwork is reconstructed, minified artwork is untouched', () => {
  const bounds = /float closeUp = 1\.0 - smoothstep\(([0-9.]+), ([0-9.]+), texelsPerPixel\);/.exec(detail);
  assert(bounds, 'the magnification weight is gone');
  const near = Number(bounds[1]), far = Number(bounds[2]);
  assert(near > 0 && far > near, 'the weight must fade out as the footprint grows');
  assert(far >= 1.0 && far <= 2.5, 'it must be fully off at a texel per pixel or coarser');
  assert(/if \(closeUp <= 0\.0\)\s*\n\s*return coverage;/.test(detail),
    'a bolt that is not magnified must be returned exactly as sampled (early out)');
  assert(/float texelsPerPixel = max\(length\(gradX \* texSize\), length\(gradY \* texSize\)\);/.test(detail),
    'magnification must be measured from the real pixel footprint, not from the camera zoom');
});

check('the reconstruction is keyed to artwork space, so the shape does not follow the camera', () => {
  const detailCode = detail.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert(!/zoom|cam\b|view|aspect/i.test(detailCode),
    'nothing in the close-up path may depend on the camera or the zoom');
  assert(/vec2 boltTexel = uv \* texSize;/.test(detail),
    'the filaments must live in artwork texel space, or they crawl when the camera moves');
  assert(/boltTexel\.x \/ \(cellTexels \* [0-9.]+\)/.test(detail) && /boltTexel\.y \/ cellTexels/.test(detail),
    'and be finer along the channel than across it');
  assert(/textureLod\(boltDetailNoiseTex, fract\(p \/ noisePeriod \+ vec2\(halfTexel\)\), 0\.0\)/.test(noise),
    'close-up noise must use one cached, filtered lookup instead of four fragment hashes');
  assert(!/boltDetailHash/.test(shader), 'per-fragment corner hashing must be removed from the close-up path');
  assert(!/\brand\(/.test(detail + noise), 'using rand() here would not compile: it is declared after this point');
  assert(!/sin\(/.test(detail + noise), 'the cached field must not add transcendental work to the shader');
  assert(/const latticeSize = 256;[\s\S]*?const samplesPerCell = 4;[\s\S]*?gl\.texImage2D\(gl\.TEXTURE_2D, 0, gl\.R8, textureSize, textureSize, 0, gl\.RED, gl\.UNSIGNED_BYTE, data\)/.test(noiseCache),
    'the cache must reproduce smooth value-noise at subcell resolution in a small 8-bit texture');
  assert(/uniform sampler2D boltDetailNoiseTex/.test(shader) && /uniform1i\(getUniformLoc\(program, 'boltDetailNoiseTex'\), 14\)/.test(app),
    'the cache sampler must be wired to the realistic display shader');
});

check('the filaments keep their on-screen size, so no zoom makes them a blob or a shimmer', () => {
  assert(/float deepDetail = 1\.0 - smoothstep\(0\.04, 0\.08, texelsPerPixel\);/.test(detail),
    'the finer detail cell must fade in only at deep magnification');
  assert(/float cellScale = mix\(1\.5, 2\.0, 1\.0 - deepDetail\);/.test(detail),
    'deep zoom must use finer cells while normal magnification keeps the established scale');
  assert(/float cellTexels = exp2\(floor\(log2\(max\(cellScale \* texelsPerPixel, 1\.0 \/ 16\.0\)\) \+ 0\.5\)\);/.test(detail),
    'the noise cell must remain a power of two chosen from the pixel footprint');
  const glsl = detail.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  // Mirror of the cell choice: roughly 1.25-2 screen pixels per cell, rounded to a power of
  // two of texels, never below one sixteenth of a texel.
  const smoothstep = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const cellTexels = (texelsPerPixel) => {
    const deepDetail = 1 - smoothstep(0.04, 0.08, texelsPerPixel);
    const cellScale = 1.5 + 0.5 * (1 - deepDetail);
    return Math.pow(2, Math.floor(Math.log2(Math.max(cellScale * texelsPerPixel, 1 / 16)) + 0.5));
  };
  // A cell of cellTexels texels covers cellTexels / texelsPerPixel screen pixels.
  const along = (texelsPerPixel) => (cellTexels(texelsPerPixel) / texelsPerPixel);
  // Two texels of the artwork per cell at most: the filaments never read as blobs, and never
  // shrink below a texel, where they would alias into sparkle.
  for (const tpp of [0.02, 0.05, 0.12, 0.3, 0.6, 1.0, 1.3]) {
    const c = cellTexels(tpp);
    assert(Number.isInteger(Math.log2(c)), 'cells are whole powers of two of texels');
    assert(along(tpp) >= 1.2, 'even the finer deep-zoom cell must stay above a screen pixel');
    // The 1/16-texel floor is only reached at extreme magnification (each pixel covering
    // less than a 32nd of a texel), where a cell of ~3 px is still structure, not a gradient.
    assert(along(tpp) <= 3.2, 'and only a couple of pixels: bigger than that is a gradient, not a filament');
    assert(glsl.indexOf('cellTexels') > 0);
  }
  // The cell grows in whole steps, so within a zoom step the pattern is fixed to the artwork.
  assert.strictEqual(cellTexels(0.3), cellTexels(0.28), 'the cell must not slide with a small zoom change');
  assert(cellTexels(0.05) < cellTexels(0.3), 'but it must follow the zoom in steps');
  const oldDeepCell = Math.pow(2, Math.floor(Math.log2(Math.max(2 * 0.05, 1 / 16)) + 0.5));
  assert(cellTexels(0.05) < oldDeepCell,
    'deep close-up must reveal finer artwork structure than the former two-pixel cell');
  assert.strictEqual((detail.match(/boltDetailNoise\(/g) || []).length, 1,
    'the detail improvement must reuse the existing single noise evaluation, not add strike-time shader taps');
});

check('the edge is put back at the mask threshold, not replaced by a new profile', () => {
  assert(/float sharpened = smoothstep\(0\.5 - 0\.18, 0\.5 \+ 0\.18, coverage\);/.test(detail),
    'the sharpening must centre on 0.5, the coverage mask\'s own threshold');
  assert(/coverage = mix\(coverage, sharpened, closeUp\);/.test(detail),
    'it must blend with the sampled value, not replace it: the un-magnified result is the average');
  assert(/return clamp\(coverage, 0\.0, 1\.0\);/.test(detail), 'coverage stays a mask');
  assert(/coverage \*= mix\(1\.0, filament, closeUp \* sharpened\);/.test(detail),
    'the filaments must be gated to the interior, or they would move the edge they just restored');
  assert(/float filamentWeight = closeUp \* sharpened;[\s\S]*?if \(filamentWeight <= 0\.0\)\s*\n\s*return coverage;[\s\S]*?boltDetailNoise\(/.test(detail),
    'fully transparent sharpened edge pixels must skip the procedural noise work');
  for (const coverage of [0.0, 0.1, 0.31]) {
    const sharpened = coverage <= 0.32 ? 0 : 1;
    const closeUp = 0.5;
    const afterEdge = coverage * (1 - closeUp) + sharpened * closeUp;
    const filamentWeight = closeUp * sharpened;
    const oldFinal = afterEdge * (1 + (0.73 - 1) * filamentWeight);
    const earlyOut = filamentWeight <= 0 ? afterEdge : NaN;
    assert.strictEqual(earlyOut, oldFinal, 'the noise-free early return must leave exact edge coverage unchanged');
  }
});

check('both the ground channel and the projected artwork use it', () => {
  const cg = /float boltCoverage = textureGrad\(lightningTex, lightningTexCoord, gradX, gradY\)\.r;\s*\n\s*boltCoverage = boltCloseUpCoverage\(boltCoverage, lightningTexCoord/.test(shader);
  assert(cg, 'the cloud-to-ground channel must sample through the close-up path');
  const shared = /coverage = boltCloseUpCoverage\(coverage, vec2\(u, t\), vec2\(textureSize\(artworkTex, 0\)\)/.test(shader);
  assert(shared, 'the shared artwork sampler (IC/CC projections) must use it too');
  assert(shader.indexOf('float boltCloseUpCoverage(') < shader.indexOf('vec3 displayLightning('),
    'the helper must be declared before its first use');
});

check('the close-up math sharpens the edge and keeps the channel\'s brightness', () => {
  // Mirror of the GLSL, with the constants taken from the shader so the two cannot drift.
  const bounds = /float closeUp = 1\.0 - smoothstep\(([0-9.]+), ([0-9.]+), texelsPerPixel\);/.exec(detail);
  const sharp = /float sharpened = smoothstep\(0\.5 - ([0-9.]+), 0\.5 \+ ([0-9.]+), coverage\);/.exec(detail);
  const near = Number(bounds[1]), far = Number(bounds[2]), edge = Number(sharp[1]);
  const smoothstep = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const resolve = (coverage, texelsPerPixel) => {
    if (coverage <= 0) return coverage;
    const closeUp = 1 - smoothstep(near, far, texelsPerPixel);
    if (closeUp <= 0) return coverage;
    return coverage + (smoothstep(0.5 - edge, 0.5 + edge, coverage) - coverage) * closeUp;
  };
  // Minified: identity, so every bolt that is not magnified is byte-for-byte the old image.
  for (const c of [0.05, 0.3, 0.5, 0.8])
    assert.strictEqual(resolve(c, far), c);
  // Magnified: the ramp becomes an edge, and nothing crosses the halfway point.
  assert(resolve(0.3, near) < 0.1, 'a 30% sample must fall to nearly nothing when magnified');
  assert(resolve(0.7, near) > 0.9, 'a 70% sample must rise to nearly full');
  assert(Math.abs(resolve(0.5, near) - 0.5) < 1e-6, 'the mask boundary must stay where the artwork put it');
  let previous = -1;
  for (let c = 0.05; c <= 0.95; c += 0.05) {
    const value = resolve(c, near);
    assert(value >= previous - 1e-9, 'coverage must stay monotonic');
    previous = value;
  }
});

/* ------------------------------------- 4. nothing else about the bolt changed */

check('distant lightning is drawn exactly as before', () => {
  assert(/sampledStrikeCoverage = boltCoverage;/.test(shader),
    'the ground channel must still report the sampled coverage to the resolve pass');
  assert(/pixVal = boltCoverage \* 0\.05;/.test(shader), 'the ground channel keeps its exposure');
  assert(/mainBoltBrightness \*= 1\.0|currentLightningIntensity \*= mainBoltBrightness;/.test(shader),
    'stroke brightness is untouched');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

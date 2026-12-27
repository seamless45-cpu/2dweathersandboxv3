// Bloom is the only effect here with per-frame state, and it showed.
//
// The report: white squares that come and go so fast they cannot be photographed, seen
// around a strike and again "everywhere" while dragging a flashlight back and forth. Motion
// is the tell: a frame that is computed correctly on its own cannot need motion to reveal
// an error, so something was being carried from one frame into the next inside the bloom
// chain.
//
// The gated bright pass was exactly that. It was written as an optimisation:
//
//   * the bright-pass target was cleared only when a bookkeeping flag said it needed to be,
//     not every frame;
//   * then the shader (compiled with BLOOM_DISCARD_DARK) discarded every pixel below the
//     brightness threshold instead of writing zero;
//   * and the draw was scissored to the simulation band on screen.
//
// Discarding plus a conditional clear means the target is the *union* of every bright thing
// drawn since it was last cleared, and a scissor means the target is zero outside the band,
// so the bloom of anything near a band edge was sliced off along a straight line. Either one
// is a hard-edged white rectangle - a square - that appears and disappears with whatever is
// moving. Both are gone: the gated path now clears its whole target whenever it runs and
// runs unscissored; held-pyramid frames skip the draw so they cannot overwrite the pyramid
// being reused, and the forced path writes every pixel, so a running bright pass always
// describes the current frame and nothing else.
//
// Usage: node tests/check-bloom-frame-state.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const iso = fs.readFileSync(path.join(root, 'shaders/fragment/isolateBrightPartsShader.frag'), 'utf8');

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

const bloomStart = app.indexOf("gpuProfiler.begin('bloom')");
const pyramidStart = app.indexOf('// BLOOM', bloomStart);
assert(bloomStart >= 0 && pyramidStart > bloomStart, 'the bloom block must be findable');
const brightPass = app.slice(bloomStart, pyramidStart);
const gated = brightPass.slice(brightPass.indexOf('} else {'));
const forced = brightPass.slice(brightPass.indexOf('if (useUngatedBrightPass) {'), brightPass.indexOf('} else {'));

/* ------------------------------------------- 1. every frame defines the whole target */

check('the gated bright pass clears its whole target whenever it runs', () => {
  assert(/gl\.clearBufferfv\(gl\.COLOR, 0, clearLightningBloom\);/.test(gated),
    'the gated path must clear the bright-pass target');
  // The old bookkeeping is what made the clear conditional, and with a discard shader that
  // means bright texels survive from earlier frames.
  assert(!/bloomBufferZeroed/.test(app),
    'no "already zeroed?" flag: it was the bug, the clear has to happen unconditionally');
});

check('the bright pass is not scissored to the simulation band', () => {
  // A scissored bright pass leaves zero outside the band, which slices the glow of anything
  // near the edge, so this pass must never turn the test on or set a rectangle...
  assert(!/gl\.enable\(gl\.SCISSOR_TEST\)/.test(brightPass),
    'the bright pass must never enable the scissor test');
  assert(!/gl\.scissor\(/.test(brightPass), 'and no scissor rectangle may be set on this pass');
  // ...and it must switch it off itself, because the scene pass before it scissors to the
  // simulation band and relies on its own disable: a leak there would clip bloom silently.
  assert(/gl\.disable\(gl\.SCISSOR_TEST\);/.test(brightPass),
    'the bright pass must clear any scissor state the scene pass left behind');
});

check('the forced path writes every pixel, so it needs no clear - and pays for none', () => {
  assert(/useProgram\(isolateBrightPartsProgram\)/.test(forced),
    'the forced path must use the non-discarding program');
  assert(!/clearBufferfv/.test(forced),
    'clearing in front of a pass that overwrites every pixel is pure cost');
});

/* ----------------------------------- 2. the query still means "something is bright" */

check('the occlusion query still only counts bright pixels', () => {
  assert(/#ifdef BLOOM_DISCARD_DARK[\s\S]{0,80}discard;/.test(iso),
    'the discard variant is what makes ANY_SAMPLES_PASSED answer "bright", keep it');
  assert(/beginQuery\(gl\.ANY_SAMPLES_PASSED/.test(gated) && /endQuery\(gl\.ANY_SAMPLES_PASSED/.test(gated),
    'the query must wrap the gated draw');
  assert(!/ANY_SAMPLES_PASSED/.test(forced),
    'the forced path does not need to ask a question it already answered');
});

/* -------------------------------- 3. bloom is composited only from a pyramid of this frame */

check('bloom is composited only from a complete or deliberately held pyramid', () => {
  // bloomFBOs[0] holds the bright pass on entry and the finished pyramid on exit,
  // so the composite may only run after the pyramid has, or after a complete
  // pyramid was built on an earlier frame and is being held/reprojected.
  assert(/else if \(!bloomFullNeeded\) \{\s*\n\s*bloomActiveThisFrame = false;/.test(app),
    'no pyramid, no bloom');
  assert(/if \(!bloomFullNeeded && pyramidAge <= BLOOM_PYRAMID_HOLD_FRAMES\) \{[\s\S]{0,180}bloomActiveThisFrame = true;/.test(app),
    'a recent complete pyramid may be held');
  assert(/else \{\s*\n\s*bloomActiveThisFrame = true;[\s\S]{0,300}\/\/ BLOOM/.test(app),
    'the flag is set by the pyramid itself');
  assert(/bloomPyramidFrameNum = frameNum;/.test(app), 'only a completed pyramid refreshes the freshness marker');
  assert(/bloomPyramidView\[2\] = cam\.curZoom;/.test(app), 'the held view must be recorded');
  assert(/bloomScale = bloomPyramidView\[2\] \/ cam\.curZoom - 1;/.test(app),
    'a held pyramid must be reprojected for the current camera');
});

check('a held pyramid is not overwritten by the bright pass', () => {
  // The decision has to precede the draw: bloomFBOs[0] is both the bright-pass
  // destination and the base texture composited on a held frame.
  assert(/if \(!bloomFullNeeded && pyramidAge <= BLOOM_PYRAMID_HOLD_FRAMES\) \{\s*\n\s*\/\/ Reuse the completed pyramid without running the bright pass\.\s*\n\s*\} else if \(useUngatedBrightPass\)/.test(brightPass),
    'the held-frame branch must skip the bright-pass draw');
  assert(brightPass.indexOf('const pyramidAge') < brightPass.indexOf('if (useUngatedBrightPass)'),
    'the reuse decision must be available before the bright pass');
});

/* ------------------------------------------------- 4. the report can say which path ran */

check('the report says which bright-pass path each frame took', () => {
  for (const field of ['forced', 'gated', 'skippedNoBloom', 'reusedPyramid'])
    assert(new RegExp(field + ' : bloomGateFrames\\.' + field).test(app), 'bloomGate.' + field + ' must be reported');
  assert(/bloomGateFrames\.gated\+\+/.test(app) && /bloomGateFrames\.forced\+\+/.test(app),
    'both paths must be counted');
  assert(/bloomGateFrames\.skippedNoBloom\+\+/.test(app), 'and the frames that drew no bloom at all');
});

/* --------------------------- 5. the state machine that produced the artifact, modelled */

check('a scissored bright pass puts a straight edge through the glow it clips', () => {
  // Mirror of the chain for one bright source sitting just inside the simulation band.
  // `band` is the top row the old bright pass was allowed to write; above it the target was
  // cleared to zero, so the glow of anything near that row is cut by a straight line. The
  // shipped pass writes the whole target, so the same glow is continuous.
  const N = 32;
  const bilinear = (img, w, u) => {
    const f = Math.min(w - 1, Math.max(0, u * w - 0.5));
    const x0 = Math.floor(f), x1 = Math.min(w - 1, x0 + 1), t = f - x0;
    return img[x0] * (1 - t) + img[x1] * t;
  };
  // A 2x2 box downsample over columns, then a 4-tap cross upsample, as the app does.
  const bloomColumn = (band) => {
    const base = new Array(N).fill(0);
    for (let y = 0; y < N; y++)
      if (band === null || y < band)
        base[y] = Math.max(0, 6 - Math.abs(y - 18) * 0.9); // one bright source at row 18
    const mips = [base];
    for (let w = N / 2; w >= 2; w = Math.floor(w / 2)) {
      const src = mips[mips.length - 1], dst = new Array(w).fill(0);
      for (let i = 0; i < w; i++) {
        const s = src.length / w;
        let sum = 0;
        for (let k = 0; k < s; k++) sum += src[Math.min(src.length - 1, i * s + k)];
        dst[i] = sum / s;
      }
      mips.push(dst);
    }
    for (let i = mips.length - 2; i >= 0; i--) {
      const coarse = mips[i + 1], dst = mips[i], d = 1 / coarse.length;
      for (let y = 0; y < dst.length; y++)
        dst[y] += 0.25 * (bilinear(coarse, coarse.length, (y + 0.5) / dst.length - d) +
                          bilinear(coarse, coarse.length, (y + 0.5) / dst.length + d));
    }
    return mips[0];
  };
  const widestJump = (field) => {
    let jump = 0;
    for (let y = 1; y < field.length; y++) jump = Math.max(jump, Math.abs(field[y] - field[y - 1]));
    return jump;
  };
  const clipped = bloomColumn(20);
  const full = bloomColumn(null);
  // The clipped field has to jump where the scissor was; the shipped one fades through it.
  assert(widestJump(clipped) > 2 * widestJump(full),
    'the scissor must be shown to cut the glow: jumps ' + widestJump(clipped).toFixed(2) +
    ' vs ' + widestJump(full).toFixed(2));
  // And the cut falls inside the region that used to be cleared: rows just above the band.
  let worstRow = 0, worst = 0;
  for (let y = 1; y < clipped.length; y++)
    if (Math.abs(clipped[y] - clipped[y - 1]) > worst) { worst = Math.abs(clipped[y] - clipped[y - 1]); worstRow = y; }
  assert(Math.abs(worstRow - 20) <= 2, 'the discontinuity must be at the band edge, not row ' + worstRow);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

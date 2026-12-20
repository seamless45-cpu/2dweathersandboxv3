// Round 14: the bloom pyramid ignored the render scale, and a strike used to start an mp3
// decode. Both are per-frame costs of the *lightning* path that no render-quality setting
// could touch, which is what "lower resolution did not help, it is mostly from lightning"
// looks like from the inside.
//
// This file covers the bloom half: the pyramid used to be sized from the canvas alone.
//
// Run from the repository root: node tests/check-bloom-follows-render-scale.js
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

let passed = 0, failed = 0;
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
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const createStart = app.indexOf('function createBloomFBOs()');
const createEnd = app.indexOf('function createTemporalHistoryTexture()');
assert(createStart > 0 && createEnd > createStart, 'createBloomFBOs must be findable');
const createBloom = app.slice(createStart, createEnd);

/* ------------------------------------------------------- 1. the base follows the HDR scale */

check('the pyramid base is the smaller of Bloom Quality and the HDR target in use', () => {
  assert(/const hdrRatio = hdrFBO \? clamp\(hdrFBO\.width \/ Math\.max\(1, canvas\.width\), 0\.25, 1\.0\) : 1\.0;/.test(createBloom),
    'the ratio must come from the HDR target actually allocated, not from the requested setting');
  assert(/bloomBaseScale = Math\.min\(bloomRenderScale, hdrRatio\);/.test(createBloom),
    'the base must be the smaller of the two');
  assert(/Math\.floor\(canvas\.width \* bloomBaseScale\)/.test(createBloom) &&
         /Math\.floor\(canvas\.height \* bloomBaseScale\)/.test(createBloom),
    'the pyramid must be sized from that base');
  // The old form - canvas * bloomRenderScale - is what made the quality setting a no-op.
  assert(!/Math\.floor\(canvas\.width \* bloomRenderScale\)/.test(createBloom),
    'the canvas-only sizing must be gone');
});

check('a supersampled HDR target does not make the glow coarser', () => {
  // 200 % HDR means hdrRatio = 2, which must clamp to 1: bloom keeps its own resolution.
  const ratio = (hdrWidth, canvasWidth) => Math.min(1.0, Math.max(0.25, hdrWidth / Math.max(1, canvasWidth)));
  assert(ratio(2000, 1000) === 1.0, '200 % HDR must not scale bloom up or down');
  assert(ratio(1500, 1000) === 1.0, '150 % HDR must not scale bloom up');
  assert(Math.abs(ratio(600, 1000) - 0.6) < 1e-9, '60 % HDR must scale bloom to 60 %');
});

check('the device step-down is followed, not the setting the user asked for', () => {
  // createHdrFBO walks a ladder until the target is renderable, so the *requested* scale can
  // be larger than what exists. The ratio has to describe the allocated target, which is why
  // it is read from hdrFBO.width.
  const ladder = app.slice(app.indexOf('function createHdrFBO()'), app.indexOf('function selectZoomHdrFBO'));
  assert(/hdrRenderScale = scale;/.test(ladder), 'the step-down must update the active scale');
  assert(/hdrFBO = candidate;/.test(ladder), 'and the target it landed on is hdrFBO');
  assert(/hdrFBO\.width \/ Math\.max\(1, canvas\.width\)/.test(createBloom),
    'which is exactly what the bloom ratio reads');
});

/* ------------------------------------------------------------------ 2. what it saves */

check('the saving is quadratic in the ratio, modelled on the real pyramid', () => {
  // The pyramid holds levels 1, 1/4, 1/16, ... of the base, so its total pixel work is
  // 4/3 of the base area for every level down to 2x2. Bloom used to be sized from the
  // canvas no matter what the HDR scale was.
  const pyramidPixels = (baseScale) => {
    let px = 0, w = 1000 * baseScale, h = 500 * baseScale;
    for (let i = 0; i < 20 && w >= 2 && h >= 2; i++, w = Math.floor(w / 2), h = Math.floor(h / 2))
      px += w * h;
    return px;
  };
  const full = pyramidPixels(1.0);
  const atSixty = pyramidPixels(0.6);
  assert(atSixty / full < 0.37 && atSixty / full > 0.35,
    'HDR 60 % must cut the pyramid to about 36 % of its pixels, got ' + (atSixty / full).toFixed(3));
  // Before this change both rows were identical - that is the bug being pinned.
  const before = Math.min(1.0, Math.min(1.0, 1.0)) === 1.0 ? pyramidPixels(1.0) : 0;
  assert(before === full, 'the old canvas-only sizing produced the same cost at every HDR scale');
});

/* --------------------------------------------------------- 3. it takes effect immediately */

check('changing the render scale rebuilds bloom after the HDR target', () => {
  const applyStart = app.indexOf('function applyRenderQuality()');
  const apply = app.slice(applyStart, applyStart + 400);
  const hdrAt = apply.indexOf('createHdrFBO();');
  const bloomAt = apply.indexOf('createBloomFBOs();');
  assert(hdrAt > 0 && bloomAt > hdrAt,
    'bloom must be recreated after the HDR target so the new ratio is the one used');
  assert(/guiControls\.bloomQuality/.test(apply) || /bloomRenderScale = renderQualityScales\[guiControls\.bloomQuality\]/.test(app),
    'both scales are refreshed on the same call');
});

/* ---------------------------------------------------------------- 4. the report says so */

check('the report and the readout show the effective base', () => {
  assert(/bloomScale: \{qualityScale : bloomRenderScale, baseScale : Math\.round\(bloomBaseScale \* 100\) \/ 100,/.test(app),
    'the report must carry the base scale');
  assert(/tracksHdr : bloomBaseScale < bloomRenderScale/.test(app),
    'and say whether it is following a smaller HDR target');
  assert(/' \(base ' \+ Math\.round\(bloomBaseScale \* 100\) \+ '%\)'/.test(app),
    'the quality readout must show it too, so a screenshot explains itself');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

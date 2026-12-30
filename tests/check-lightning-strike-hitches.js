// Lightning strikes that still freeze after round 8 (build 2026-12-20.51).
//
// Round 8 took the GPU->CPU downloads off busy frames. The strike still stuttered, so
// this round went after the work that happens *between* profiled passes - the part no
// per-pass GPU timer and no CPU section ever shows:
//
// 1. The post-processing program was keyed on lightning coverage and on bloom. Coverage
//    flips on and off around every strike, so the frame the flash began selected a program
//    that did not exist yet and compiled it inline: gl.compileShader, then
//    getShaderParameter(COMPILE_STATUS) and linkProgram, both of which block the frame
//    until the driver is done - hundreds of milliseconds on a phone. It also handed the
//    driver a new pipeline in the middle of the strike. Both flags were already runtime
//    `uniform bool` branches in sourceMappedColor, so they never needed to be keys.
// 2. The lightning-active probe answers once every four frames and flickers with the
//    flash's own return strokes. Each answer was applied literally, so one strike could
//    flip the scene pass between one and four colour attachments several times. Every flip
//    is a draw-buffer/attachment change - a new pipeline configuration for the
//    whole-scene pass. The state is now held past the last active answer.
// 3. The load-time display precompiles assumed rods and power lines were present, which a
//    fresh scene does not have, so the lightning-active key a strike requests was built on
//    the strike frame on any driver without KHR_parallel_shader_compile. The loader now
//    drains that queue (and the lazy builds) before play starts.
// 4. A strike's cost is reported separately, because one 250 ms frame per flash disappears
//    in a session average.
//
// Usage: node tests/check-lightning-strike-hitches.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const post = fs.readFileSync(path.join(root, 'shaders/fragment/postProcessingShader.frag'), 'utf8');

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

/* ------------------------------------ 1. the post pass cannot compile at a strike */

check('the post pass uses only a fixed full/fast pair, with no variant family', () => {
  assert(!/postProcessingVariants/.test(app),
    'a post-pass variant cache means some frame can select an unbuilt key and compile it inline');
  assert(!/selectPostProcessingProgram/.test(app), 'the lazy variant selector must be gone');
  assert(/const postExposureCache = new WeakMap\(\);/.test(app), 'the surviving cache is the exposure memo');
  assert(/const fullPostProcessingProgram = createProgram\(postProcessingVertexShader, postProcessingShader\);/.test(app),
    'the full program must still be created at load');
  assert(/const postProcessingFastProgram = compileFragmentVariant\([\s\S]*?\[\],/.test(app),
    'the fast program must also be linked at load with no compile-time effect keys');
  assert(/initPostProcessingProgram\(postProcessingProgram\);/.test(app),
    'the full program must still be initialised at load');
  assert(/initPostProcessingProgram\(postProcessingFastProgram\);/.test(app),
    'the fast program must be initialised at load too');
  assert(/postProcessingProgram = useFastPostProcessing \? postProcessingFastProgram : fullPostProcessingProgram;/.test(app),
    'the frame must select only between the two precompiled programs');
  assert(/gl\.useProgram\(postProcessingProgram\);/.test(app), 'the frame must draw with the selected program');
});

check('every optional post path is a runtime uniform branch', () => {
  // One #define left in this shader would mean a variant, and a variant means a compile on
  // whichever frame first selects it.
  // Comments first: prose about #ifdefs is not a directive.
  const code = post.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert(!/^\s*#\s*(if|ifdef|ifndef|else|elif|endif)\b/m.test(code),
    'postProcessingShader.frag must have no conditional compilation left');
  for (const guard of [/if \(bloomEnabled\) \{/, /if \(lightningCoverageEnabled\) \{/,
                       /if \(zoomSupersampleEnabled\) \{/, /if \(!spatialUpscalingEnabled\) return center;/,
                       /if \(fxaaEnabled\) \{/, /if \(motionBlurEnabled && motionBlurHistoryValid\) \{/])
    assert(guard.test(post), 'the runtime guard ' + guard + ' disappeared');
  for (const uniform of ['bloomEnabled', 'lightningCoverageEnabled', 'zoomSupersampleEnabled',
                         'spatialUpscalingEnabled', 'fxaaEnabled', 'motionBlurEnabled'])
    assert(new RegExp('uniform bool ' + uniform + ';').test(post),
      uniform + ' must be a declared, always-present uniform');
});

check('the strike-critical flags are no longer compile-time keys anywhere in the post pass', () => {
  for (const name of ['DISABLE_BLOOM_POST', 'DISABLE_LIGHTNING_COVERAGE_POST',
                      'DISABLE_ZOOM_SUPERSAMPLE_POST', 'DISABLE_SPATIAL_UPSCALING_POST',
                      'DISABLE_FXAA_POST', 'DISABLE_TAA_POST', 'DISABLE_MOTION_BLUR_POST'])
    assert(!new RegExp(name).test(app) && !new RegExp(name).test(post),
      name + ' is still a define: the frame that first needs it compiles a program inline');
});

/* ------------------------------------------- 2. the attachment set stops flapping */

check('the lightning-active state is held, not applied literally', () => {
  assert(/const LIGHTNING_COVERAGE_HOLD_FRAMES = GPU_PROBE_SLOTS;/.test(app), 'the hold must track the probe cycle');
  const hold = Number(/const GPU_PROBE_SLOTS = (\d+);/.exec(app)[1]);
  assert(hold >= 4, 'the hold must outlast one four-frame probe cycle, or it cannot smooth flicker');
  assert(/if \(lightningActiveForFrame\) \{\s*\n\s*gpuProfiler\.markStrikeFrame\(\);\s*\n\s*lightningCoverageHold = LIGHTNING_COVERAGE_HOLD_FRAMES;\s*\n\s*\}/.test(app),
    'an active frame must be attributed and re-arm the hold');
  assert(/const lightningCoverageHeldForFrame = lightningCoverageHold > 0;\s*\n\s*if \(!lightningActiveForFrame && lightningCoverageHold > 0\)\s*\n\s*lightningCoverageHold--;/.test(app),
    'a quiet frame must use the held state before counting down');
});

check('the scene pass decides coverage from the held state', () => {
  const line = /const lightningStateNeeded = [^;]+;/.exec(app);
  assert(line, 'lightningStateNeeded is gone');
  assert(/lightningCoverageHeldForFrame/.test(line[0]), 'the held state must gate the coverage path');
  assert(/lightningActiveForFrame/.test(line[0]), 'the live state must still gate it');
  assert(!/const lightningStateNeeded = !SETUP_MODE && lightningActiveForFrame;/.test(app),
    'the literal, flickering form must not come back');
});

check('coverage transitions are counted, so flapping would be visible', () => {
  assert(/strikeFrameStats\.coverageTransitions\+\+/.test(app), 'transitions must be counted');
  assert(/if \(hasLightningCoverage !== lightningCoverageOn\)/.test(app),
    'the counter must fire on an actual change of the attachment configuration');
});

/* ----------------------------- 3. a strike never compiles a display shader either */

check('the loader drains the queued display builds, not just the blocking jobs', () => {
  const drain = sliceBlock(app, 'async function drainLoadPrecompile(bar)');
  assert(/loadPrecompileQueue\.length \|\| realisticBuildQueue\.length \|\| pendingLazyFragmentVariantCount\(\) > 0/.test(drain),
    'the loader must not stop while display variants are still queued or compiling');
  assert(/pumpRealisticBuildQueue\(\);/.test(drain), 'the loader must pump the build queue');
  assert(/pumpLazyFragmentVariants\(\);/.test(drain), 'the loader must pump the lazy variants');
  assert(/if \(\+\+rounds > \d+\)\s*\n\s*break;/.test(drain),
    'a variant that never links must not hang the loading screen');
});

check('the keys a strike asks for with a fresh scene are queued at load', () => {
  // A fresh scene has no rods and no power lines, so the lightning-active key is
  // [DISABLE_RODS_DISPLAY, DISABLE_POWER_LINES_DISPLAY, ...] - not one of the eight
  // blocking structural layouts, which all assume rods and power lines are present.
  const queued = /for \(const lightning of \[false, true\]\)[\s\S]{0,700}?queueRealisticBuild\(realisticBandDefs\(\{[\s\S]{0,200}?rods : false, cursor, power : false, canSplit, disableAboveSky/.exec(app);
  assert(queued, 'the strike keys for a scene without rods or power lines must be queued at load');
  assert(/singleMrt : !lightning, lightning, colorCache: lightning, rods : false/.test(queued[0]),
    'the queued keys must follow the frame\'s own rule for SINGLE_MRT and cache readiness');
});

check('a strike does not select an unbuilt display variant', () => {
  // The frame's selector queues and falls back rather than compiling, and the queue is
  // pumped every frame - the round-7 contract that this round relies on.
  assert(/queueRealisticBuild\(defs, true\);/.test(app), 'the frame must queue, not compile');
  assert(/pumpRealisticBuildQueue\(\);/.test(sliceBlock(app, 'function draw(frameTimestamp)')),
    'the queue must be pumped from the frame');
});

/* ------------------------------------------------ 4. strikes are measured alone */

check('the report separates strike frames from the session average', () => {
  assert(/const STRIKE_FRAME_WINDOW = (\d+);/.test(app), 'the strike window is gone');
  assert(/strikeFrameStats\.strikes\+\+;/.test(app), 'strikes must be counted');
  assert(/frameNum - lastStrikeFrameNum <= STRIKE_FRAME_WINDOW/.test(app),
    'only frames near a strike may be attributed to it');
  for (const field of ['worstStrikeFrameMs', 'coverageTransitions', 'coverageAllocMs',
                       'coverageHoldFrames', 'strikeFramesMeasured'])
    assert(new RegExp(field + ' :').test(app), 'the report must carry ' + field);
});

check('the frame interval is available to the strike accounting', () => {
  assert(/let lastRecordedFrameIntervalMs = 0;/.test(app), 'the last interval must be exposed');
  const record = sliceBlock(app, 'function recordFrameInterval(frameTimestamp)');
  assert(/lastRecordedFrameIntervalMs = interval;/.test(record), 'the interval must be stored');
  assert(/lastRecordedFrameIntervalMs = 0;/.test(record),
    'a frame that is not measured (first frame, tab switch) must not be counted as a strike frame');
});

/* ------------------------------------------------- 5. round-8 work stays in place */

check('strike downloads are gated at the frame boundary', () => {
  assert(/function gpuDownloadsDeferred\(\)/.test(app), 'the download gate must stay');
  assert(/gpuDownloads: \{deferralsTotal : gpuDownloadDeferralsTotal/.test(app),
    'the download report must stay');
  const helper = sliceBlock(app, 'function pollLightningReadbacksAtFrameBoundary(lightningActive = false)');
  assert(/const deferDownload = gpuDownloadsDeferred\(\);/.test(helper),
    'manual and natural snapshots must share the busy-GPU decision');
  assert(/manualLightningReadback\.poll\(deferDownload\)/.test(helper),
    'the manual snapshot must not use an unguarded poll');
  assert(/return !SETUP_MODE && !guiControls\.paused \? lightningReadback\.poll\(lightningActive \|\| deferDownload\) : null;/.test(helper),
    'the natural snapshot must keep the active-flash and frame-boundary gates in live play');
  const draw = sliceBlock(app, 'function draw(frameTimestamp)');
  assert(!/lightningReadback\.poll\(lightningActiveForFrame/.test(draw),
    'the old post-simulation download path must not return');
});

check('a strike keeps its glow and its sound, shake and damage feedback', () => {
  assert(/const lightningStateNeeded = !SETUP_MODE && \(lightningActiveForFrame \|\| lightningCoverageHeldForFrame\);/.test(app),
    'a live strike retains the scene and its bounded lightning bloom targets');
  assert(!/lightningBloomParity/.test(app), 'the raw whole-scene bloom regression must stay removed');
  assert(/if \(!SETUP_MODE && guiControls\.bloomEnabled\) \{/.test(app),
    'the shared bloom setting still gates the pyramid');
  assert(!/const bloomForcedActive/.test(app), 'no lightning-forced pyramid remains');
  assert(/soundSystem\.soundThunder\(/.test(app));
  assert(/triggerOrdinaryLightningCameraShake\(/.test(app));
  assert(/damagePowerLinesFromStrike\(/.test(app));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

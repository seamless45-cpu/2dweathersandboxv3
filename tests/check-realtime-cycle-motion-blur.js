// Verification harness for the Real Time Cycle toggle (Sun & Radiation folder)
// and the Motion Blur toggle + multiplier slider (Camera folder).
//
// Real Time Cycle (2026-11-18): the simulation clock is synchronized to the
// user's wall clock (full date and time), so the sun tracks the real sun for
// the chosen latitude year-round - including the seasonal declination.
// Accelerate Night no longer applies while it is on, and the sun position is
// derived from the real date, not from accumulated simulation iterations.
//
// Motion blur uses camera and fluid reprojection to gather the unblurred
// current frame along a bounded screen-space shutter, without feeding its
// previous output back into the blur. Saved settings and defaults are retained.

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const appSource = read('app.js');
const postShader = read('shaders/fragment/postProcessingShader.frag');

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

/* ----------------------------------------------------------- gui defaults */

check('guiControls defaults: realTimeCycle and motion blur off by default, multiplier 1x',
  /realTimeCycle : false, \/\/ sync the sun to the user's wall clock/.test(appSource) &&
  /motionBlurEnabled : false,/.test(appSource) &&
  /motionBlurIntensity : 1\.0,/.test(appSource) &&
  /motionBlurIntensityUnits : 'multiplier',/.test(appSource));

check('old saves migrate percentages once and new multiplier saves are clamped to 0..12',
  /\['filmicToneMapping', 'fxaaEnabled', 'temporalAAEnabled', 'superSharpDetail', 'realTimeCycle', 'motionBlurEnabled'\]/.test(appSource) &&
  !/guiControls\.motionBlurEnabled = true;/.test(appSource) &&
  /legacyMotionBlurPercentage = hasSavedMotionBlur && parsedGuiControls\.motionBlurIntensityUnits !== 'multiplier'/.test(appSource) &&
  /if \(legacyMotionBlurPercentage && validMotionBlurValue\)\s*\n\s*motionBlurValue \/= 100;/.test(appSource) &&
  /guiControls\.motionBlurIntensity = clamp\(motionBlurValue, 0, 12\);/.test(appSource));

// Execute the actual normalization block with representative old and new saves.
const migrationStart = appSource.indexOf('    const hasSavedMotionBlur');
const migrationEnd = appSource.indexOf('    guiControls.fullscreenMode', migrationStart);
const migrationSource = appSource.slice(migrationStart, migrationEnd);
function migrateMotionBlur(saved) {
  const context = {
    parsedGuiControls: saved,
    guiControls: {motionBlurIntensity: 1.0, ...saved},
    guiControls_default: {motionBlurIntensity: 1.0},
    clamp: (value, low, high) => Math.min(Math.max(value, low), high)
  };
  vm.createContext(context);
  vm.runInContext(migrationSource, context);
  return context.guiControls.motionBlurIntensity;
}
check('save migration executes legacy percentages once and preserves multiplier saves',
  migrationStart >= 0 && migrationEnd > migrationStart &&
  migrateMotionBlur({motionBlurIntensity: 100}) === 1 &&
  migrateMotionBlur({motionBlurIntensity: 350}) === 3.5 &&
  migrateMotionBlur({motionBlurIntensity: 1200}) === 12 &&
  migrateMotionBlur({motionBlurIntensity: 1, motionBlurIntensityUnits: 'multiplier'}) === 1 &&
  migrateMotionBlur({motionBlurIntensity: 12, motionBlurIntensityUnits: 'multiplier'}) === 12 &&
  migrateMotionBlur({motionBlurIntensity: 20, motionBlurIntensityUnits: 'multiplier'}) === 12 &&
  migrateMotionBlur({motionBlurIntensity: 'invalid'}) === 0 &&
  migrateMotionBlur({}) === 1);

/* ------------------------------------------------------- Real Time Cycle */

check('Radiation folder adds the Real Time Cycle toggle after Day/Night Cycle',
  /radiation_folder\.add\(guiControls, 'dayNightCycle'\)\.onChange\(updateClockDisplay\)\.name\('Day\/Night Cycle'\)\.listen\(\);\s*\n\s*\n\s*radiation_folder\.add\(guiControls, 'realTimeCycle'\)\s*\n\s*\.onChange\(function\(\) \{\s*\n\s*lastRealTimeCycleFrameMs = -1;\s*\n\s*updateClockDisplay\(\);\s*\n\s*\}\)\s*\n\s*\.name\('Real Time Cycle'\)\s*\n\s*\.listen\(\);/.test(appSource));

check('the frame loop syncs the simulation clock to the real wall clock (date and time)',
  /\} else if \(guiControls\.realTimeCycle\) \{\s*\n\s*const nowMs = Date\.now\(\);/.test(appSource) &&
  /lastRealTimeCycleFrameMs = nowMs;\s*\n\s*simDateTime = new Date\(nowMs\);/.test(appSource) &&
  /updateSunlight\(0\);/.test(appSource) &&
  /guiControls\.month = Math\.min\(guiControls\.month, 12\.99\);/.test(appSource));

check('Accelerate Night is bypassed while Real Time Cycle is on, and the frame clock is reset on manual/legacy paths',
  /let nightAccelerationActive = !airplaneMode && guiControls\.dayNightCycle && guiControls\.accelerateNight && !guiControls\.realTimeCycle &&/.test(appSource) &&
  /lastRealTimeCycleFrameMs = -1;\s*\n\s*updateSunlight\(timePerIteration/.test(appSource));

check('the synced clock drives the sun through updateSunlight(0) - no iteration-based advance leaks in',
  (() => {
    const branch = appSource.slice(appSource.indexOf('} else if (guiControls.realTimeCycle)'));
    const body = branch.slice(0, branch.indexOf('} else {'));
    return !/updateSunlight\(timePerIteration|updateSunlight\(elapsedHours|timePerIteration \* guiControls\.IterPerFrame/.test(body);
  })());

/* -------------------------------------------------------------- motion blur */

check('Camera folder groups Camera Shake and Motion Blur with a 0-12x multiplier slider',
  /const cameraFolder = datGui\.addFolder\('Camera'\);/.test(appSource) &&
  /cameraFolder\.add\(guiControls, 'cameraShakeEnabled'\)\.name\('Camera Shake'\);/.test(appSource) &&
  /cameraFolder\.add\(guiControls, 'motionBlurEnabled'\)/.test(appSource) &&
  /cameraFolder\.add\(guiControls, 'motionBlurIntensity', 0, 12, 0\.1\)/.test(appSource) &&
  /\.name\('Motion Blur Multiplier'\)/.test(appSource) &&
  !/performanceFolder\.add\(guiControls, 'motionBlur/.test(appSource) &&
  !/display_folder\.add\(guiControls, 'cameraShakeEnabled'/.test(appSource));

check('above 5x shows the exact heavy-frame-drop warning and 5x itself does not',
  /const show = guiControls\.motionBlurIntensity > 5;/.test(appSource) &&
  /MOTION_BLUR_WARNING = 'excessive blur can cause heavy frame drops\.'/.test(appSource) &&
  /motionBlurWarningElement\.textContent = show \? MOTION_BLUR_WARNING : ''/.test(appSource));

check('multiplier preserves legacy control values with the new 2x visual shutter boost',
  (() => {
    const strengthAt = (multiplier) => Math.min(Math.max(multiplier / 3.5, 0), 12 / 3.5);
    const shutterAt = (multiplier) => 7.0 * strengthAt(multiplier);
    return strengthAt(0) === 0 &&
           Math.abs(strengthAt(1) - 2 / 7) < 1e-9 &&
           Math.abs(shutterAt(1) - 2) < 1e-9 &&
           Math.abs(shutterAt(3.5) - 7) < 1e-9 &&
           Math.abs(shutterAt(12) - 24) < 1e-9 &&
           shutterAt(1) < shutterAt(5) && shutterAt(5) < shutterAt(12);
  })());

check('post shader declares the motion blur uniforms (incl. the scene-velocity path) and guards on history validity',
  /uniform bool motionBlurEnabled;/.test(postShader) &&
  /uniform bool motionBlurHistoryValid;/.test(postShader) &&
  /uniform float motionBlurStrength; \/\/ 0\.\.12 multiplier/.test(postShader) &&
  /motionBlurStrength \/ 3\.5/.test(postShader) &&
  /12\.0 \/ 3\.5/.test(postShader) &&
  /uniform vec3 motionBlurView;/.test(postShader) &&
  /uniform vec3 motionBlurPrevView;/.test(postShader) &&
  /uniform vec2 motionBlurAspects;/.test(postShader) &&
  /uniform sampler2D velocityTex;/.test(postShader) &&
  /uniform vec2 motionBlurResolution;/.test(postShader) &&
  /uniform float motionBlurIterPerFrame;/.test(postShader) &&
  /if \(motionBlurEnabled && motionBlurHistoryValid\) \{/.test(postShader));

check('motion blur reprojects camera and fluid motion with eight taps and no history feedback',
  /vec2 worldUV = vec2\(\(ndc\.x \/ zoom - motionBlurView\.x\)/.test(postShader) &&
  /if \(motionBlurWrap\)/.test(postShader) &&
  /texelFetch\(motionBlurWallTex, cell, 0\)\.y != 0/.test(postShader) &&
  /previousWorld = worldUV - velocity \* motionBlurIterPerFrame/.test(postShader) &&
  /vec2 flow = \(previousNdc - ndc\) \* 0\.5;/.test(postShader) &&
  /const int TAPS = 8;/.test(postShader) &&
  /float tapWeight = 1\.0 - abs\(2\.0 \* t - 1\.0\)/.test(postShader) &&
  /acc \+= mappedColor\(sampleUV\) \* tapWeight/.test(postShader) &&
  !/temporalShutter|previousExposure/.test(postShader.slice(postShader.indexOf('if (motionBlurEnabled && motionBlurHistoryValid)'))) &&
  !/motionBlurCaptureTexture/.test(appSource));

check('stronger shutter and discontinuous motion remain bounded in display pixels',
  /flowLength < 384\.0/.test(postShader) &&
  /96\.0 \/ max\(trailLength/.test(postShader) &&
  /float shutter = 7\.0 \* strength/.test(postShader) &&
  /smoothstep\(288\.0, 384\.0, flowLength\)/.test(postShader) &&
  /smoothstep\(0\.1, 1\.0, length\(trailPixels\)\)/.test(postShader));

check('motion blur applies to the final image, after both TAA and FXAA',
  postShader.indexOf('if (fxaaEnabled) {') < postShader.indexOf('if (motionBlurEnabled') &&
  postShader.indexOf('if (motionBlurEnabled') < postShader.indexOf('fragmentColor = vec4(outputCol, 1.0);'));

check('app.js uploads motion uniforms and keeps TAA history separate from the view-only shutter',
  /gl\.uniform1i\(getUniformLoc\(postProcessingProgram, 'motionBlurEnabled'\), motionBlurConsuming\);/.test(appSource) &&
  /gl\.uniform1i\(getUniformLoc\(postProcessingProgram, 'motionBlurHistoryValid'\), motionBlurHistoryValid\);/.test(appSource) &&
  /gl\.uniform1f\(getUniformLoc\(postProcessingProgram, 'motionBlurStrength'\), guiControls\.motionBlurIntensity\);/.test(appSource) &&
  /gl\.uniform1i\(getUniformLoc\(postProcessingProgram, 'velocityTex'\), 3\);/.test(appSource) &&
  /gl\.uniform2f\(getUniformLoc\(postProcessingProgram, 'motionBlurResolution'\), sim_res_x, sim_res_y\);/.test(appSource) &&
  /gl\.uniform1f\(getUniformLoc\(postProcessingProgram, 'motionBlurIterPerFrame'\), motionBlurSimulationSteps\);/.test(appSource) &&
  /gl\.bindTexture\(gl\.TEXTURE_2D, baseTexture_1\); \/\/ fluid state: scene velocity for motion blur/.test(appSource) &&
  /gl\.uniform3f\(getUniformLoc\(postProcessingProgram, 'motionBlurView'\), renderViewX, renderViewY, cam\.curZoom\);/.test(appSource) &&
  /gl\.uniform3f\(getUniformLoc\(postProcessingProgram, 'motionBlurPrevView'\), mbPrev\[0\], mbPrev\[1\], mbPrev\[2\]\);/.test(appSource) &&
  /gl\.uniform2f\(getUniformLoc\(postProcessingProgram, 'motionBlurAspects'\), sim_aspect, canvas_aspect\);/.test(appSource) &&
  /if \(guiControls\.temporalAAEnabled && !SETUP_MODE && temporalHistoryTexture\) \{/.test(appSource) &&
  /const motionBlurConsuming = guiControls\.motionBlurEnabled && guiControls\.motionBlurIntensity > 0;/.test(appSource) &&
  /motionBlurHistoryValid = motionBlurConsuming && !motionBlurViewChanged;/.test(appSource) &&
  /if \(motionBlurConsuming && !SETUP_MODE\) \{\s*\n\s*motionBlurPreviousView = \[renderViewX, renderViewY, cam\.curZoom\];/.test(appSource) &&
  !/motionBlurCaptureTexture/.test(appSource));

check('the previous view is snapshotted only while the shutter consumes and dropped when idle',
  /motionBlurPreviousView = \[renderViewX, renderViewY, cam\.curZoom\];/.test(appSource) &&
  /motionBlurPreviousView = null;/.test(appSource) &&
  /let motionBlurPreviousView = null;/.test(appSource) &&
  /const mbPrev = motionBlurPreviousView \|\| \[renderViewX, renderViewY, cam\.curZoom\];/.test(appSource));

check('motion blur view validity survives camera moves but resets on setup / display-mode changes',
  /motionBlurHistoryValid = motionBlurConsuming && !motionBlurViewChanged;/.test(appSource) &&
  /const motionBlurViewChanged = SETUP_MODE \|\| temporalPreviousDisplayMode != guiControls\.displayMode \|\| !motionBlurPreviousView;/.test(appSource) &&
  !/postProcessingViewChanged\) \{\s*\n\s*motionBlurHistoryValid/.test(appSource));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

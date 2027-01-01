// Verification harness for the hyperbolt positive lightning variant.
//
// Spec (2026-11-18): 720,000 K; a nominal 80 terrawatts and 120 gigaamps
// (both figures fictional - the current and amps are not modelled); 0.3 s
// lifetime; camera shake intensity 450 / duration 31.25 s (2.5x the previous
// 12.5 s, with inverse-scaled decay); half as rare as an
// ordinary superbolt (0.072 * 0.5 = 0.036). A hyperbolt is superbolt-class:
// every consumer that only checks integer meta.w >= 0.5 treats it as a
// superbolt; the 1.5 threshold separates the two classes.
//
// Usage: node tests/check-hyperbolt.js

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const appSource = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const locationShader = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'lightningLocationShader.frag'), 'utf8');
const displayShader = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'realisticDisplayShader.frag'), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'lightningRenderStateShader.frag'), 'utf8');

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

/* ------------------------------------------- GLSL math port (same as superbolt suite) */

const f32 = Math.fround;
const dv = new DataView(new ArrayBuffer(4));
const floatBitsToUint = (f) => { dv.setFloat32(0, f32(f), true); return dv.getUint32(0, true); };
const uintBitsToFloat = (u) => { dv.setUint32(0, u >>> 0, true); return dv.getFloat32(0, true); };

function hashU(x) {
  x = (x + (x << 10)) >>> 0;
  x = (x ^ (x >>> 6)) >>> 0;
  x = (x + (x << 3)) >>> 0;
  x = (x ^ (x >>> 11)) >>> 0;
  x = (x + (x << 15)) >>> 0;
  return x >>> 0;
}

function random2d(x, y) {
  let h = hashU((floatBitsToUint(x) + hashU(floatBitsToUint(y))) >>> 0);
  h = ((h & 0x007fffff) | 0x3f800000) >>> 0;
  const r2 = uintBitsToFloat(h);
  return r2 - Math.floor(r2);
}

const fract = (x) => x - Math.floor(x);

/* ------------------------------------------------------------- display path */

check('hyperbolt is an external positive CG class selected by integer meta.w >= 1.5',
  /bool isHyperbolt = isExternalPositive && lightningMeta\.w >= 1\.5;/.test(displayShader) &&
  /bool isSuperbolt = isExternalPositive && lightningMeta\.w >= 0\.5;/.test(displayShader));

check('hyperbolt takes its own channel colour',
  /upstreamLightningColor,\s*lightningTime\)/.test(displayShader) && /lightningBoltLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/.test(displayShader));

check('hyperbolt is 30x brighter (2.5x a superbolt) and lives 0.3 s instead of 2.924',
  /const float hyperboltBrightnessMult = 30\.0;/.test(displayShader) &&
  /const float hyperboltDurationShorten = 2\.624;/.test(displayShader) &&
  Math.abs(2.924 - 2.624 - 0.3) < 1e-9 &&
  /float strokeBrightnessMult = isHyperbolt \? hyperboltBrightnessMult : superboltBrightnessMult;/.test(displayShader) &&
  /float strokeDurationShorten = isHyperbolt \? hyperboltDurationShorten : superboltDurationShorten;/.test(displayShader));

check('hyperbolt uses the shared superbolt-class gate with the shorter window',
  /if \(isSuperbolt && lightningTime >= repeatPeriod \* flickers \+ \(2\.924 - strokeDurationShorten\)\)/.test(displayShader));


check('captured-rod surge honours the 0.3 s hyperbolt window and 30x gain',
  /bool rodStrikeIsHyperbolt = strikeMeta\.w >= 1\.5;/.test(displayShader) &&
  /float rodEndWindow = rodStrikeIsHyperbolt \? 0\.3 : 2\.824;/.test(displayShader) &&
  /float rodBrightnessMult = rodStrikeIsHyperbolt \? 30\.0 : 12\.0;/.test(displayShader));

/* ------------------------------------------------------------- spawn logic */

check('hyperbolt spawn is a nested halved roll on the external positive CG path',
  /bool isHyperboltExt = isSuperboltExt &&/.test(locationShader) &&
  /random2d\(vec2\(originX \* 97\.7 \+ incoming\.y \* 53\.3, iterNum \* 1\.29\)\) < 0\.5;/.test(locationShader));

check('external positive CG encodes hyperbolt as integer meta.w = 2 (superbolt stays 1)',
  /vec4\(originX, 1\.0, 0\.0, isHyperboltExt \? 2\.0 : \(isSuperboltExt \? 1\.0 : 0\.0\)\)/.test(locationShader));

{
  let extTotal = 0, hyperbolts = 0, superboltsOnly = 0;
  for (let i = 0; i < 100000; i++) {
    const ox = fract(0.11 + i * 0.01731);
    const oy = 0.22 + ((i * 0.031) % 0.45);
    const iter = 400 + i;
    const isExt = random2d(ox * 31.7 + oy * 59.3, iter * 0.73) < 0.18;
    // The shader only reaches the hyperbolt roll inside the external-positive-CG
    // branch; anywhere else the nested roll is never evaluated.
    if (!isExt) continue;
    extTotal++;
    if (random2d(ox * 89.3 + oy * 47.1, iter * 1.13) < 0.072) {
      if (random2d(ox * 97.7 + oy * 53.3, iter * 1.29) < 0.5) hyperbolts++;
      else superboltsOnly++;
    }
  }
  const rate = hyperbolts / extTotal;
  const classRate = (hyperbolts + superboltsOnly) / extTotal;
  check('hyperbolt share is approximately 3.6% of external CG, superbolt-class unchanged at ~7.2%',
    rate >= 0.030 && rate <= 0.042 && classRate >= 0.064 && classRate <= 0.080,
    (rate * 100).toFixed(2) + '% hyperbolt, ' + (classRate * 100).toFixed(2) + '% superbolt-class, of ' + extTotal);
}

check('artificial Hyperbolt variant (index 12, 720,000 K positive CG) dispatches to meta.w = 2 and rod capture',
  /variant > 11\.5 && variant < 12\.5/.test(locationShader) &&
  /integer meta\.w = 2 hyperbolt flag/.test(locationShader) &&
  appSource.includes("'Hyperbolt' : 'hyperbolt'") &&
  /hyperbolt: 12/.test(appSource));

/* ------------------------------------------------------------- camera shake */

check('hyperbolt camera shake: intensity 450 at 11 Hz, shared 2.5x lifetime (31.25 s), inverse-scaled decay',
  /const SHAKE_DURATION_SCALE = 2\.5;/.test(appSource) &&
  /const HYPERBOLT_SHAKE_HZ = 11\.0;/.test(appSource) &&
  /const HYPERBOLT_SHAKE_DURATION_MS = 12500\.0 \* SHAKE_DURATION_SCALE;/.test(appSource) &&
  /const HYPERBOLT_SHAKE_PEAK_AMP = 0\.450;/.test(appSource) &&
  /const HYPERBOLT_SHAKE_DECAY_PER_SEC = 0\.44 \/ SHAKE_DURATION_SCALE;/.test(appSource));

check('ordinary, superbolt, hyperbolt and Fireworks shakes all use the shared 2.5x duration scale',
  /const ORDINARY_SHAKE_DURATION_SEC = 0\.45 \* SHAKE_DURATION_SCALE;/.test(appSource) &&
  /const SUPERBOLT_SHAKE_DURATION_MS = 650\.0 \* SHAKE_DURATION_SCALE;/.test(appSource) &&
  /const HYPERBOLT_SHAKE_DURATION_MS = 12500\.0 \* SHAKE_DURATION_SCALE;/.test(appSource) &&
  /const FIREWORK_SHAKE_DURATION_SEC = 0\.32 \* SHAKE_DURATION_SCALE;/.test(appSource) &&
  /elapsedSec >= ORDINARY_SHAKE_DURATION_SEC/.test(appSource) &&
  /elapsedSec \* 1000\.0 >= SUPERBOLT_SHAKE_DURATION_MS/.test(appSource) &&
  /elapsedSec \* 1000\.0 >= HYPERBOLT_SHAKE_DURATION_MS/.test(appSource) &&
  /elapsedSec >= FIREWORK_SHAKE_DURATION_SEC/.test(appSource));

check('camera shake has a master toggle in the Camera folder (default on, checked before any shake math)',
  /cameraShakeEnabled : true,/.test(appSource) &&
  /cameraFolder\.add\(guiControls, 'cameraShakeEnabled'\)\.name\('Camera Shake'\);/.test(appSource) &&
  !/display_folder\.add\(guiControls, 'cameraShakeEnabled'/.test(appSource) &&
  /if \(!guiControls \|\| guiControls\.cameraShakeEnabled === false\) \{/.test(appSource));

check('hyperbolt shake is triggered from the readback (even when sound is off) and never stacked on the superbolt shake',
  /if \(strikeClass >= 1\.5\) \{/.test(appSource) &&
  /triggerHyperboltCameraShake\(\); \/\/ hyperbolt alone, not stacked on the superbolt shake/.test(appSource) &&
  /const shakeOffset = getLightningShakeOffset\(performance\.now\(\)\);/.test(appSource));

check('hyperbolt thunder is louder still (2.5x), superbolt unchanged at 1.5x',
  /const strikeSoundMult = strikeClassMetaW >= 1\.5 \? 2\.5 : \(isSuperbolt \? 1\.5 : 1\.0\);/.test(appSource));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

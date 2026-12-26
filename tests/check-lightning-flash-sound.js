'use strict';

// The flash effect is generated once, not fetched or decoded from a strike.
// Execute the real buffer generator with a small Web Audio fake to catch
// non-finite samples and clicks at the buffer boundary.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const generatorStart = app.indexOf('    #createFlashCrackleBuffer()');
const generatorEnd = app.indexOf('    soundLightningFlash(', generatorStart);
assert(generatorStart >= 0 && generatorEnd > generatorStart, 'flash buffer generator must exist');
const generatorMethod = app.slice(generatorStart, generatorEnd).trim();
assert(!/decodeAudioData|fetch\(|loadSound\(/.test(generatorMethod),
  'generating the flash buffer must not perform audio I/O');

const generatorFunction = new Function(
  'return function ' + generatorMethod.replace('#createFlashCrackleBuffer()', 'createFlashCrackleBuffer()')
)();
let allocations = 0;
const audioCtx = {
  sampleRate: 48000,
  createBuffer(channels, length, sampleRate) {
    allocations++;
    assert.strictEqual(channels, 1);
    assert.strictEqual(sampleRate, 48000);
    const samples = new Float32Array(length);
    return {
      length,
      getChannelData(channel) {
        assert.strictEqual(channel, 0);
        return samples;
      }
    };
  }
};
const buffer = generatorFunction.call({audioCtx});
assert(buffer && allocations === 1, 'the buffer is allocated exactly once');
assert.strictEqual(buffer.length, 48000 * 0.18);
const samples = buffer.getChannelData(0);
assert(samples.every(Number.isFinite), 'every generated sample must be finite');
assert(samples.some(sample => Math.abs(sample) > 0.01), 'the crackle must contain audible transients');
assert.strictEqual(samples[0], 0, 'the fade-in must avoid an onset click');
assert(samples[samples.length - 1] === 0, 'the fade-out must end at zero');

const intensityStart = app.indexOf('  function manualFlashSoundIntensity(');
const intensityEnd = app.indexOf('\n  function mouseDownEvent', intensityStart);
assert(intensityStart >= 0 && intensityEnd > intensityStart);
const intensityFunction = new Function(
  'return ' + app.slice(intensityStart, intensityEnd).trim()
)();
assert(Math.abs(intensityFunction({variant : 'ordinary_cg'}) - 2.8 * 2.8) < 1e-9,
  'manual immediate audio must retain the old squared-intensity gain');
assert.strictEqual(intensityFunction({variant : 'lightning_generator'}), 0.9,
  'the generator must retain its muffled fixed gain');

const flashStart = app.indexOf('    soundLightningFlash(');
const flashEnd = app.indexOf('    soundThunder(', flashStart);
assert(flashStart >= 0 && flashEnd > flashStart, 'flash sound method must exist');
const flashMethod = app.slice(flashStart, flashEnd);
assert(/playOnce\(this\.#flashCrackleBuffer, gain, leftRightBalance, 0\)/.test(flashMethod),
  'the flash transient must start immediately, without the thunder delay');
assert(!/decodeAudioData|fetch\(|loadSound\(|soundDelay/.test(flashMethod),
  'the flash path must not decode or wait for acoustic thunder');
assert(app.includes('this.#flashCrackleBuffer = this.#createFlashCrackleBuffer();'),
  'the buffer must be prepared with the sound system, not on the strike frame');
assert((app.match(/soundSystem\.soundLightningFlash\?\./g) || []).length >= 2,
  'both manual and natural strike paths must use the flash sound');
const manualSubmissionStart = app.indexOf('              if (manualStrike) {');
const immediateFlashStart = app.indexOf('soundSystem.soundLightningFlash?.(manualStrike.x, manualStrike.y', manualSubmissionStart);
const manualReadbackStart = app.indexOf('manualLightningReadback.request(', manualSubmissionStart);
assert(manualSubmissionStart >= 0 && immediateFlashStart > manualSubmissionStart &&
       manualReadbackStart > immediateFlashStart,
  'manual crackle must start when the slot pass submits the strike, before readback');
assert(/playedManualFlashStrikes\.has\(manualStrike\)/.test(app) &&
       /playedManualFlashStrikes\.add\(manualStrike\)/.test(app),
  'a retried manual readback must not play the crackle twice');
const acknowledgementStart = app.indexOf('  function acknowledgeManualLightning(');
const acknowledgementEnd = app.indexOf('\n  function hashShakeStep', acknowledgementStart);
assert(acknowledgementStart >= 0 && acknowledgementEnd > acknowledgementStart);
assert(!/soundLightningFlash/.test(app.slice(acknowledgementStart, acknowledgementEnd)),
  'the fenced acknowledgement must retain thunder without a second crackle');
const periodicSoundStart = app.indexOf('          if (completedLightning.sound && guiControls.sound) {');
const periodicSoundEnd = app.indexOf('        } else if (!guiControls.sound', periodicSoundStart);
assert(periodicSoundStart >= 0 && periodicSoundEnd > periodicSoundStart);
assert(/metaZ < -0\.5 \|\| metaZ >= 10\.0/.test(app.slice(periodicSoundStart, periodicSoundEnd)),
  'the periodic sound consumer must not replay artificial manual slots');

console.log('Lightning flash audio buffer and immediate non-decoding path checks passed');

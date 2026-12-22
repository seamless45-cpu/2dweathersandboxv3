'use strict';
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('        const lightningReadbackTick =');
const end = app.indexOf("        gpuProfiler.cpuBegin('station readback poll');", start);
assert(start >= 0 && end > start);
const code = app.slice(start, end) + '\nresult = {lightningSoundDue, superboltCheckDue, rodCaptureCheckDue, lastSuperboltShakeIteration, lastHyperboltShakeIteration};';
function schedule(sound, cameraShakeEnabled, rods, enablePrecipitation = true) {
  const context = {guiControls: {sound, cameraShakeEnabled, enablePrecipitation}, iterNum: 100,
    manualLightningActiveUntil: -1, SETUP_MODE: false, lastSuperboltCheckIteration: 0, lastRodCaptureCheckIteration: 0,
    lastSuperboltShakeIteration: 1, lastHyperboltShakeIteration: 1,
    superboltCheckFrame: 0, rodCaptureFrame: 0, lightningRods: Array(rods).fill({})};
  vm.runInNewContext(code, context);
  return context.result;
}
let quiet = schedule(false, false, 0);
assert(!quiet.lightningSoundDue && !quiet.superboltCheckDue && !quiet.rodCaptureCheckDue);
assert.equal(quiet.lastSuperboltShakeIteration, 100);
assert.equal(quiet.lastHyperboltShakeIteration, 100);
assert(schedule(true, false, 0).lightningSoundDue);
assert(schedule(false, true, 0).superboltCheckDue);
assert(schedule(false, false, 1).rodCaptureCheckDue);
assert(!schedule(true, true, 1, false).superboltCheckDue);
assert.match(app, /acknowledgeManualLightning\(manualLightningReadback\.poll\(\)\)/);
console.log('Lightning readback skips absent consumers while retaining sound, shake, rod and manual paths.');

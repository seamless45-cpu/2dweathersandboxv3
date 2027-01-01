const fs = require('fs');
const assert = require('assert');
const vm = require('vm');

const app = fs.readFileSync('app.js', 'utf8');
const display = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');

const starts = [];
class FakeAudioContext {
  constructor() {
    this.sampleRate = 44100;
    this.currentTime = 0;
    this.state = 'running';
    this.destination = { name: 'destination' };
  }
  createBuffer(channels, length, sampleRate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { length, sampleRate, getChannelData: channel => data[channel] };
  }
  createBufferSource() {
    return {
      buffer: null,
      loop: false,
      connect(node) { return node; },
      start(delay) { starts.push({ buffer: this.buffer, delay }); }
    };
  }
  createGain() {
    return { gain: { value: 0 }, connect(node) { return node; } };
  }
  createStereoPanner() {
    return { pan: { value: 0 }, connect(node) { return node; } };
  }
}

const sandbox = {
  window: { AudioContext: FakeAudioContext },
  JetEngineSound: class { mute() {} },
  guiControls: { sound: true },
  cam: { curXpos: 0, curZoom: 1 },
  cellHeight: 40,
  sim_res_x: 600,
  sim_res_y: 100,
  clamp: (value, min, max) => Math.min(Math.max(value, min), max),
  setTimeout: () => 0,
  console,
  Math,
  Number,
  Promise,
  Map,
  Set,
  WeakMap,
  Float32Array,
  Array,
  Object
};
vm.createContext(sandbox);
const start = app.indexOf('  class SoundSystem');
const end = app.indexOf('\n  // AIRPLANE', start);
assert(start > 0 && end > start, 'SoundSystem class must be findable');
vm.runInContext(app.slice(start, end) + '\nthis.SoundSystem = SoundSystem;', sandbox);
const sound = new sandbox.SoundSystem();

sound.soundFireworkLaunch(0.5, 1.2, 12);
sound.soundFireworkBurst(0.51, 1.3, 12);
assert.strictEqual(starts.length, 2, 'launch and burst must each play one cue');
assert.notStrictEqual(starts[0].buffer, starts[1].buffer, 'launch and burst need distinct cues');
for (const { buffer, delay } of starts) {
  assert(buffer && Number.isFinite(delay), 'cue must have a buffer and schedule time');
  const samples = buffer.getChannelData(0);
  assert(samples.length > 1000, 'cue must contain a real waveform');
  assert(samples.every(Number.isFinite), 'cue samples must be finite');
  assert(samples[0] === 0 && samples[samples.length - 1] === 0, 'cue edges must be click-free');
  assert(samples.some(sample => sample !== 0), 'cue must not be silent');
}

sandbox.guiControls.sound = false;
sound.soundFireworkLaunch(0.5, 1.2, 12);
sound.soundFireworkBurst(0.51, 1.3, 12);
assert.strictEqual(starts.length, 2, 'the Sound setting must gate Fireworks audio');

assert(display.includes('float innerShell'), 'the reworked burst must have an inner shell');
assert(display.includes('float launchFlash'), 'the reworked rocket must have a launch flash');
assert(display.includes('gravityDrop'), 'the reworked burst must include gravity droop');
assert(app.includes('soundSystem.soundFireworkLaunch?.(event.x, event.y, intensity)'),
  'launch must trigger its sound once');
assert(app.includes('soundSystem.soundFireworkBurst?.(event.burstX, event.burstY, event.intensity)'),
  'burst must trigger its sound with the burst event');

console.log('Fireworks launch/burst synthesis, spatial playback, sound gating, and shader layers passed');

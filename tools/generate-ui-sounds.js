#!/usr/bin/env node
/*
 * Synthesizes the interface sound set into resources/sounds/ui/.
 *
 * The cues are pure math (16-bit PCM, 44.1 kHz mono) rendered offline so the
 * app ships deterministic "recorded" media instead of oscillator graphs. They
 * are deliberately written in the register of classic Windows desktop UI
 * sounds (a glassy click, a doorbell chime, a toggle latch, a slider pip and a
 * low "critical stop" thud) — they are original synthesizations, not recordings
 * of any Microsoft assets, and the theme check forbids Web Audio at runtime.
 *
 * Usage:  node tools/generate-ui-sounds.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SAMPLE_RATE = 44100;
const OUT_DIR = path.join(__dirname, '..', 'resources', 'sounds', 'ui');

const TAU = Math.PI * 2;
const fract = x => x - Math.floor(x);
// Deterministic hash noise in [-1, 1].
const noise = i => fract(Math.sin(i * 127.1 + 311.7) * 43758.5453) * 2 - 1;
const clampSoft = x => Math.tanh(x);
const expDecay = (t, tau) => Math.exp(-t / tau);
const attack = (t, ms) => Math.min(1, t / (ms / 1000));

function render(durationSeconds, sampleFn) {
  const length = Math.floor(durationSeconds * SAMPLE_RATE);
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i++) samples[i] = sampleFn(i / SAMPLE_RATE, i);
  // 2 ms edge fades avoid start/stop clicks.
  const fade = Math.floor(SAMPLE_RATE * 0.002);
  for (let i = 0; i < fade; i++) {
    const k = i / fade;
    samples[i] *= k;
    samples[length - 1 - i] *= k;
  }
  // Peak-normalize to 0.89 to leave headroom for older amps.
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const gain = peak > 0 ? 0.89 / peak : 1;
  const pcm = Buffer.alloc(length * 2);
  for (let i = 0; i < length; i++) {
    const v = Math.max(-1, Math.min(1, clampSoft(samples[i] * gain)));
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return pcm;
}

function writeWav(name, pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);         // PCM chunk size
  header.writeUInt16LE(1, 20);          // PCM format
  header.writeUInt16LE(1, 22);          // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);          // block align
  header.writeUInt16LE(16, 34);         // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, Buffer.concat([header, pcm]));
  console.log('wrote', path.relative(process.cwd(), file), `(${(pcm.length / 2 / SAMPLE_RATE * 1000).toFixed(0)} ms)`);
}

const SOUNDS = {
  // Glassy button tap: a 4 ms contact transient plus a short 1050 Hz body.
  'activate.wav': render(0.09, (t, i) => {
    const env = attack(t, 2) * expDecay(t, 0.028);
    const body = Math.sin(TAU * 1050 * t) * 0.55 + Math.sin(TAU * 2100 * t) * 0.18;
    const transient = t < 0.005 ? noise(i) * (1 - t / 0.005) * 0.32 : 0;
    return body * env + transient;
  }),
  // Toggle latch: a low pluck, then a higher resolving ping.
  'toggle.wav': render(0.15, (t, i) => {
    if (t < 0.008) return noise(i) * expDecay(t, 0.003) * 0.4; // latch contact
    const pluck = t < 0.05 ? Math.tanh(Math.sin(TAU * 620 * t) * 3) * expDecay(t, 0.016) * 0.34 : 0;
    const ping = t > 0.035 ? Math.sin(TAU * 1180 * (t - 0.035)) * attack(t - 0.035, 2) * expDecay(t - 0.035, 0.038) * 0.4 : 0;
    return pluck + ping;
  }),
  // Slider pip: a quiet 1.6 kHz marker, barely there.
  'slider.wav': render(0.035, (t, i) => {
    const env = attack(t, 2) * expDecay(t, 0.008);
    return Math.sin(TAU * 1600 * t) * 0.45 * env + (t < 0.003 ? noise(i) * 0.1 : 0);
  }),
  // Critical Stop thud: a low detuned pair, soft and final.
  'denial.wav': render(0.3, t => {
    const voice = (start, end, freq, detune) => (t >= start && t < end)
      ? Math.tanh(Math.sin(TAU * freq * t) * 2.6 + Math.sin(TAU * detune * t) * 1.7) *
        attack(t - start, 4) * expDecay(t - start, (end - start) * 0.66) * 0.4
      : 0;
    return voice(0.0, 0.105, 196, 155.5) + voice(0.115, 0.3, 155.6, 123.5);
  }),
  // Notification chime: one soft doorbell bell (fundamental + inharmonic partials).
  'confirm.wav': render(0.85, t => {
    const env = attack(t, 4) * expDecay(t, 0.32);
    const bell = Math.sin(TAU * 880 * t) * 0.42
      + Math.sin(TAU * 880 * 2.01 * t) * 0.19 * Math.exp(-t / 0.22)
      + Math.sin(TAU * 880 * 2.76 * t) * 0.08 * Math.exp(-t / 0.12)
      + Math.sin(TAU * 880 * 5.41 * t) * 0.03 * Math.exp(-t / 0.07);
    const shimmer = t > 0.06 ? Math.sin(TAU * 1760 * (t - 0.06)) * expDecay(t - 0.06, 0.09) * 0.06 : 0;
    return bell * env + shimmer;
  })
};

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const [name, pcm] of Object.entries(SOUNDS)) writeWav(name, pcm);

#!/usr/bin/env node
'use strict';
/*
 * Synthesizes the original Windows-7-flavored UI cue set shipped in
 * resources/sounds/ui/. Everything here is generated from scratch with
 * plain floating-point math (RIFF/PCM16 WAV, mono 44.1 kHz) — no
 * Microsoft or third-party audio bytes are read, linked or included, and
 * no runtime Web Audio oscillators are used in the app (the player just
 * plays these files). The results are "in the style of" the Windows 7
 * default scheme (soft mallet/bell timbres, gentle attacks, warm
 * intervals) as an original work, not reproductions of the Microsoft
 * recordings.
 *
 * Usage: node tools/synthesize-ui-sounds.js   (rewrites the eight WAVs)
 */
const fs = require('fs');
const path = require('path');

const RATE = 44100;
const outDir = path.join(__dirname, '..', 'resources', 'sounds', 'ui');

/* ---------- tiny synth helpers ---------- */

function midiToFreq(m) { return 440.0 * Math.pow(2, (m - 69) / 12); }

// Raised-cosine fade at the start and end of a cue.
function fadeEdges(samples, fadeInSeconds, fadeOutSeconds) {
  const fadeIn = Math.min(samples.length, Math.floor(fadeInSeconds * RATE));
  const fadeOut = Math.min(samples.length, Math.floor(fadeOutSeconds * RATE));
  for (let i = 0; i < fadeIn; i++) {
    const u = i / fadeIn;
    samples[i] *= 0.5 - 0.5 * Math.cos(Math.PI * u);
  }
  for (let i = 0; i < fadeOut; i++) {
    const idx = samples.length - 1 - i;
    const u = i / fadeOut;
    samples[idx] *= 0.5 - 0.5 * Math.cos(Math.PI * u);
  }
}

// One-pole lowpass over a sample array (in place).
function lowpass(samples, cutoff) {
  const dt = 1 / RATE;
  const rc = 1 / (2 * Math.PI * cutoff);
  const alpha = dt / (rc + dt);
  let acc = 0;
  for (let i = 0; i < samples.length; i++) {
    acc += alpha * (samples[i] - acc);
    samples[i] = acc;
  }
}

// ADSR-ish envelope: instant attack handled by caller gain ramp; this is
// attack + exponential decay to silence.
function env(t, attack, decay) {
  if (t < 0) return 0;
  if (t < attack) return attack === 0 ? 1 : t / attack;
  return Math.exp(-(t - attack) / decay);
}

// Bell/mallet partial stack. ratios/gains pair up; decay is the 1/e time of
// the fundamental.
function bell(t, freq, opts) {
  const attack = opts.attack ?? 0.004;
  const decay = opts.decay ?? 0.5;
  const ratios = opts.ratios ?? [1, 2.01, 2.74, 3.76, 5.40];
  const gains = opts.gains ?? [1.0, 0.55, 0.32, 0.18, 0.08];
  let s = 0;
  for (let i = 0; i < ratios.length; i++) {
    const partialDecay = decay / (1 + i * 1.6);
    s += gains[i] * Math.sin(2 * Math.PI * freq * ratios[i] * t) * env(t, attack, partialDecay);
  }
  return s;
}

// Sine partial (for pads/swells).
function pad(t, freq, attack, decay) {
  return Math.sin(2 * Math.PI * freq * t) * env(t, attack, decay);
}

// Pure sine with a frequency ramp (for minimize/restore whooshes) plus a
// soft chorus detune so it does not sound like a test tone.
function whoosh(t, f0, f1, dur) {
  const u = Math.min(Math.max(t / dur, 0), 1);
  const freq = f0 * Math.pow(f1 / f0, u); // exponential sweep, like a pitch glide
  const amp = Math.sin(Math.PI * u);      // swell then fall
  return (Math.sin(2 * Math.PI * freq * t) * 0.75 + Math.sin(2 * Math.PI * (freq * 1.007) * t) * 0.25) * amp;
}

// Deterministic pseudo-noise for the click transients (xorshift).
function noiseSource() {
  let s = 0x9e3779b9 >>> 0;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

/* ---------- PCM16 WAV writer ---------- */

function writeWav(name, renderSeconds, fn, opts) {
  const n = Math.floor(renderSeconds * RATE);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    samples[i] = fn(t);
  }
  if (!opts || opts.lowpass !== false) lowpass(samples, (opts && opts.lowpassHz) || 16000);
  // Raised-cosine edges: every cue starts and ends at exactly zero. Without
  // these, a cue whose body stops on a non-zero sample (they all do) puts a
  // click at the boundary on every single play — the audible "glitch" on
  // every UI sound. ~3 ms in, ~40 ms out is inaudible as a fade but removes
  // the discontinuity entirely.
  fadeEdges(samples, 0.003, 0.040);
  // Normalize to a safe peak so nothing clips and nothing is inaudible.
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(samples[i]));
  const target = 0.80;
  const gain = peak > 0 ? target / peak : 1;
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] * gain));
    pcm[i] = Math.round(v * 32767);
  }
  const dataSize = pcm.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);      // PCM chunk size
  buf.writeUInt16LE(1, 20);       // PCM format
  buf.writeUInt16LE(1, 22);       // mono
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  Buffer.from(pcm.buffer).copy(buf, 44);
  fs.writeFileSync(path.join(outDir, name), buf);
  console.log('wrote', name, '(' + (buf.length / 1024).toFixed(1) + ' KB)');
}

/* ---------- the cue set ----------
 * Each cue is an original mini-composition in the spirit of the Windows 7
 * default scheme: soft mallet/bell timbres, perfect-fifth and major-third
 * spacing, gentle attacks, and a long airy tail. |
 */

// Windows Logon / Startup analog: a slow-blooming mallet chord that
// ascends and opens like a sky filling with light. ~4.4 s.
writeWav('startup.wav', 3.6, t => (
  pad(t, midiToFreq(41), 0.55, 2.6) * 0.55 +          // F2 pad, slow swell
  pad(t, midiToFreq(48), 0.55, 2.6) * 0.45 +          // C3 pad
  bell(t, midiToFreq(53), { attack: 0.006, decay: 1.15 }) * 0.9 +  // F3
  bell(t - 0.09, midiToFreq(60), { attack: 0.006, decay: 1.3 }) * 0.8 +   // C4
  bell(t - 0.18, midiToFreq(65), { attack: 0.006, decay: 1.5 }) * 0.75 +  // F4
  bell(t - 0.27, midiToFreq(69), { attack: 0.006, decay: 1.6 }) * 0.6 +   // A4
  bell(t - 0.42, midiToFreq(76), { attack: 0.008, decay: 1.9, gains: [1, 0.4, 0.22, 0.1, 0.05] }) * 0.45 // E5 shimmer
));

// Navigation Start analog: a soft affirmative "dub" for command links and
// folder accordions. ~0.24 s.
const navNoise = noiseSource();
writeWav('navigation.wav', 0.24, t => {
  const sweep = Math.sin(2 * Math.PI * (1500 + 900 * (t / 0.12)) * t);
  const body = sweep * env(t, 0.003, 0.055) * 0.8;
  const click = t < 0.012 ? navNoise() * Math.pow(1 - t / 0.012, 2) * 0.35 : 0;
  return body + click;
}, { lowpassHz: 5200 });

// Notify analog: two warm bells a minor third apart-resolving-up —
// the balloon/confirmation chime. ~1.1 s.
writeWav('notify.wav', 1.15, t => (
  bell(t, midiToFreq(76), { attack: 0.004, decay: 0.42 }) * 0.85 +      // E5
  bell(t - 0.14, midiToFreq(81), { attack: 0.004, decay: 0.52 }) * 0.7   // A5
));

// Switch/toggle click: one crisp mechanical "tock" with a tiny resonant
// tail. ~0.1 s.
const togNoise = noiseSource();
writeWav('toggle.wav', 0.10, t => {
  const click = t < 0.006 ? togNoise() * Math.pow(1 - t / 0.006, 2) * 0.9 : 0;
  const ring = Math.sin(2 * Math.PI * 1180 * t) * env(t, 0.002, 0.022) * 0.55;
  return click + ring;
}, { lowpassHz: 6500 });

// Slider tick: a faint 2.6 kHz tick, throttled by the app to 120 ms. ~0.05 s.
writeWav('slider.wav', 0.05, t =>
  Math.sin(2 * Math.PI * 2620 * t) * env(t, 0.0015, 0.016) * 0.6
, { lowpassHz: 8000 });

// Critical Stop analog: two low mallets a semitone apart — a firm, soft
// "ba-dump". Used for denied/blocked actions. ~0.95 s.
writeWav('critical-stop.wav', 0.95, t => (
  bell(t, midiToFreq(45), { attack: 0.004, decay: 0.5, gains: [1, 0.5, 0.28, 0.12, 0.05] }) * 0.9 +  // A2
  bell(t - 0.17, midiToFreq(46), { attack: 0.004, decay: 0.55, gains: [1, 0.5, 0.28, 0.12, 0.05] }) * 0.85 // Bb2
));

// Minimize: a downward glide — the window folding itself into the taskbar. ~0.34 s.
writeWav('minimize.wav', 0.34, t => whoosh(t, 640, 195, 0.30) * 0.8, { lowpassHz: 3200 });

// Restore: the upward mirror of minimize. ~0.34 s.
writeWav('restore.wav', 0.34, t => whoosh(t, 195, 640, 0.30) * 0.8, { lowpassHz: 3200 });

console.log('done — 8 original Windows-7-flavored cues in resources/sounds/ui/');

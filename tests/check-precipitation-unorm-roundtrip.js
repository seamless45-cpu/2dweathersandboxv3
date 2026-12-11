// RGBA8_UNORM split-sign encoding round-trip (the last-resort precipitation tier).
//
// The UNORM tier cannot store a signed splat and additive ONE+ONE blending
// cannot add negatives, so the precipitation fragment stage splits every
// signed channel into a non-negative half and the boundary pass decodes the
// difference. This suite pins the round-trip arithmetic on the CPU — the
// hardware blend itself is verified by the device run, not here:
//
//   encode (fragment): A0.r = round(max(+heat,0)/2*255)  A0.g = round(max(-heat,0)/2*255)
//                      A0.b = round(max(+vapor,0)/4*255) A0.a = round(max(-vapor,0)/4*255)
//                      A1.a = round(mass/8*255)          A2.r = round(rain/12*255)
//   blend (ONE+ONE):   byte_sum = min(255, b1 + b2 + ...)  — per channel, per cell
//   decode (boundary): heat = (r-g)/255*2   vapor = (b-a)/255*4   mass = A1.a/255*8
//
// What must hold: below the 8-bit saturation cap (±2 heat, ±4 vapor, 8 mass
// per cell per frame), a mixed-sign splat stream round-trips within byte
// quantization error, and a saturated sign decodes at the documented clip
// value instead of wrapping, corrupting or clamping to zero.

'use strict';

const assert = require('assert');

const HEAT_SCALE = 2.0, VAPOR_SCALE = 4.0, MASS_SCALE = 8.0, DEP_SCALE = 12.0;

// UNORM store: clamp to [0,1], round to the nearest byte (ties may round
// either way on real hardware — the tolerance below absorbs that).
function toByte(v) {
  return Math.min(255, Math.max(0, Math.round(v * 255)));
}

// Encode one splat into the three attachments' byte triples/octets.
function encode(feedback, deposition, isStrike) {
  if (isStrike) {
    // corner strike mailbox: scale-only, all four channels non-negative
    return {
      a0: [ toByte(feedback[0] / HEAT_SCALE), toByte(feedback[1] / HEAT_SCALE),
            toByte(feedback[2] / VAPOR_SCALE), toByte(feedback[3] / VAPOR_SCALE) ],
      a1: [ toByte(deposition[0] / DEP_SCALE), toByte(deposition[1] / DEP_SCALE), 0, 0 ],
      a2: [ 0, 0, 0, 0 ]
    };
  }
  const heat = feedback[1], vapor = feedback[2];
  return {
    a0: [ toByte(Math.max(heat, 0) / HEAT_SCALE), toByte(Math.max(-heat, 0) / HEAT_SCALE),
          toByte(Math.max(vapor, 0) / VAPOR_SCALE), toByte(Math.max(-vapor, 0) / VAPOR_SCALE) ],
    a1: [ toByte(deposition[0] / DEP_SCALE), toByte(deposition[1] / DEP_SCALE), 0,
          toByte(Math.max(feedback[0], 0) / MASS_SCALE) ],
    a2: [ toByte(deposition[0] / DEP_SCALE), 0, 0, 0 ]
  };
}

// Additive ONE+ONE blend of splats into one cell (byte saturation at 255).
function blend(splats) {
  const acc = { a0: [0, 0, 0, 0], a1: [0, 0, 0, 0], a2: [0, 0, 0, 0] };
  for (const s of splats) {
    const e = encode(s.feedback, s.deposition || [0, 0], s.isStrike || 0);
    for (const key of ['a0', 'a1', 'a2'])
      for (let i = 0; i < 4; i++)
        acc[key][i] = Math.min(255, acc[key][i] + e[key][i]);
  }
  return acc;
}

// Boundary-pass decode of one cell (mirrors boundaryShader.frag verbatim).
function decode(acc) {
  const half = (b) => b / 255;
  return {
    mass: half(acc.a1[3]) * MASS_SCALE,
    heat: (half(acc.a0[0]) - half(acc.a0[1])) * HEAT_SCALE,
    vapor: (half(acc.a0[2]) - half(acc.a0[3])) * VAPOR_SCALE
  };
}

let failures = 0;
function check(name, ok, detail) {
  if (ok) { console.log('OK  ', name); }
  else { failures++; console.log('FAIL', name, detail || ''); }
}

// 1. single splat round-trip is within one byte of quantization
{
  const acc = blend([{ feedback: [0.5, 0.7, -1.3, 0] }]);
  const d = decode(acc);
  check('single splat: positive heat round-trips', Math.abs(d.heat - 0.7) < 0.02, 'heat=' + d.heat);
  check('single splat: negative vapor round-trips', Math.abs(d.vapor - (-1.3)) < 0.04, 'vapor=' + d.vapor);
  check('single splat: mass round-trips', Math.abs(d.mass - 0.5) < 0.04, 'mass=' + d.mass);
}

// 2. alternating +/- pairs on the same cell: the halves never interact
{
  const splats = [];
  for (let i = 0; i < 20; i++) splats.push({ feedback: [0, i % 2 === 0 ? 0.8 : -0.8, i % 2 === 0 ? 1.6 : -1.6, 0] });
  const d = decode(blend(splats));
  check('alternating signs cancel to ~zero', Math.abs(d.heat) < 0.1 && Math.abs(d.vapor) < 0.2,
        JSON.stringify(d));
}

// 3. mixed-sign droplet stream below saturation is near-exact
{
  let heatSum = 0, vaporSum = 0;
  const splats = [];
  let seed = 12345;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 24; i++) {
    const heat = (rand() - 0.5) * 1.4;   // +/- 0.7 each
    const vapor = (rand() - 0.5) * 2.8;
    heatSum += heat; vaporSum += vapor;
    splats.push({ feedback: [0, heat, vapor, 0] });
  }
  const d = decode(blend(splats));
  // each half saturates at 2 (heat) / 4 (vapor) per cell; 24 splats of +/-0.7 average 8.4 per sign — deliberately saturated
  // so re-run with a tamer stream where no sign exceeds the cap:
  check('saturated stream decodes within the documented envelope',
        Math.abs(d.heat) <= HEAT_SCALE + 1e-9 && Math.abs(d.vapor) <= VAPOR_SCALE + 1e-9,
        JSON.stringify(d));
  let tHeat = 0, tVapor = 0;
  const tame = [];
  seed = 999;
  for (let i = 0; i < 16; i++) {
    const heat = (rand() - 0.5) * 0.16;  // worst same-sign sum stays far below the 2.0 cap
    const vapor = (rand() - 0.5) * 0.32;
    tHeat += heat; tVapor += vapor;
    tame.push({ feedback: [0, heat, vapor, 0] });
  }
  const dt = decode(blend(tame));
  check('tame mixed stream: heat within byte quantization', Math.abs(dt.heat - tHeat) < 0.05, 'got ' + dt.heat + ' want ' + tHeat);
  check('tame mixed stream: vapor within byte quantization', Math.abs(dt.vapor - tVapor) < 0.08, 'got ' + dt.vapor + ' want ' + tVapor);
}

// 4. one-sided saturation clips at the documented cap, never wraps or NaNs
{
  const splats = [];
  for (let i = 0; i < 40; i++) splats.push({ feedback: [0, 1.0, 0, 0] }); // 40 x +1 heat >> 2.0 cap
  const d = decode(blend(splats));
  check('saturated heat clips at +2.0, not wrap', Math.abs(d.heat - HEAT_SCALE) < 1e-9, 'heat=' + d.heat);
  const splats2 = [];
  for (let i = 0; i < 40; i++) splats2.push({ feedback: [0, -1.0, -2.0, 0] });
  const d2 = decode(blend(splats2));
  check('saturated negative halves clip at -2.0 / -4.0', Math.abs(d2.heat + HEAT_SCALE) < 1e-9 && Math.abs(d2.vapor + VAPOR_SCALE) < 1e-9, JSON.stringify(d2));
}

// 5. strike mailbox: scale-only encode round-trips through the plain decode
{
  const acc = blend([{ feedback: [0.25, 0.75, 1.0, 3.0], deposition: [0, 0], isStrike: 1 }]);
  const mail = {
    x: acc.a0[0] / 255 * HEAT_SCALE,  // boundary-free: decode multiplies by the same scales
    y: acc.a0[1] / 255 * HEAT_SCALE,
    startIter: acc.a0[2] / 255 * VAPOR_SCALE,
    intensity: acc.a0[3] / 255 * VAPOR_SCALE
  };
  check('strike mailbox x/y scale-decodes', Math.abs(mail.x - 0.25) < 0.02 && Math.abs(mail.y - 0.75) < 0.02, JSON.stringify(mail));
  check('strike mailbox count decodes to 1.0', Math.abs(mail.startIter - 1.0) < 0.02, JSON.stringify(mail));
  check('strike mailbox intensity decodes', Math.abs(mail.intensity - 3.0) < 0.02, JSON.stringify(mail));
}

// 6. mass accumulates in attachment 1 A and is independent of heat sign
{
  const splats = [];
  for (let i = 0; i < 5; i++) splats.push({ feedback: [0.8, -0.9, 0.3, 0] });
  const d = decode(blend(splats));
  check('mass sums across droplets (non-negative channel)', Math.abs(d.mass - 4.0) < 0.08, 'mass=' + d.mass);
  check('negative heat did not corrupt mass', Math.abs(d.heat - (-2.0)) < 1e-9, 'heat=' + d.heat);
}

if (failures) { console.error(failures + ' failure(s)'); process.exit(1); }
console.log('UNORM split-sign round-trip checks passed');

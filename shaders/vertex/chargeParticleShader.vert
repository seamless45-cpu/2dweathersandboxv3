#version 300 es
precision highp float;

// Charge particles — the visible charge carriers of the storm.
//
// A fixed pool of GPU particles rides the same transform-feedback machinery as
// the precipitation droplets. Particles germinate inside the supercooled
// mixed-phase layer of a cloud, as either ice crystals (carrier +1, lofted,
// positive charge) or graupel (carrier -1, settling, negative charge) — the
// two populations the non-inductive graupel–ice mechanism separates. Each
// particle charges by the same Takahashi (1978) physics the grid-based
// Complex Charge Separation model uses (physics/chargeSeparationShader.frag):
// the graupel sign follows a liquid-water-dependent reversal temperature, the
// charging rate is the collision power between the two populations, and an
// efficient column separation requires an updraft strong enough to loft the
// crystals. When a carrier's charge reaches the breakdown floor it
// discharges; the discharge is written into a 1x1 additive feedback texel,
// exactly like a freezing droplet writes the precipitation feedback, and the
// strike slot manager (lightningLocationShader.frag) turns it into a
// lightning strike of class 6 — a charge recombination. The intensity written
// there encodes the recombined charge, which is what sets the discharge's
// restroke count (shaders/common.glsl, lightningRepeatCount).
//
// The pool is tiny next to the droplet count, so the whole system costs one
// vertex-shader pass over a few thousand points per iteration. When every
// charge toggle in the Physics folder is off the pass is skipped entirely.

layout(location = 0) in vec2 particlePosition; // clip space, -1..1
layout(location = 1) in float charge;           // signed; 0 == inactive
layout(location = 2) in float carrier;          // 0 inactive, +1 ice crystal, -1 graupel
layout(location = 3) in float age;              // seconds alive
layout(location = 4) in float seed;             // stable per-particle hash seed

out vec2 position_out;
out float charge_out;
out float carrier_out;
out float age_out;
out float seed_out;

// additive 1x1 discharge feedback (see lightningLocationShader.frag)
out vec4 feedback;

uniform sampler2D baseTex;
uniform sampler2D waterTex;

uniform vec2 resolution;
uniform vec2 texelSize;
uniform float dryLapse;

uniform float iterNum;
uniform float simHeightM;
uniform float secondsPerIteration;    // 0.288 s of simulation per iteration
uniform float dischargeEnabled;       // 1.0 => breakdown writes the feedback texel (Physics > Charge Particle Discharge)
uniform float numChargeParticles;    // fixed pool size, used for spawn probability
uniform float velocityToMs;          // raw velocity -> m/s (cellHeight / secondsPerIteration)

vec2 texCoord;
vec4 base;
vec4 water;
float realTemp;
#include "common.glsl"

const float CRYSTAL_FALL_MS = 0.6;    // small ice crystals settle slowly
const float GRAUPEL_FALL_MS = 4.0;    // graupel settles fast through crystals
const float QBREAK = 1.0;             // breakdown floor (normalized charge units)
const float QCAP   = 2.0;             // hard cap: charge beyond this is leaked away
const float ION_TAU_DRY = 8.0;        // ion attachment lifetime in clear air (s)
const float ION_TAU_WET = 150.0;      // ... and inside a dense, shielded cloud (s)
const float LIFETIME_SECONDS = 80.0;  // particles dissipate after this long
const float CLOUD_SPAWN_THRESHOLD = 0.28;
const float SPAWN_CHANCE_MULT = 0.00012;
const float CHARGE_GAIN = 0.55;       // collisionPower -> normalized charge units per iteration

// Linear ramp that never sees unordered edges (unlike smoothstep), mirroring
// physics/chargeSeparationShader.frag's ramp() so the two models agree.
float rampT(float value, float zeroAt, float oneAt)
{
  return clamp((value - zeroAt) / (oneAt - zeroAt), 0.0, 1.0);
}

float gaussianBand(float value, float centre, float width)
{
  float d = (value - centre) / width;
  return exp(-d * d);
}

// Takahashi (1978) reversal temperature, deg C: graupel charges negatively
// below this line and positively above it. More liquid water shifts the
// reversal warmer, so a saturated warm core charges in the inverted regime
// while the colder anvil charges classically. Mirrors the grid model.
float reversalTemperatureC(float liquidWaterContent)
{
  return mix(-20.0, -8.0, clamp((liquidWaterContent - 0.5) / 3.5, 0.0, 1.0));
}

// Only an updraft that can loft the light crystals against the graupel's fall
// speed does electrical work on the column. 0 below 0.2 m/s, saturates at
// 1.25 near 4 m/s; a weak cell still trickles charge but never builds a
// storm's worth of separation work.
float separationEfficiency(float updraftMs)
{
  return clamp((updraftMs - 0.2) / 3.0, 0.0, 1.25);
}

void main()
{
  feedback = vec4(0.0);
  position_out = particlePosition;
  charge_out = charge;
  carrier_out = carrier;
  age_out = age;
  seed_out = seed;
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0); // the single 1x1 feedback texel
  gl_PointSize = 1.0;

  if (carrier == 0.0) {
    /*
     * Inactive: pick a random cell and maybe germinate there. The germination
     * chance is scaled by the cloud field, so the pool fills the storm and
     * stays empty in clear air. Each birth writes one of the two carrier
     * populations the non-inductive mechanism separates: crystals where it is
     * cold and cloudy (lofted), graupel where ice is already falling through
     * a precipitating mixed-phase layer (settles).
     */
    texCoord = vec2(random2d(vec2(seed + 11.13, iterNum * 0.3754)),
                    random2d(vec2(seed + 71.7, iterNum * 0.0732)));
    water = texture(waterTex, texCoord);
    float cloud = water[CLOUD];
    if (cloud <= CLOUD_SPAWN_THRESHOLD)
      return;
    base = texture(baseTex, texCoord);
    if (base[TEMPERATURE] >= 500.0) // walls germinate nothing
      return;
    realTemp = potentialToRealT(base[TEMPERATURE]); // Kelvin
    float tC = realTemp - 273.15;
    // only the supercooled mixed phase charges
    if (tC >= 0.0 || tC <= -38.0)
      return;
    float mixedWeight = gaussianBand(tC, -15.0, 11.0) * rampT(-tC, 0.0, 4.0) * rampT(tC + 38.0, 0.0, 4.0);
    if (mixedWeight <= 0.05)
      return;

    float precip = max(water[PRECIPITATION], 0.0);
    float spawnChance = ((cloud - CLOUD_SPAWN_THRESHOLD) / (numChargeParticles + 10.0))
                      * resolution.x * resolution.y * SPAWN_CHANCE_MULT;
    float nrmRand = fract(pow(cloud * 10.0, 2.0) + seed * 0.6180339887);
    if (spawnChance <= nrmRand)
      return;

    // Crystals nucleate where it is cold and cloudy; graupel where ice is
    // already falling through a precipitating mixed-phase layer. The updraft
    // biases the split: a vigorous column lofts crystals preferentially, so
    // the crystal side of the pool grows with the loft.
    float updraftMs = base[VY] * velocityToMs;
    float loftBias = clamp(updraftMs / 6.0, -0.3, 0.6);
    float crystalWeight = mixedWeight * smoothstep(-6.0, -18.0, tC) * (1.0 + loftBias);
    float graupelWeight = mixedWeight * clamp(precip * 6.0 + 0.20, 0.0, 1.4) * (1.0 - 0.5 * loftBias);
    float carry = crystalWeight - graupelWeight * (0.55 + seed * 0.9);
    float sign = carry >= 0.0 ? 1.0 : -1.0;

    position_out = (texCoord - 0.5) * 2.0;
    charge_out = sign * (0.12 + seed * 0.08);
    carrier_out = sign;
    age_out = 0.0;
    return;
  }

  /* ------------------------- active particle ------------------------- */
  texCoord = vec2(particlePosition.x * 0.5 + 0.5, particlePosition.y * 0.5 + 0.5);
  water = texture(waterTex, texCoord);
  base = texture(baseTex, texCoord);
  realTemp = potentialToRealT(base[TEMPERATURE]);
  float tC = realTemp - 273.15;
  float cloud = max(water[CLOUD], 0.0);
  float precip = max(water[PRECIPITATION], 0.0);

  float carrierSign = carrier_out >= 0.0 ? 1.0 : -1.0;
  // The stored charge is *signed* and authoritative: when the collision
  // regime flips across the reversal line, the accumulator is driven back
  // toward zero first and then re-grows with the new sign, exactly like the
  // grid model's per-cell reservoir. Never just clamp an absolute magnitude.
  float q = charge_out;

  // --- supercooled mixed-phase populations ------------------------------
  float mixedWeight = gaussianBand(tC, -15.0, 11.0) * rampT(-tC, 0.0, 4.0) * rampT(tC + 38.0, 0.0, 4.0);
  float graupelWeight = gaussianBand(tC, -10.0, 15.0) * rampT(-tC, 0.0, 2.0);
  float crystalMass = cloud * mixedWeight;
  float graupelMass = precip * graupelWeight;

  // --- reversal temperature (Takahashi) ----------------------------------
  // Graupel sign follows the regime, not the birth sign: above reversal
  // (wet, warm) graupel charges positive and crystals negative; below it the
  // classic arrangement holds. A carrier crossing the line genuinely flips
  // its charging direction, exactly as the grid model sees it.
  float reversalC = reversalTemperatureC(cloud);
  float graupelSign = (tC < reversalC) ? -1.0 : 1.0;
  // crystals take the opposite sign of the graupel they collided with
  float chargeSign = carrierSign >= 0.0 ? -graupelSign : graupelSign;

  // --- non-inductive collision charging -----------------------------------
  float updraftMs = base[VY] * velocityToMs;
  float approachSpeed = abs(updraftMs) + (CRYSTAL_FALL_MS + GRAUPEL_FALL_MS);
  float collisionPower = crystalMass * graupelMass * approachSpeed;
  float separation = separationEfficiency(updraftMs);
  // A weak cell still trickles (0.35 base) but cannot accumulate a storm's
  // worth of separation work without a lofting updraft.
  float rate = CHARGE_GAIN * collisionPower * (0.35 + 0.65 * separation);
  q += chargeSign * rate;

  // Ion attachment drains charge; clear air bleeds it, a dense cloud shields
  // it (same taus as the grid model).
  float hydrometeorFraction = clamp((cloud + precip) * 6.0, 0.0, 1.0);
  float ionTau = mix(ION_TAU_DRY, ION_TAU_WET, hydrometeorFraction);
  q *= exp(-secondsPerIteration / ionTau);
  q = clamp(q, -QCAP, QCAP);
  float magnitude = abs(q);
  float newAge = age_out + secondsPerIteration;

  // Drift with the air; the carriers settle at their own terminal speeds.
  vec2 newPos = particlePosition;
  newPos += base.xy / resolution * 2.0;
  newPos.y -= (carrierSign > 0.0 ? CRYSTAL_FALL_MS : GRAUPEL_FALL_MS) / simHeightM * secondsPerIteration * 2.0;
  newPos.x += (random2d(vec2(seed * 13.7, iterNum * 0.913)) - 0.5) * 0.0012;
  newPos.x = mod(newPos.x + 1.0, 2.0) - 1.0;

  // Breakdown: recombine, write the discharge texel, consume the carrier.
  if (dischargeEnabled > 0.5 && magnitude >= QBREAK) {
    float frac = clamp((magnitude - QBREAK) / (QCAP - QBREAK), 0.0, 1.0);
    // intensity band 6.25 .. 6.95: lightningFlickers() reads the restroke
    // count straight off the charge that recombined.
    feedback = vec4(texCoord, 1.0, 6.25 + frac * 0.7);
    position_out = newPos;
    charge_out = 0.0;
    carrier_out = 0.0;
    age_out = 0.0;
    return;
  }

  // Leaving the open top, dying of old age, or hitting a wall retires it.
  if (newPos.y >= 1.0 || newAge >= LIFETIME_SECONDS || base[TEMPERATURE] >= 500.0) {
    position_out = newPos;
    charge_out = 0.0;
    carrier_out = 0.0;
    age_out = 0.0;
    return;
  }

  position_out = newPos;
  charge_out = q;   // signed accumulator; flips regime at the reversal line
  carrier_out = carrier_out;
  age_out = newAge;
}

#version 300 es
precision highp float;

// Charge particles — the visible charge carriers of the storm.
//
// A fixed pool of GPU particles rides the same transform-feedback machinery as
// the precipitation droplets. Particles germinate inside the supercooled
// mixed-phase layer of a cloud, as either ice crystals (carrier +1, positive
// charge, lofted) or graupel (carrier -1, negative charge, settling) — the two
// populations the non-inductive graupel–ice mechanism separates. Each particle
// gathers charge from the collision environment around it, leaks it through ion
// attachment, and when its charge reaches the breakdown floor it discharges:
// the discharge is written into a 1×1 additive feedback texel, exactly like a
// freezing droplet writes the precipitation feedback, and the strike slot
// manager (lightningLocationShader.frag) turns it into a lightning strike of
// class 6 (a charge recombination). The intensity written there encodes the
// recombined charge, which is what sets the discharge's restroke count.
//
// The pool is tiny next to the droplet count, so the whole system costs one
// vertex-shader pass over a few thousand points per iteration.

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

// additive 1×1 discharge feedback (see lightningLocationShader.frag)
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

vec2 texCoord;
vec4 base;
vec4 water;
float realTemp;
#include "common.glsl"

const float CRYSTAL_FALL_MS = 0.6;    // small ice crystals settle slowly
const float GRAUPEL_FALL_MS = 4.0;    // graupel settles fast
const float QBREAK = 1.0;             // breakdown floor (normalized charge units)
const float QCAP   = 2.0;             // hard cap: charge beyond this is leaked away
const float CHARGE_RATE = 0.055;      // per iteration at the collision peak
const float ION_TAU_SECONDS = 90.0;   // ion attachment lifetime
const float LIFETIME_SECONDS = 80.0;  // particles dissipate after this long
const float CLOUD_SPAWN_THRESHOLD = 0.28;
const float SPAWN_CHANCE_MULT = 0.00012;

void main()
{
  feedback = vec4(0.0);
  position_out = particlePosition;
  charge_out = charge;
  carrier_out = carrier;
  age_out = age;
  seed_out = seed;
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0); // the single 1×1 feedback texel
  gl_PointSize = 1.0;

  if (carrier == 0.0) {
    /*
     * Inactive: pick a random cell and maybe germinate there. Like the
     * droplets, the germination chance is scaled by the cloud field, so the
     * pool fills the storm and stays empty in clear air.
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
    if (realTemp >= CtoK(0.0)) // only the supercooled mixed phase charges
      return;
    float mixed = clamp((-tC) / 6.0, 0.0, 1.0) * clamp((tC + 38.0) / 6.0, 0.0, 1.0);
    if (mixed <= 0.05)
      return;

    float precip = max(water[PRECIPITATION], 0.0);
    float spawnChance = ((cloud - CLOUD_SPAWN_THRESHOLD) / (numChargeParticles + 10.0))
                      * resolution.x * resolution.y * SPAWN_CHANCE_MULT;
    float nrmRand = fract(pow(cloud * 10.0, 2.0) + seed * 0.6180339887);
    if (spawnChance <= nrmRand)
      return;

    // Crystals germinate where it is cold and cloudy, graupel where ice is
    // already falling through a precipitating mixed-phase layer.
    float crystalWeight = mixed * smoothstep(-6.0, -18.0, tC);
    float graupelWeight = mixed * clamp(precip * 6.0 + 0.20, 0.0, 1.4);
    float carry = crystalWeight - graupelWeight * (0.55 + seed * 0.9);
    float sign = carry >= 0.0 ? 1.0 : -1.0;

    position_out = (texCoord - 0.5) * 2.0;
    charge_out = sign * (0.15 + seed * 0.10);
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
  float mixed = clamp((-tC) / 6.0, 0.0, 1.0) * clamp((tC + 38.0) / 6.0, 0.0, 1.0);

  float sign = carrier_out >= 0.0 ? 1.0 : -1.0;
  float magnitude = abs(charge_out);

  // Non-inductive charging: the collision rate scales with crystal/graupel
  // availability in the mixed phase, exactly the environment the complex
  // charge separation model resolves on the grid.
  float collisionProxy = cloud * (precip * 2.4 + cloud * 0.55);
  magnitude += CHARGE_RATE * collisionProxy * mixed;
  // Ion attachment drains charge; a dense cloud shields it, clear air leaks it.
  float hydrometeor = clamp((cloud + precip) * 6.0, 0.0, 1.0);
  magnitude *= exp(-secondsPerIteration / mix(18.0, ION_TAU_SECONDS, hydrometeor));
  magnitude = min(magnitude, QCAP);
  float newAge = age_out + secondsPerIteration;

  // Drift with the air; the carriers settle at their own terminal speeds.
  vec2 newPos = particlePosition;
  newPos += base.xy / resolution * 2.0;
  newPos.y -= (sign > 0.0 ? CRYSTAL_FALL_MS : GRAUPEL_FALL_MS) / simHeightM * secondsPerIteration * 2.0;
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
  charge_out = sign * magnitude;
  carrier_out = carrier_out;
  age_out = newAge;
}

#version 300 es
precision highp float;


layout(location = 0) in vec2 dropPosition;
layout(location = 1) in vec2 mass; //[0] water   [1] ice
layout(location = 2) in float density;

// transform feedback varyings:
out vec2 position_out;
out vec2 mass_out;
out float density_out;

// via fragmentshader to feedback framebuffers for feedback to fluid
out vec4 feedback;
out vec3 deposition; // for rain, snow and hail accumulation on surface

vec2 texCoord;
vec4 water;
vec4 base;
float realTemp;

uniform sampler2D baseTex;
uniform sampler2D waterTex;
uniform sampler2D lightningDataTex;
// The persistent microburst table is shared with boundaryShader.frag. It lets
// a placed microburst release real droplets even when cloud precipitation is
// disabled; it is not just a visual rain overlay.
uniform sampler2D severeWeatherDataTex;
uniform int severeWeatherCount;
uniform bool severeWeatherWrapHorizontally;

uniform vec2 resolution;
uniform vec2 texelSize;
uniform float dryLapse;

uniform float iterNum;          // used as seed for random function
uniform float legacyLightningGate; // 1.0 = legacy random lightning on, 0.0 = storm physics engine owns lightning
uniform float numDroplets;      // total number of droplets
uniform bool compactFeedback; // fixed-point fallback uses a count rather than summed iteration numbers
uniform bool skipInactiveCount; // true on 599/600 iterations when inactive counter is not polled
uniform bool fixedPointFeedback; // true when blending is only available on normalized fixed-point targets
uniform bool precipUnormSigned;  // RGBA8_UNORM last-resort tier: fragment stage splits signed channels +/-
out float isStrike;              // 1.0 when this splat writes the corner strike mailbox (UNORM tier encode)
uniform float precipPointSize; // limited by the GPU point-size range
uniform float inactiveDroplets; // used to maintain constant spawnrate
uniform vec4 precipFixedChannelScales; // RGBA mass/heat/vapor+start/intensity encode scales (fixed-point path)
uniform float precipFixedDepositionScale; // deposition encode scale (fixed-point path)

uniform float evapHeat;
uniform float meltingHeat;

// Precipitation tool brush: while the user is painting with the Precipitation
// tool, inactive droplets whose random spawn position lands inside the brush
// are released as rain or snow regardless of cloud cover. Position in
// normalized texture coordinates, radius in half-brush-size units of the
// circular brush used by the fluid pass, intensity is the brush intensity.
uniform vec4 precipBrush;     // xy = center, z = radius (brushSize * 0.5), w = intensity
uniform int precipBrushActive;
uniform bool precipBrushWrap;

// prcipitation settings:
uniform float aboveZeroThreshold; // 1.0
uniform float subZeroThreshold;   // 0.0
uniform float spawnChanceMult;    //
uniform float snowDensity;        // 0.2 - 0.5
uniform float fallSpeed;          // 0.0005 upstream terminal fall coefficient
uniform float growthRate0C;       // 0.0005
uniform float growthRate_30C;     // 0.01
uniform float freezingRate;       // 0.0002
uniform float meltingRate;        // 0.0015
uniform float evapRate;           // 0.0005
uniform float simHeightM;           // simulation column height in meters
uniform float secondsPerIteration;  // 0.288 s per simulation iteration

#include "common.glsl"

// Return the strongest severe-weather rain mask at a normalized position. The
// shaft geometry matches boundaryShader.frag so droplets and the cooling and
// velocity forcing occupy the same air. Microbursts use their descending core;
// Derechos use their rain shaft, with a direction-aware leading precipitation
// edge. The separate surface gust/outflow is intentionally not a rain source.
float severeWeatherRainMask(vec2 p)
{
  float mask = 0.0;
  for (int swIndex = 0; swIndex < severeWeatherCount; swIndex++) {
    // Reject vertically empty droplets with the metadata first. The position
    // fetch is unnecessary until an event can actually contribute a mask.
    vec4 swMeta = texelFetch(severeWeatherDataTex, ivec2(swIndex * 2 + 1, 0), 0);
    float swStrength = abs(swMeta.w);
    if (swStrength < 0.00001 || p.y < swMeta.z - 0.5 / resolution.y || p.y > swMeta.y + 0.5 / resolution.y)
      continue;
    vec4 swInfo = texelFetch(severeWeatherDataTex, ivec2(swIndex * 2, 0), 0);
    float dx = p.x - swInfo.x;
    if (severeWeatherWrapHorizontally)
      dx = mod(dx + 0.5, 1.0) - 0.5;
    float nx = dx * resolution.x / max(swInfo.z * resolution.x, 1.0);
    if (abs(nx) >= 1.0)
      continue;
    float vertical = clamp((p.y - swMeta.z) / max(swMeta.y - swMeta.z, 0.0001), 0.0, 1.0);
    float pulse = 0.86 + 0.14 * sin(iterNum * 0.0017 + swInfo.x * 41.0);
    if (swMeta.x < 0.5) {
      float direction = swMeta.w < 0.0 ? -1.0 : 1.0;
      float front = smoothstep(-0.35, 0.95, nx * direction);
      float horizontal = 1.0 - smoothstep(0.55, 1.0, abs(nx));
      float verticalMask = smoothstep(0.0, 0.06, vertical) *
                           (1.0 - smoothstep(0.88, 1.0, vertical));
      mask = max(mask, horizontal * verticalMask * mix(0.55, 1.0, front) * pulse);
    } else {
      float radial = 1.0 - smoothstep(0.30, 1.0, abs(nx));
      float verticalMask = smoothstep(0.0, 0.06, vertical) *
                           (1.0 - smoothstep(0.86, 1.0, vertical));
      mask = max(mask, radial * verticalMask * pulse);
    }
  }
  return mask;
}

vec2 newPos;
vec2 newMass;
float newDensity;

bool isActive = true;
bool spawned = false; // spawned in this iteration
bool lightningSpawned = false;

// RGBA8_UNORM cannot store a signed splat and additive blending cannot add
// negatives, so on that tier this shader passes the RAW physical values to
// the fragment stage, which splits each signed channel into a positive and a
// negative half (both non-negative by construction) before the blend adds
// them to the framebuffer. Signed feedback round-trips exactly.
vec4 scalePrecipFeedback(vec4 value) { return value / precipFixedChannelScales; }
vec3 scalePrecipDeposition(vec3 value) { return value / precipFixedDepositionScale; }

void disableDroplet()
{
  newMass[WATER] = -2. - dropPosition.x; // disable droplet by making it negative and save position as seed for respawning
  newMass[ICE] = dropPosition.y;         // save position as seed for random function when respawning later
}

void main()
{
  feedback = vec4(0.0);
  deposition = vec3(0.0);
  newPos = dropPosition;
  newMass = mass;         // amount of water and ice carried
  newDensity = density;   // determines fall speed

  if (mass[WATER] < 0.) { // inactive
                          /*
                          We have to generate a random position before we know if the droplet is actually gonna spawn, seems ineffcient but there is no way arround it.
                          This is because spawn chance depends on the conditions at the spawn position, we have to sample the textures for every inactive droplet. this is a huge performance bottleneck
                       */

                          // generate random spawn position: x and y from 0. to 1.
    // texCoord = vec2(random(mass[WATER] + iterNum), random(mass[ICE] + iterNum)); func2D
    // texCoord = vec2(func2D(vec2(mass[WATER], dropPosition.x), iterNum * 0.3754), func2D(vec2(mass[ICE], dropPosition.x), iterNum * 0.073162));

    texCoord = vec2(random2d(vec2(mass[WATER], dropPosition.x + iterNum * 0.3754)), random2d(vec2(mass[ICE], dropPosition.x + iterNum * 0.073162)));


    // In clear air below both spawn thresholds an inactive droplet cannot
    // spawn. Avoid the second random texture fetch and temperature work; the
    // brush can override cloud requirements, so it keeps the full path.
    water = texture(waterTex, texCoord);
    // There is no event work in an ordinary clear-weather frame. When events
    // exist, only a droplet inside a rain shaft needs the random roll; the
    // roll expression and threshold are unchanged for droplets that spawn.
    float severeRainMask = severeWeatherCount > 0 ? severeWeatherRainMask(texCoord) : 0.0;
    bool severeRain = false;
    if (severeRainMask > 0.0) {
      float severeRainRoll = random2d(vec2(mass[WATER] * 1.71 + 3.3, mass[ICE] * 2.13 + iterNum * 0.77));
      severeRain = severeRainRoll < severeRainMask * 0.08;
    }
    if (precipBrushActive != 1 && !severeRain && water[CLOUD] <= min(aboveZeroThreshold, subZeroThreshold)) {
      gl_PointSize = 1.0;
      feedback[MASS] = 1.0;
      gl_Position = compactFeedback ? vec4(2.0, 2.0, 0.0, 1.0) :
                    (skipInactiveCount ? vec4(2.0, 2.0, 0.0, 1.0) :
                     vec4(vec2(-1. + texelSize.x, -1. + texelSize.y), 0.0, 1.0));
      if (precipUnormSigned) {
        // raw values pass through; the fragment stage encodes
      } else if (fixedPointFeedback)
        feedback = scalePrecipFeedback(feedback);
      isStrike = 0.0;
      position_out = newPos;
      mass_out = newMass;
      density_out = max(newDensity, 0.0);
      return;
    }
    base = texture(baseTex, texCoord);

    // Precipitation tool: painting with the brush releases droplets directly
    // inside it, in any air, without needing cloud cover. A freezing paint
    // falls as snow, the rest as rain. Painted droplets never write the
    // lightning feedback, so the tool cannot stack strikes into dense clouds.
    bool painted = false;
    bool severeBurst = severeRain && water[TOTAL] < 1000. && base[TEMPERATURE] < 500.;
    if (precipBrushActive == 1 && water[TOTAL] < 1000. && base[TEMPERATURE] < 500. && precipBrush.w > 0.0) {
      float brushDx = precipBrushWrap ? absHorizontalDist(precipBrush.x, texCoord.x) : abs(precipBrush.x - texCoord.x);
      vec2 brushVec = vec2(brushDx, precipBrush.y - texCoord.y);
      brushVec.x *= texelSize.y / texelSize.x; // aspect ratio correction, like the circular fluid brush
      float brushRadius = max(precipBrush.z * texelSize.y, 1e-5);
      if (length(brushVec) < brushRadius &&
          random2d(vec2(mass[WATER] * 1.71 + 3.3, mass[ICE] * 2.13 + iterNum * 0.77)) < clamp(precipBrush.w * 22.0, 0.2, 1.0))
        painted = true;
    }

    // check if position is okay to spawn
    realTemp = potentialToRealT(base[TEMPERATURE]); // in Kelvin

#define initalMass 0.15                             // 0.05 initial droplet mass
    float threshold;                                // minimal cloudwater before precipitation develops
    if (painted || severeBurst) {
      spawned = true;
      newPos = vec2((texCoord.x - 0.5) * 2., (texCoord.y - 0.5) * 2.); // convert texture coordinate (0 to 1) to position (-1 to 1)
      if (realTemp < CtoK(0.0)) {                  // below 0 C
        newMass[WATER] = 0.0;                      // enable
        newMass[ICE] = initalMass;                 // snow
        feedback[HEAT] += newMass[ICE] * meltingHeat;
        newDensity = snowDensity;
      } else {
        newMass[WATER] = initalMass;               // rain
        newMass[ICE] = 0.0;
        newDensity = 1.0;
      }
      feedback[VAPOR] -= initalMass;
    } else {
      if (realTemp > CtoK(0.0))
        threshold = aboveZeroThreshold;             // in above freezing conditions coalescence only happens in really dense clouds
      else                                          // the colder it gets, the faster ice starts to form
        //  treshHold = max(map_range(realTemp, CtoK(0.0), CtoK(-30.0), subZeroThreshold, initalMass), initalMass);
        threshold = subZeroThreshold;

    if (water[CLOUD] > threshold && water[TOTAL] < 1000. && base[TEMPERATURE] < 500.) { // if cloudwater above threshold and not wall
                                                                // float spawnChance = (water[1] - threshold) * 1000.0 / inactiveDroplets;
                                                                // if (spawnChance > rand2d(mass.xy)) {
                                                                //  float spawnChance = (water[CLOUD] - threshold) / inactiveDroplets * resolution.x * resolution.y * spawnChanceMult;

      float spawnChance = ((water[CLOUD] - threshold) / (inactiveDroplets + 10.0)) * resolution.x * resolution.y * spawnChanceMult; // 20.0  50.0

      //    float nrmRand = random2d(vec2(mass[WATER] * 0.98, iterNum * 0.98 + random(mass[ICE]))); // normalized random value

      float nrmRand = fract(pow(water[CLOUD] * 10.0, 2.0));

      if (spawnChance > nrmRand) {                                       // spawn precipitation particle
        spawned = true;
        newPos = vec2((texCoord.x - 0.5) * 2., (texCoord.y - 0.5) * 2.); // convert texture coordinate (0 to 1) to position (-1 to 1)

        if (realTemp < CtoK(0.0)) {                                      // below 0 C
          newMass[WATER] = 0.0;                                          // enable
          newMass[ICE] = initalMass;                                     // snow
          feedback[HEAT] += newMass[ICE] * meltingHeat;                  // add heat of freezing
          newDensity = snowDensity;

          const float lightningCloudDensityThreshold = 0.72;         // 3.0 -> 2.5 -> 1.6 -> 0.72
          // A *probability* per freezing droplet that spawns in a dense cloud, so it
          // has to stay well under one. It was 2.72 here, which is not a chance at
          // all: every spawning droplet in a dense cloud qualified, hundreds of them
          // wrote into the same feedback texel in one iteration, and the slot pass
          // threw the summed record away (see lightningLocationShader.frag). The
          // density of the cloud is what decides, and the cooldown below is what
          // paces it.
          const float lightningChanceMultiplier = 0.0075;            // 0.0011 -> 0.0033 -> 0.0075

          float cloudPlusPrecipDensity = water[CLOUD] + water[PRECIPITATION];

          float lightningSpawnChance = max((cloudPlusPrecipDensity - lightningCloudDensityThreshold) * lightningChanceMultiplier, 0.);
          lightningSpawnChance *= legacyLightningGate; // 0 when legacy cloud-density lightning is disabled

          // Lightning slots: every running strike owns one slot until its own
          // animation has finished (see lightningLocationShader.frag), so a new
          // strike may only start when a slot is idle. There is no fixed iteration
          // cooldown between strikes: whenever a freezing droplet triggers
          // lightning and any of the LIGHTNING_SLOTS slots is idle, either an
          // intra-cloud flash or a cloud-to-ground bolt spawns immediately.
          // The probability roll is independent of slot state. Most ice
          // spawns cannot trigger lightning, so only those that pass need to
          // fetch and inspect the slot textures.
          bool lightningSlotFree = false;
          if (random2d(vec2(base[TEMPERATURE] * 0.99, water[TOTAL] * 17.2)) < lightningSpawnChance) {
            for (int i = 0; i < LIGHTNING_SLOTS; i++) {
              vec4 slotData = texelFetch(lightningDataTex, ivec2(i, 0), 0);
              vec4 slotMeta = texelFetch(lightningDataTex, ivec2(i, 1), 0);
              if (!(slotData[START_ITERNUM] > 0. && iterNum < lightningSlotEnd(slotData, slotMeta))) {
                lightningSlotFree = true;
                break;
              }
            }
          }

          if (lightningSlotFree) { // Spawn lightning
            lightningSpawned = true;
            isActive = false;
            gl_PointSize = 1.0;
            feedback.xy = texCoord;
            feedback[START_ITERNUM] = compactFeedback ? 1.0 : iterNum;
            feedback[INTENSITY] = clamp(cloudPlusPrecipDensity / 10.0 + (random2d(texCoord) - 0.15), 0.75, 4.5);
            gl_Position = vec4(vec2(-1. + texelSize.x * 3., -1. + texelSize.y), 0.0, 1.0); // render to bottem left corner (1, 0)
          }
        } else {
          newMass[WATER] = initalMass; // rain
          newMass[ICE] = 0.0;
          newDensity = 1.0;
        }
        if (!lightningSpawned)
          feedback[VAPOR] -= initalMass;
      }
    }
    }

    if (spawned) {
      if (!lightningSpawned) {
        gl_PointSize = 1.0;
        gl_Position = vec4(newPos, 0.0, 1.0);
      }
    } else { // still inactive
      isActive = false;
      gl_PointSize = 1.0;
      feedback[MASS] = 1.0;                                                     // count 1 inactive droplet
      gl_Position = compactFeedback ? vec4(2.0, 2.0, 0.0, 1.0) :
                    (skipInactiveCount ? vec4(2.0, 2.0, 0.0, 1.0) :
                     vec4(vec2(-1. + texelSize.x, -1. + texelSize.y), 0.0, 1.0)); // CPU counts compact-mode inactive droplets
                                                                                // return;
    }
  }

  if (isActive) {
    if (!spawned) {                               // these values are already set if the droplet just spawned
      texCoord = vec2(dropPosition.x / 2. + 0.5,
                      dropPosition.y / 2. + 0.5); // convert position (-1 to 1) to texture coordinate (0 to 1)
      water = texture(waterTex, texCoord);
      base = texture(baseTex, texCoord);
      realTemp = potentialToRealT(base[TEMPERATURE]); // in Kelvin
    }

    float relativeHumidity = relativeHumd(realTemp, water[TOTAL]);

    float totalMass = newMass[WATER] + newMass[ICE];

    if (totalMass < 0.04) { // to small
                            // evaporation of residual droplet
      feedback[HEAT] = -(totalMass * evapHeat);
      feedback[VAPOR] = totalMass;

      disableDroplet();

    } else if (newPos.y < -1.0 || water[TOTAL] > 1000.) { // water[TOTAL] > 1000. to low or wall

      if (texture(waterTex, vec2(texCoord.x, texCoord.y + texelSize.y))[TOTAL] > 1000.) // if above cell was already wall. because of fast fall speed
        newPos.y += texelSize.y * 1.;                                                      // move position up so that the water/snow/hail is correctly added to the ground

      float hailFrac = smoothstep(0.55, 0.85, newDensity);
      deposition[RAIN_DEPOSITION] = newMass[WATER];                                        // rain accumulation
      deposition[SNOW_DEPOSITION] = newMass[ICE] * (1.0 - hailFrac);                       // snow accumulation
      deposition[HAIL_DEPOSITION] = newMass[ICE] * hailFrac;                               // hail accumulation

      disableDroplet();

    } else { // update droplet

      // float surfaceArea = sqrt(totalMass); // As if droplet is a circle (2D)
      float surfaceArea = pow(totalMass, 1. / 3.); // As if droplet is a sphere (3D)

      // float growthRate = clamp(map_range(realTemp, CtoK(0.0), CtoK(-30.0), growthRate0C, growthRate_30C), growthRate0C, growthRate_30C); // the colder it gets the faster ice forms
      float growthRate = max(map_range(realTemp, CtoK(0.0), CtoK(-30.0), growthRate0C, growthRate_30C), growthRate0C); // the colder it gets the faster ice forms

      // growthRate = 0.0;                                                                                                                  // for debug

      float growth = water[CLOUD] * growthRate * surfaceArea;

      growth += max(relativeHumidity - 1.0, 0.) * max(-30.0 - KtoC(realTemp), 0.) * 0.0001; // increase growthrate below -30 C and above 100% relative humidity


      // Hail riming & wet growth in convective supercooled clouds:
      // dense graupel/frozen rain accretes cloud water & rain, densifying toward solid hail (1.0).
      if (realTemp < CtoK(0.0) && water[CLOUD] > 0.0 && (newDensity >= 0.45 || newMass[WATER] > 0.0)) {
        growth += surfaceArea * (water[PRECIPITATION] * 0.0035 + water[CLOUD] * 0.0006);
        if (base[VY] > 0.01 || water[CLOUD] > 0.12)
          newDensity = min(newDensity + min(water[CLOUD] * 0.008 + water[PRECIPITATION] * 0.004, 0.03), 1.0);
      }

      feedback[VAPOR] -= growth * 1.0; // takes water from the air


      if (realTemp < CtoK(0.0)) { // below freezing

        newMass[ICE] += growth;   // ice growth
        feedback[HEAT] += growth * meltingHeat;

        float freezing = min((CtoK(0.0) - realTemp) * freezingRate * surfaceArea, newMass[WATER]); // rain freezing
        newMass[WATER] -= freezing;
        newMass[ICE] += freezing;
        feedback[HEAT] += freezing * meltingHeat;
        if (freezing > 0.0)
          newDensity = min(mix(newDensity, 1.0, clamp(freezing / max(totalMass, 1e-4), 0.0, 1.0)), 1.0);

      } else {                                                                                                    // above freezing
        newMass[WATER] += growth;                                                                                 // water growth

        float melting = min((realTemp - CtoK(0.0)) * meltingRate * surfaceArea /* / newDensity */, newMass[ICE]); // 0.0002 snow / hail melting
        newMass[ICE] -= melting;
        newMass[WATER] += melting;
        feedback[HEAT] -= melting * meltingHeat;

        newDensity = min(newDensity + (melting / totalMass) * 1.00,
                         1.0); // density increases upto 1.0 as snow melts
      }

      float dropletTemp = realTemp;                                                                   // should be wetbulb temperature...

      if (newMass[ICE] > 0.0)                                                                        // if any ice
        dropletTemp = min(dropletTemp, CtoK(0.0));                                                   // temp can not be more than 0 C

      float evapAndSubli = max((maxWater(dropletTemp) - water[TOTAL]) * surfaceArea * evapRate, 0.); // 0.0005 evaporation and sublimation only positive

      // evapAndSubli = 0.0000;                                                                         // remove quickly for DEBUG

      float evap = min(newMass[WATER], evapAndSubli);       // can only evaporate as much water as it contains
      float subli = min(newMass[ICE], evapAndSubli - evap); // the rest is ice sublimation, upto the amount of ice it contains

      newMass[WATER] -= evap;                               // water evaporation
      newMass[ICE] -= subli;                                // ice sublimation

      feedback[VAPOR] += evap;                              // added to water vapor in air
      feedback[VAPOR] += subli;
      feedback[HEAT] -= evap * evapHeat;                    // heat cost extracted from air
      feedback[HEAT] -= subli * evapHeat;
      feedback[HEAT] -= subli * meltingHeat;

      // Update position
      // Hailstones are dense ice with inertia: they follow the air far less than rain or
      // snow, and fall at their own terminal speed (faster, since drag on a solid stone
      // is small against its weight). Rain and snow keep the upstream rule unchanged.
      // Density alone is not enough: rain has density 1.0 too, and melting snow passes
      // through the dense range, so the particle also has to be mostly ice.
      float iceFraction = newMass[ICE] / max(newMass[WATER] + newMass[ICE], 1e-6);
      float hailness = smoothstep(0.55, 0.85, newDensity) * smoothstep(0.5, 0.9, iceFraction);
      // move with air    * 2. because droplet position goes from -1. to 1
      newPos += base.xy / resolution * 2. * mix(1.0, 0.45, hailness);

      // Upstream niels747 fall speed (proportionate to density and particle radius)
      newPos.y -= fallSpeed * newDensity * sqrt(totalMass / surfaceArea) * mix(1.0, 1.9, hailness);

      newPos.x = mod(newPos.x + 1., 2.) - 1.; // wrap horizontal position around map edges

      // Particles leaving the open top join the exterior reservoir rather than
      // sampling a clamped top row indefinitely or depositing on the ground.
      if (newPos.y >= 1.0) {
        disableDroplet();
        feedback = vec4(0.0);
        newPos.y = 2.0;
      } else {
        feedback[MASS] = totalMass;
      }

    }               // update

    float pntSize = max(precipPointSize, 1.0);
    float pntSurface = pntSize * pntSize;
    // devide by suface area to keep total amount constant
    feedback[MASS] /= pntSurface;
    feedback[HEAT] /= pntSurface;
    feedback[VAPOR] /= pntSurface;

    deposition[RAIN_DEPOSITION] /= pntSize; // only width matters because it's only applied at surface layer
    deposition[SNOW_DEPOSITION] /= pntSize; // only width matters because it's only applied at surface layer
    deposition[HAIL_DEPOSITION] /= pntSize; // only width matters because it's only applied at surface layer

    gl_PointSize = pntSize;

    gl_Position = vec4(newPos, 0.0, 1.0);
  } // active

  if (precipUnormSigned) {
    // raw values pass through; the fragment stage encodes
  } else if (fixedPointFeedback) {
    feedback = scalePrecipFeedback(feedback);
    deposition = scalePrecipDeposition(deposition);
  }

  isStrike = lightningSpawned ? 1.0 : 0.0;
  position_out = newPos;
  mass_out = newMass;
  density_out = max(newDensity, 0.);
}

#version 300 es
precision highp float;
precision highp sampler2D;
precision highp isampler2D;

in vec2 fragCoord;

in vec2 texCoord;     // this
in vec2 texCoordXmY0; // left
in vec2 texCoordX0Ym; // down
in vec2 texCoordXpY0; // right
in vec2 texCoordX0Yp; // up

uniform sampler2D baseTex;
uniform sampler2D waterTex;
uniform sampler2D vortForceTex;
uniform isampler2D wallTex;
uniform sampler2D lightTex;
uniform sampler2D precipFeedbackTex;
uniform sampler2D precipDepositionTex;
uniform bool fixedPointFeedback; // normalize fixed-point precipitation targets
uniform bool precipUnormSigned; // RGBA8_UNORM last-resort tier: signed channels are split +/-
uniform float precipUnormMassScale; // UNORM tier: mass channel scale (deposition target, A)
uniform vec4 precipFixedChannelScales; // decode scales; matches the encode side
uniform float precipFixedDepositionScale; // decode scale for the deposition target

// Vapor generators (User Interaction tool; placed like lightning rods). Each
// generator is a mast whose tip emits water vapor into the cells around it.
// The rod data texture carries every placed mast type (z: 0 rod, 1 super rod,
// 2 lightning generator, 3 vapor generator), sorted by x.
uniform sampler2D rodDataTex;
uniform int rodCount;
uniform float rodHeight;          // mast height, in cells
uniform float vaporIntensity01;   // emission strength, 0..1 (Vapor Intensity slider)
uniform float vaporTipRadiusCells; // production radius around the tip, in cells (~12 px)

// The lightning slot array, bound to this pass each iteration. Lets a
// cloud-to-ground stroke that started last iteration set a tree crown on fire
// (ordinary strokes) or blow it apart (superbolts / hyperbolts) — see below.
uniform sampler2D lightningDataTex;

// Tornadoes (User Interaction tool + storm-driven genesis). One slot per
// active vortex; RGBA = (x, baseTexCoord, strength, cloudBaseTexCoord).
// tornadoFunnelSizes carries each slot's independent funnel morphology width
// (0..1) so EF wind intensity and funnel width do not lock-step.
uniform sampler2D tornadoDataTex;
uniform int tornadoCount;
uniform bool tornadoWrapHorizontally;
uniform vec4 tornadoFunnelSizes;

// Power lines (User Interaction tool): downed/faulted live conductors emit heat,
// arcing smoke, and can spark brush fires on dry vegetated ground.
uniform sampler2D powerLineDataTex;
uniform int powerLineCount;

uniform float dryLapse;
uniform float evapHeat;
uniform vec2 resolution;
uniform vec2 texelSize;
uniform float vorticity;
// Miles per hour per raw velocity unit (cells per iteration). The app sets it from the
// cell size and iteration time; the standalone harnesses leave it 0 and get 311 mph
// (40 m cells, 0.288 s iterations).
uniform float mphPerRaw;
uniform float waterEvaporation;
uniform float landEvaporation;
uniform float waterWeight;
uniform bool allowCaves;

// Initial temperature profile, stored in row 0 of soundingTex (504 x 4 float
// texture). Replaces the former vec4[126] uniform array so the program stays
// well below the WebGL2 fragment uniform vector limit.
uniform highp sampler2D soundingTex;

float getInitialT(int y) { return texelFetch(soundingTex, ivec2(clamp(y, 0, 503), 0), 0).r; }

uniform float sunAngle;

uniform float iterNum; // used as seed for random function

uniform float dynamicWaterTemperature;

layout(location = 0) out vec4 base;
layout(location = 1) out vec4 water;
layout(location = 2) out ivec4 wall;

#include "common.glsl"

#define minimalFireVegetation 20

#define minimalFireIntensity 0.002

#define wallVerticalInfluence 1 // 2 How many cells above the wall surface effects like heating and evaporation are applied


// #define wallManhattanInfluence 2 // 2 How many cells from the nearest wall effects like smoothing and drag are applied
#define exchangeRate 0.015       // Rate of smoothing near surface

void exchangeWith(vec2 texCoord) // exchange temperature and water
{
  // base[TEMPERATURE] -= (base[TEMPERATURE] - texture(baseTex, texCoord)[TEMPERATURE]) * exchangeRate;
  // water[0] -= (water[0] - texture(waterTex, texCoord)[0]) * exchangeRate;

  base[VX] -= (base[VX] - texture(baseTex, texCoord)[VX]) * exchangeRate;
}


float calcEvaporation(float T, float W, float V, float M)                                             // temperature, total water, vegetation, soil moisture
{
  return max((maxWater(T) - W) * landEvaporation * (V / 127. + 0.1) * min(M + 1.0, 50.0) * 0.05, 0.); // landEvaporation should be adjusted to remove * 0.05 factor
}

float calcFireIntensity(int veg, float moist, float precip) { return max(float(veg) * 0.00025 - moist * 0.00020 - precip * 0.02, 0.); }

void main()
{
  base = texture(baseTex, texCoord);
  water = texture(waterTex, texCoord);
  wall = texture(wallTex, texCoord);
  ivec4 wallX0Yp = texture(wallTex, texCoordX0Yp);

  // Underground cells (below the surface row) never use precipitation feedback,
  // horizontal wall neighbors, sunlight, vorticity, or lightning strikes.
  if (wall[DISTANCE] == 0 && wallX0Yp[DISTANCE] == 0 && wallX0Yp[VERT_DISTANCE] <= 0) {
    wall[VERT_DISTANCE] = wallX0Yp[VERT_DISTANCE] - 1;
    water.gba = texture(waterTex, texCoordX0Yp).gba;
    wall[VEGETATION] = wallX0Yp[VEGETATION];
    if (wallX0Yp[TYPE] == WALLTYPE_WATER || wallX0Yp[TYPE] == WALLTYPE_SUPER_LAKE) {
      wall[VEGETATION] = 0;
      if (wall[TYPE] == WALLTYPE_FIRE)
        wall[TYPE] = WALLTYPE_LAND;
      if (wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE)
        base[TEMPERATURE] = texture(baseTex, texCoordX0Yp)[TEMPERATURE];
    } else {
      wall[TYPE] = wallX0Yp[TYPE];
    }
    stabilizeBaseState(base);
    water[GROUND_HAIL] = finiteClamp(water[GROUND_HAIL], 0.0, 0.0, 2000.0);
    water[SOIL_MOISTURE] = finiteClamp(water[SOIL_MOISTURE], 0.0, 0.0, 10000.0);
    water[SNOW] = finiteClamp(water[SNOW], 0.0, 0.0, 40000.0);
    return;
  }

#ifndef DISABLE_PRECIP_BND
  vec4 precipFeedback = texture(precipFeedbackTex, texCoord);
  if (fixedPointFeedback) {
    if (precipUnormSigned) {
      // RGBA8_UNORM tier: the fragment stage splits every signed channel into
      // a positive and a negative part (both non-negative by construction),
      // so additive UNORM blending round-trips the true signed sum exactly:
      //   heat  = (heatPlus  - heatMinus)  * heatScale
      //   vapor = (vaporPlus - vaporMinus) * vaporScale
      // Mass is non-negative and rides in the deposition target's A channel.
      float heat = (precipFeedback.r - precipFeedback.g) * precipFixedChannelScales.x;
      float vapor = (precipFeedback.b - precipFeedback.a) * precipFixedChannelScales.z;
      float mass = texture(precipDepositionTex, texCoord).a * precipUnormMassScale;
      precipFeedback = vec4(mass, heat, vapor, 0.0);
    } else {
      precipFeedback *= precipFixedChannelScales;
    }
  }
#else
  vec4 precipFeedback = vec4(0.0);
#endif

  ivec4 wallXmY0 = texture(wallTex, texCoordXmY0);
  ivec4 wallX0Ym = texture(wallTex, texCoordX0Ym);
  ivec4 wallXpY0 = texture(wallTex, texCoordXpY0);

  bool treeStruck = false;
  bool treeBurst = false;
  float burstHeat = 0.0;
  float strikeFireHash = 0.0;

  bool nextToWall = false;

  wall[VERT_DISTANCE] = wallX0Ym[VERT_DISTANCE] + 1; // height above ground is counted

  // Lightning one iteration ago (this pass runs before the slot manager in an
  // iteration, so a stroke created at iteration N is first visible here at
  // N+1 — exactly once per strike). Cloud-to-ground strokes that reached the
  // surface in THIS column consume the tree crown in it; superbolts and
  // hyperbolts (the intense, sudden bursts) blow the tree apart instead. The
  // scan only runs for the three cells that can be affected — the surface
  // layer (the strike itself) and the two cells above it (the debris column) —
  // so the rest of the grid never pays for it. A strike hashes stably here so
  // the surface layer can run a stable fire lottery on it below.
#ifndef DISABLE_LIGHTNING_SLOTS_BND
  if (wall[VERT_DISTANCE] >= 0 && wall[VERT_DISTANCE] <= 2)
  for (int i = 0; i < LIGHTNING_SLOTS; i++) {
    vec4 strike = texelFetch(lightningDataTex, ivec2(i, 0), 0);
    if (strike[START_ITERNUM] < 0.5 || abs(iterNum - strike[START_ITERNUM] - 1.0) >= 0.5)
      continue;
    vec4 meta = texelFetch(lightningDataTex, ivec2(i, 1), 0);
    // Ground-reaching strokes only: ordinary (meta.y == 0) and external
    // positive (meta.y == 1), natural or artificial, and always above the
    // intra-cloud intensity ceiling. Intra-cloud flashes share meta.y == 0
    // with ordinary CG strokes, so intensity is what tells them apart; the
    // type test also excludes cloud-to-cloud arcs and the lightning generator,
    // which lands on a mast rather than vegetation.
    bool reachesGround = strike[INTENSITY] > LIGHTNING_IC_MAX_INTENSITY &&
                         (abs(meta.y) < 0.25 || abs(meta.y - 1.0) < 0.25);
    if (!reachesGround)
      continue;
    float strikeDxCells = (mod(texCoord.x - strike.x + 0.5, 1.0) - 0.5) * resolution.x;
    if (abs(strikeDxCells) >= 0.5)
      continue;
    treeStruck = true;
    // stable per-strike hash for the fire lottery below — the same strike
    // always draws the same number, so the outcome cannot flicker frame to frame
    strikeFireHash = random2d(strike.xy * 3.317 + vec2(0.13, 0.71));
    if (meta.w >= 0.5) {                 // superbolt (0.5) or hyperbolt (1.5): the intense burst
      treeBurst = true;
      burstHeat = max(burstHeat, meta.w >= 1.5 ? 4.0 : 2.0);
    }
  }
#endif

  if (wall[DISTANCE] != 0) {                         // is fluid, not wall

    vec4 light = texture(lightTex, texCoord);

    wall[TYPE] = wallX0Ym[TYPE];                     // copy wall type from wall below

    if (wall[TYPE] != WALLTYPE_WATER && wall[TYPE] != WALLTYPE_SUPER_LAKE)
      base[TEMPERATURE] += light[NET_HEATING]; // IR heating/cooling effect

#ifndef DISABLE_PRECIP_BND
    base[TEMPERATURE] += precipFeedback[HEAT]; // rain cools air and riming heats air


    float precipCoalescence = max(-precipFeedback[VAPOR], 0.); // how much cloud water turns into rain

    water[CLOUD] -= precipCoalescence;
    water[TOTAL] -= precipCoalescence;

    float precipEvaporation = max(precipFeedback[VAPOR], 0.);

    water[TOTAL] += precipEvaporation; // evaporating rain adds water vapor to air


    //  0.004 for rain visualisation
    water[PRECIPITATION] = max(water[PRECIPITATION] * 0.997 - 0.00001 + precipFeedback[MASS] * 0.005, 0.0);


    // rain removes smoke from air
    water[SMOKE] /= 1. + max(-precipFeedback[VAPOR] * 0.1, 0.0) + precipFeedback[MASS] * 0.000; // rain formation in clouds removes smoke
                                                                                                // quickly , falling rain slower
    water[SMOKE] -= precipFeedback[MASS] * 0.0001;                                              // linearly to remove last little bit
#else
    water[PRECIPITATION] = max(water[PRECIPITATION] * 0.997 - 0.00001, 0.0);
#endif


    water[SMOKE] -= max((water[SMOKE] - 4.0) * 0.01, 0.); // dissipate fire color to smoke

    water[SMOKE] = max(water[SMOKE], 0.0);                // snow and smoke can't go below 0

    if (water[SMOKE] > 4.0) {
      water[SMOKE] -= water[PRECIPITATION] * 0.02; // falling precipitation extinguishes flames
    }

    // GRAVITY
    // temperature is calculated for Vy location
    vec4 baseX0Yp = texture(baseTex, texCoordX0Yp);

#define gravMult 0.0001 // 0.0001 0.0005

    // gravity for convection interpolated between this and above cell to fix wierd waves
    // Because vertical velocity is defined at the top of the cell while temperature is defined in it's center.
    float gravityForce = ((base[TEMPERATURE] + baseX0Yp[TEMPERATURE]) * 0.5 - (getInitialT(int(fragCoord.y)) + getInitialT(int(fragCoord.y) + 1)) * 0.5) * gravMult;

    // float gravityForce = (base[3] - initial_T[int(fragCoord.y)]) * gravMult;

    gravityForce -= water[CLOUD] * gravMult * waterWeight;         // cloud water weight added to gravity force

    gravityForce -= precipFeedback[MASS] * gravMult * waterWeight; // precipitation weigth added to gravity force

    base[VY] += gravityForce;

    // base.x += sin(texCoord.x * PI * 2.0 + iterNum * 0.000005) * (1. - texCoord.y) * 0.00015; // phantom force to simulate high and low pressure areas

    float snowCover = 0.;
    float soilMoisture = 0.;

    if (wallX0Ym[DISTANCE] == 0) { // below is wall
      nextToWall = true;
      wall[DISTANCE] = 1;          // dist to nearest wall = 1

      vec4 waterX0Ym = texture(waterTex, texCoordX0Ym);
      snowCover = waterX0Ym[SNOW];
      soilMoisture = waterX0Ym[SOIL_MOISTURE];
      wall[VERT_DISTANCE] = 1; // directly above ground
    }

    if (wallXmY0[DISTANCE] == 0) {            // left is wall
      nextToWall = true;
      wall[DISTANCE] = 1;                     // dist to nearest wall = 1

      if (wallXmY0[TYPE] == WALLTYPE_WATER || wallXmY0[TYPE] == WALLTYPE_SUPER_LAKE) { // if left is water, build a dyke
        wall[TYPE] = WALLTYPE_LAND;
        wall[DISTANCE] = 0;
        wall[VEGETATION] = 0;       // minted shoreline dykes are bare land: fire cannot start on them
        water[GROUND_HAIL] = 0.0;
        water[SOIL_MOISTURE] = 0.0;
        water[SNOW] = 0.0;
      }

      if (wallXpY0[DISTANCE] == 0) {          // left and right is wall, make this wall to fill narrow gaps
        wall[DISTANCE] = 0;
        wall[VEGETATION] = 0;       // gap-filled cells carry no fuel either
        water[SOIL_MOISTURE] = 0.0;
        water[SNOW] = 0.0;
        if (wall[TYPE] == WALLTYPE_FIRE)
          wall[TYPE] = WALLTYPE_LAND; // a 1-cell gap is never alight
        water[GROUND_HAIL] = 0.0;
      }
    } else if (wallXpY0[DISTANCE] == 0) {     // right is wall
      nextToWall = true;
      wall[DISTANCE] = 1;                     // dist to nearest wall = 1

      if (wallXpY0[TYPE] == WALLTYPE_WATER || wallXpY0[TYPE] == WALLTYPE_SUPER_LAKE) { // if right is water, build a dyke
        wall[TYPE] = WALLTYPE_LAND;
        wall[DISTANCE] = 0;
        wall[VEGETATION] = 0;       // minted shoreline dykes are bare land: fire cannot start on them
        water[GROUND_HAIL] = 0.0;
        water[SOIL_MOISTURE] = 0.0;
        water[SNOW] = 0.0;
      }
    }
    if (wallX0Yp[DISTANCE] == 0) {                                                  // above is wall
      nextToWall = true;
      if (texCoord.y < 0.99 && (!allowCaves || wallX0Yp[TYPE] == WALLTYPE_WATER || wallX0Yp[TYPE] == WALLTYPE_SUPER_LAKE)) { // Fill in land below
        wall[TYPE] = WALLTYPE_LAND;
        wall[DISTANCE] = 0;                                                         //  set this to wall
        wall[VEGETATION] = 0;     // cells filled in below an overhang carry no fuel
        water[GROUND_HAIL] = 0.0;
        water[SOIL_MOISTURE] = 0.0;
        water[SNOW] = 0.0;
      } else {
        wall[DISTANCE] = 1;
      }
    }


    // if(abs(base.x) > 0.0040 && abs(base.y) > 0.0040){
    //  sample vorticity force
    vec2 vortForceX0Y0 = texture(vortForceTex, texCoord).xy;
    vec2 vortForceXmY0 = texture(vortForceTex, texCoordXmY0).xy;
    vec2 vortForceX0Ym = texture(vortForceTex, texCoordX0Ym).xy;

    // Suppress self-amplifying 2D vorticity confinement inside and just above
    // active tornado/waterspout columns so forced lifting does not roll up
    // into giant secondary curl vortices.
    float tornadoVortDamp = 1.0;
#ifndef DISABLE_TORNADO_BND
    if (tornadoCount > 0) {
      for (int ti = 0; ti < tornadoCount; ti++) {
        vec4 tInfo = texelFetch(tornadoDataTex, ivec2(ti, 0), 0);
        float tStrength = tInfo.z;
        if (tStrength < 0.02)
          continue;
        float tBaseY = tInfo.y;
        float tColCells = max((tInfo.w - tBaseY) * resolution.y, 1.0);
        float tDy = (texCoord.y - tBaseY) * resolution.y;
        if (tDy < -0.5 || tDy > tColCells + 10.0)
          continue;
        float fParam = ti == 0 ? tornadoFunnelSizes.x
                     : (ti == 1 ? tornadoFunnelSizes.y
                     : (ti == 2 ? tornadoFunnelSizes.z : tornadoFunnelSizes.w));
        float wGrowth = fParam > 0.0
          ? mix(0.18 * fParam, clamp(fParam, 0.08, 1.0), smoothstep(0.02, 0.14, clamp(tStrength, 0.0, 1.0)))
          : smoothstep(0.15, 0.85, clamp(tStrength, 0.0, 1.0));
        float dampVortFactor = clamp(vorticity / 0.005, 0.0, 4.0);
        float dampVortSize = dampVortFactor <= 1.0
          ? mix(0.82, 1.0, dampVortFactor)
          : mix(1.0, 1.45, clamp((dampVortFactor - 1.0) / 3.0, 0.0, 1.0));
        float tInfluence = ((fParam > 0.0 ? mix(6.5, 15.0, wGrowth) : mix(5.2, 11.3, wGrowth)) * dampVortSize * 1.35) + 4.0;
        float tDx = texCoord.x - tInfo.x;
        float tDxCells = (tornadoWrapHorizontally ? mod(tDx + 0.5, 1.0) - 0.5 : tDx) * resolution.x;
        float tR = abs(tDxCells);
        if (tR < tInfluence) {
          float radialMask = 1.0 - smoothstep(tInfluence * 0.45, tInfluence, tR);
          float topMask = 1.0 - smoothstep(tColCells, tColCells + 10.0, tDy);
          tornadoVortDamp = min(tornadoVortDamp, 1.0 - 0.88 * radialMask * topMask);
        }
      }
    }
#endif

    float velocityFactor = length(base.xy) * 0.1; // 0.2

    // apply vorticity force (bounded for numerical stability at higher slider settings)
    base.xy += vec2(vortForceX0Y0.x + vortForceX0Ym.x, vortForceX0Y0.y + vortForceXmY0.y) * min(vorticity + velocityFactor, 0.08) * tornadoVortDamp;
    //}

    // The air cell above a tree an intense burst just consumed: debris cloud,
    // a shockwave lift and a fireball heat pulse. The smoke stays below the
    // display's fire threshold — this is dust and fragments, not a lingering
    // conflagration (the fire comes from the ignited crowns).
    if (treeBurst && wall[VERT_DISTANCE] == 1) {
      water[SMOKE] = min(water[SMOKE] + 1.2 * burstHeat, 3.5);
      base[VY] += 0.06 * burstHeat;
      base[TEMPERATURE] += burstHeat;
    }

    // Inside the foliage column of a tree an intense burst just consumed:
    // a burst of heat and soot in the crown itself. The crown's stored
    // vegetation (fuel) is spent in the surface cell by the wall branch.
    if (treeBurst && wall[VERT_DISTANCE] == 2) {
      base[TEMPERATURE] += 0.6 * burstHeat;
      water[SMOKE] = min(water[SMOKE] + 0.8 * burstHeat, 3.5);
    }

    // Vapor generators: every placed vent emits water vapor from its tip into the
    // surrounding cells. The production zone is a small disc (~12 px on screen,
    // see vaporTipRadiusCells) centered on the mast tip, with a smooth falloff,
    // a small upward push so the plume rises instead of lingering, and damped
    // horizontal momentum inside the disc so the stream stays laminar.
#ifndef DISABLE_RODS_BND
    if (rodCount > 0 && vaporIntensity01 > 0.0) {
      const float vaporMassRate = 6.0;      // g/kg of water vapour per iteration at full intensity
      // The plume rises because condensation warms it (the over-saturation
      // path in the advection pass), not because the mast shoves the flow.
      // The old constant 0.02 push was a continuous jet: at full intensity it
      // out-muscled the tornado's own updraft and pinned any fed vortex to
      // the domain ceiling. The push is now scaled by the local supersaturation
      // (how much of the fresh vapour can actually condense here) with a small
      // floor so the plume still leaves the tip, and it is 4.4x weaker overall.
      const float vaporBuoyancy = 0.0045;   // upward push per iteration at full intensity (was 0.02)
      const float vaporMinPush = 0.20;      // fraction of the push that always applies
      float realTemp = potentialToRealT(base[TEMPERATURE]);
      float satCapacity = maxWater(realTemp);
      float supersat = clamp((water[TOTAL] - satCapacity) / max(satCapacity, 1e-3), 0.0, 1.0);
      float pushScale = vaporMinPush + (1.0 - vaporMinPush) * supersat;
      for (int i = 0; i < rodCount; i++) {
        vec4 rodInfo = texelFetch(rodDataTex, ivec2(i, 0), 0);
        if (rodInfo.z < 2.5 || rodInfo.z >= 3.5)
          continue; // not a vapor generator
        float tipY = rodInfo.y + rodHeight * texelSize.y;
        float dxCells = (mod(texCoord.x - rodInfo.x + 0.5, 1.0) - 0.5) * resolution.x;
        float dyCells = (texCoord.y - tipY) * resolution.y;
        float distCells = length(vec2(dxCells, dyCells));
        if (distCells >= vaporTipRadiusCells)
          continue;
        float weight = smoothstep(vaporTipRadiusCells, 0.0, distCells);
        water[TOTAL] += vaporMassRate * vaporIntensity01 * weight;
        base[VY] += vaporBuoyancy * vaporIntensity01 * weight * pushScale;
        base.xy *= mix(1.0, 0.55, weight * vaporIntensity01);
      }
    }
#endif

    // Downed or surging power lines: fault arcs heat the surrounding air,
    // generate convective wisps of electrical smoke, and spark upward lift.
    if (powerLineCount > 0 && wall[VERT_DISTANCE] >= 1 && wall[VERT_DISTANCE] <= 5) {
      for (int i = 0; i < powerLineCount; i++) {
        vec4 pl1 = texelFetch(powerLineDataTex, ivec2(i, 1), 0);
        if (pl1.z < 0.5 && pl1.w <= 0.02)
          continue;
        vec4 pl0 = texelFetch(powerLineDataTex, ivec2(i, 0), 0);
        float faultIntensity = max(pl1.w, pl1.z >= 1.5 ? 0.55 : (pl1.z >= 0.5 ? 0.25 : 0.0));
        if (faultIntensity <= 0.02)
          continue;
        float dxCells = (mod(texCoord.x - pl0.x + 0.5, 1.0) - 0.5) * resolution.x;
        float spanReach = pl1.z >= 1.5 ? 4.2 : 2.6;
        if (abs(dxCells) > spanReach)
          continue;
        float arcHeightCells = pl1.z >= 1.5 ? 1.8 : max(pl1.y * 0.65 * resolution.y, 2.0);
        float leanDir = fract(pl0.x * 37.3 + 0.13) < 0.5 ? -1.0 : 1.0;
        float tipDx = dxCells - (pl1.z >= 1.5 ? leanDir * 1.4 : 0.0);
        float dyCells = (texCoord.y - pl0.y) * resolution.y - arcHeightCells;
        float distCells = length(vec2(tipDx, dyCells));
        float tipWeight = 1.0 - smoothstep(0.6, 2.8, distCells);
        float groundCableWeight = (pl1.z >= 1.5 && wall[VERT_DISTANCE] <= 2)
          ? (1.0 - smoothstep(1.2, spanReach, abs(dxCells))) * 0.65
          : 0.0;
        float arcWeight = max(tipWeight, groundCableWeight) * faultIntensity;
        if (arcWeight > 0.01 &&
            random2d(vec2(fragCoord.x * 11.3 + float(i) * 3.7, iterNum * 1.43)) < 0.35 * arcWeight) {
          base[TEMPERATURE] += 0.42 * arcWeight;
          base[VY] += 0.008 * arcWeight;
          water[SMOKE] = min(water[SMOKE] + 0.16 * arcWeight, 2.2);
        }
      }
    }

    // Tornadoes: each active vortex is a vertical column rooted at the terrain
    // under its axis and capped at the cloud base. The imposed circulation is a
    // Rankine vortex — solid-body rotation inside the core and a 1/r skirt
    // outside — held together by cyclostrophic balance: the radial pressure
    // deficit (the integral of v²/r) pulls air inward and upward. In this
    // cross-section that renders as (a) boundary-layer inflow converging on the
    // axis, strongest at the surface, (b) an intense core updraft that grows
    // with height through the mid levels (vortex stretching, ∂w/∂z > 0 — the
    // mechanism that intensifies a real tornado), rolling off near the funnel
    // top so the core cannot catapult the whole cloud column through the
    // domain ceiling, (c) the cyclostrophic suction v²/r,
    // (d) debris lofted off the ground inside the circulation,
    // (e) a localized screen-plane swirl at the base (the dust dance), and
    // (f) pressure-deficit condensation of the local water vapor — the funnel
    // is condensation of real humidity, not a painted tube.
#ifndef DISABLE_TORNADO_BND
    if (tornadoCount > 0) {
      const float inflowGain = 0.018;      // horizontal convergence per iteration (kept measured so continuity lift doesn't form curl eddies)
      const float updraftGain = 0.008;     // core updraft per iteration (kept controlled to avoid excessive lifting & curl roll-up)
      const float cycloGain = 0.014;       // cyclostrophic (v²/r) inward acceleration
      const float debrisRate = 0.120;      // smoke injected at the tip (dust whirl, visible from range)
      const float debrisSmokeCap = 2.4;    // dust ceiling; >4 reads as fire in the display shader
      const float waterspoutMistRate = 0.1125; // 2.5x spray mist rate (was 0.045) so waterspout mist is clearly visible
      const float waterspoutMistCap = 3.0;     // 2.5x mist ceiling (was 1.2)
      const float TORNADO_SWIRL_SPIN = 0.5;   // counter-clockwise tangential speed as a fraction of the Rankine speed
      const float TORNADO_SWIRL_RELAX = 0.15; // per iteration, how fast the swirl relaxes toward that speed
      const float TORNADO_CORE_COOL = 1.5; // K per (cells/iteration)^2 of core wind, per iteration
      const float TORNADO_CORE_COOL_MAX = 8.0; // largest core cooling below the sounding, K
      const float TORNADO_VAPOR_FEED = 0.03; // vapour fed up the axis per iteration at full strength (units of water[TOTAL])
      const float condenseRate = 0.004;    // vortex pressure-deficit condensation per iteration (well under the 0.010 of the last cut, and far under the old 0.030 — a quarter of the background over-saturation weight; the funnel feeds the cloud, it does not pump it)
      for (int i = 0; i < tornadoCount; i++) {
        vec4 tornado = texelFetch(tornadoDataTex, ivec2(i, 0), 0);
        float strength = tornado.z;
        if (strength < 0.02)
          continue; // dying rope-out: only the visual shell survives
        float baseY = tornado.y;                 // texCoord of the ground under the axis
        float columnCells = max((tornado.w - baseY) * resolution.y, 1.0); // funnel height, in cells
        float dyCells = (texCoord.y - baseY) * resolution.y;
        if (dyCells < -0.5 || dyCells > columnCells + 2.0)
          continue; // below ground / above the funnel top
        float dx = texCoord.x - tornado.x;
        float dxCells = (tornadoWrapHorizontally ? mod(dx + 0.5, 1.0) - 0.5 : dx) * resolution.x;
        float rCells = abs(dxCells);
        // Funnel width is driven by its independent morphology size rather than
        // EF wind strength (only tapering when spinning up or roping out below 0.14).
        // Unbound standalone shader harnesses (0.0) retain the strength fallback.
        float funnelSizeParam = i == 0 ? tornadoFunnelSizes.x
                              : (i == 1 ? tornadoFunnelSizes.y
                              : (i == 2 ? tornadoFunnelSizes.z : tornadoFunnelSizes.w));
        float growth;
        if (funnelSizeParam > 0.0) {
          float activeShape = smoothstep(0.02, 0.14, clamp(strength, 0.0, 1.0));
          growth = mix(0.18 * funnelSizeParam, clamp(funnelSizeParam, 0.08, 1.0), activeShape);
        } else {
          growth = smoothstep(0.15, 0.85, clamp(strength, 0.0, 1.0));
        }
        float heightT = clamp(dyCells / columnCells, 0.0, 1.0);
        float vortFactor = clamp(vorticity / 0.005, 0.0, 4.0);
        float vortSizeBoost = vortFactor <= 1.0
          ? mix(0.82, 1.0, vortFactor)
          : mix(1.0, 1.45, clamp((vortFactor - 1.0) / 3.0, 0.0, 1.0));
        float vortStrengthMult = vortFactor <= 1.0
          ? mix(0.85, 1.0, vortFactor)
          : mix(1.0, 1.45, clamp((vortFactor - 1.0) / 3.0, 0.0, 1.0));
        float realTemp = potentialToRealT(base[TEMPERATURE]);
        float satCapacity = maxWater(realTemp);
        float dryness = clamp((water[TOTAL] - 0.90 * satCapacity) / max(0.60 * satCapacity, 1e-3), 0.0, 1.0);
        float condensationScale = 1.0 + 0.35 * max(dryness, smoothstep(0.45, 2.2, water[CLOUD]));
        float funnelSizeScale = vortSizeBoost * condensationScale;
        float baseCoreRadius = (funnelSizeParam > 0.0
          ? mix(2.2, 7.2, growth)
          : mix(1.4, 5.0, growth)) * funnelSizeScale;
        // The core radius does not widen with height: the funnel draws no height-widening cone.
        // Its width comes from the flow (inflow, lift, feed, condensation).
        float coreRadius = baseCoreRadius;
        float influenceCells = (funnelSizeParam > 0.0
          ? mix(6.5, 15.0, growth)
          : mix(5.2, 11.3, growth)) * funnelSizeScale;
        // Gust reach: the surface pull extends past the rotational influence
        // radius, out to TORNADO_GUST_REACH times it. Everything else stays
        // inside the influence radius.
        float gustCells = tornadoGustReachCells(strength, funnelSizeParam, vorticity);
        if (rCells > gustCells)
          continue;
        bool inCore = rCells <= influenceCells;
        float effectiveStrength = strength * vortStrengthMult;
        // Rankine vortex tangential profile: v = Vmax * r/Rc inside the core,
        // Vmax * Rc/r in the skirt
        float vTan = effectiveStrength * (rCells < coreRadius
                                          ? rCells / coreRadius
                                          : coreRadius / max(rCells, coreRadius));
        // Inflow layer: confined to the lowest ~35% of the column like a real
        // supercell boundary-layer inflow; smoothstep from 1 at the surface
        float inflowH = clamp(1.0 - dyCells / max(columnCells * 0.35, 3.0), 0.0, 1.0);
        inflowH = inflowH * inflowH * (3.0 - 2.0 * inflowH);
        float swirlSign = dxCells >= 0.0 ? 1.0 : -1.0;
        float violentBoost = 1.0 + 1.8 * smoothstep(0.48, 1.0, effectiveStrength);
        // (a) radial inflow: convergence into the axis
        if (inCore)
          base[VX] -= swirlSign * vTan * inflowGain * inflowH;
        // (c) cyclostrophic suction: v²/r toward the axis; entrains air even
        // above the surface layer, which is what drags debris cloud inward
        float cyclo = vTan * vTan / max(rCells, 0.8) * cycloGain * violentBoost * (0.35 + 0.65 * inflowH);
        if (inCore)
          base[VX] -= swirlSign * min(cyclo, 0.06);
        // (b) core updraft: ∂w/∂z > 0 through the lowest ~60% of the column
        // (the mechanism that tightens pre-existing rotation into a funnel),
        // bounded so excessive lifting does not trigger rolling curl vortices.
        float core = rCells < coreRadius
          ? 1.0 - 0.55 * (rCells / coreRadius) * (rCells / coreRadius)
          : pow(coreRadius / max(rCells, 0.0001), 1.7);
        core *= inCore ? 1.0 : 0.0;
        float stretch = mix(0.42, 1.05, heightT * heightT);
        stretch *= 1.0 - smoothstep(0.62, 1.0, heightT) * 0.62; // overshooting cap: the top of the funnel lifts slowest, not fastest
        // Relax toward a finite updraft instead of accelerating without limit.
        float targetUpdraft = 0.11 * effectiveStrength * core * stretch;
        base[VY] += min(effectiveStrength * updraftGain * core * stretch,
                        max(targetUpdraft - base[VY], 0.0));
        if (violentBoost > 1.01) {
          float violentUpdraftTarget = targetUpdraft * violentBoost;
          base[VY] += min(effectiveStrength * updraftGain * (violentBoost - 1.0) * core * stretch,
                          max(violentUpdraftTarget - base[VY], 0.0));
        }
        // Bound the column's total lift, not just the forced term: the moist
        // air this lift condenses releases latent heat that feeds back into
        // more lift, so an unbounded column would grow a cloud tower without
        // limit. Capped at 1.5x the design updraft for this funnel.
        if (inCore)
          base[VY] = min(base[VY], max(0.06, targetUpdraft * violentBoost * 1.5));
        // (e) localized swirl: the dust dance at the funnel's foot. A
        // counter-clockwise (cyclonic) spin about the axis whose tangential
        // speed relaxes toward a solid-body target, spin * Rankine speed. Only
        // the tangential part of the flow changes. The spin is confined to the
        // lowest ~2 cells, because higher up a screen-plane spin has a horizontal
        // part that would push the upper inflow outward on one flank.
        vec2 radial = vec2(dxCells, dyCells);
        float radLen = max(length(radial), 0.8);
        vec2 tangent = vec2(-radial.y, radial.x) / radLen;
        float swirlWeight = max(0.0, 1.0 - dyCells / 2.0);
        if (inCore && swirlWeight > 0.0 && rCells > 0.25) {
          float tangentNow = dot(base.xy, tangent);
          float tangentTarget = TORNADO_SWIRL_SPIN * vTan;
          base.xy += tangent * (tangentTarget - tangentNow) * TORNADO_SWIRL_RELAX * swirlWeight;
        }
        // (g) surface wind: the inflow layer is pulled toward the funnel's real
        // surface speed, 0.85 of the Rankine speed (tornadoSurfaceRaw). The
        // per-iteration gains above never got the flow near that speed, so the
        // core stayed far below the EF scale. The pull is one-sided: it only
        // accelerates air toward the axis and never removes ambient wind that
        // already points that way, so the storm's own flow and the suction above
        // the surface keep their sign. The rotation near the ground is (e).
        float windRelax = 0.20 * (1.0 - smoothstep(0.30, 0.90, heightT));
        windRelax *= clamp(effectiveStrength * 1.5, 0.0, 1.0);
        // The gust speed is the same one the damage rating reads (tornadoSurfaceRaw),
        // so it fades smoothly out to the gust reach.
        float vWind = tornadoSurfaceRaw(strength, rCells, funnelSizeParam, vorticity) / 0.85;
        float dvInflow = -swirlSign * vWind * 0.85 * inflowH - base[VX];
        base[VX] += (swirlSign > 0.0 ? min(dvInflow, 0.0) : max(dvInflow, 0.0)) * windRelax;
        // (f0) adiabatic cooling of the core: air that accelerates into the
        // vortex expands and cools by about v^2 / (2 cp) (Bernoulli). Cooler
        // air holds less vapour, so the core's own humidity condenses as it
        // spins up. The sink depends only on the wind, so it is bounded by the
        // wind speed, and latent heat from the condensate limits it.
        if (inCore) {
          // The cooling stops at TORNADO_CORE_COOL_MAX below the sounding at
          // this height; without that floor the core kept cooling for as long
          // as the funnel lived (-7.7, -11.8, -15.3 K at 300, 600, 900 steps).
          float coolRoom = max(base[TEMPERATURE] - (getInitialT(int(fragCoord.y)) - TORNADO_CORE_COOL_MAX), 0.0);
          float coolRate = TORNADO_CORE_COOL * vTan * vTan * core;
          base[TEMPERATURE] -= min(min(coolRate, 0.25), coolRoom);
        }
        // (f) vortex condensation: the pressure deficit in the core condenses
        // the local humidity — THIS is why the funnel is visible. The vapor the
        // Vapor Generator (and ordinary clouds) put into the air becomes the
        // funnel's wall cloud; when the feed is cut the cloud rains out and the
        // funnel vanishes on its own. Even a distinctly moist core only
        // condenses when it is actually SUPERSATURATED: the humidity weight is
        // zero below 90% of the local saturation capacity, half at 120%, and
        // only reaches full weight at 150% — a merely saturated cell condenses
        // a sixth of the full rate, far below the first two cuts (0.030, then
        // 0.010 with a 30%-capacity ramp). Capped by the uncondensed water
        // actually present, exactly as before.
        // Vapour feed: the funnel draws moist air up its axis. It is the vapour the funnel's cloud
        // is built from, so the cloud takes its shape from where the feed is lifted and cooled,
        // not from a prescribed radius. Stops once the axis is well above saturation.
        float liftHere = clamp(base[VY] / max(0.11 * effectiveStrength, 1e-3), 0.0, 1.0); // feed follows the lift actually present
        float feedWeight = (1.0 - smoothstep(0.5 * coreRadius, 1.5 * coreRadius, rCells))
                         * (1.0 - smoothstep(0.85 * columnCells, columnCells, dyCells)) * liftHere;
        if (water[TOTAL] < 1.3 * satCapacity)
          water[TOTAL] += TORNADO_VAPOR_FEED * strength * feedWeight;
        float uncondensed = max(water[TOTAL] - water[CLOUD], 0.0);
        // The funnel's own condensation has a ceiling: it fades out as the
        // cell's cloud water passes 0.30 and is gone by 0.60. Without it the
        // funnel keeps converting humidity into cloud for as long as it lives
        // (cloud mass rose without limit over 240 s). Ordinary cloud physics
        // is untouched.
        float condenseRoom = 1.0 - smoothstep(0.30, 0.60, water[CLOUD]);
        float condense = min(strength * core * dryness * condenseRate * condenseRoom, uncondensed);
        water[CLOUD] += condense;
        if (vortStrengthMult > 1.0) {
          float extraVortCondense = condense * (vortStrengthMult - 1.0) * 0.65;
          water[CLOUD] += min(extraVortCondense * condenseRoom, max(uncondensed - condense, 0.0));
        }
        // Rain-out sink: 5% of the funnel's cloud water falls out each
        // iteration, plus a quarter of any excess above 0.40. Condensation
        // balances this sink, so the cloud reaches a steady value. This is what keeps the
        // total funnel cloud bounded over a long run; the condensation fade
        // above only limits how much each cell gains.
        float rainOut = water[CLOUD] * 0.05 + max(water[CLOUD] - 0.40, 0.0) * 0.25;
        water[CLOUD] -= rainOut;
        water[TOTAL] -= rainOut;
        if (!inCore) {
          // Outside the influence radius the gust only moves air; it adds no
          // debris or mist. (The condensation above follows the smooth core profile.)
          continue;
        }
        // (d) debris: dust lofted off the surface within the circulation,
        // carried by the existing smoke field (advection, rain-out, lighting).
        // Spread over the lowest ~22% of the column so the dust whirls visibly.
        // A funnel is dust, not flame — but the display shader renders smoke
        // above ~4 as fire, so the debris column is capped at the same 2.4 the
        // wind-blown-dust path uses. The cap applies only to how much debris
        // this pass adds, never to smoke the cell already holds: a real fire
        // under the funnel is neither smothered nor amplified.
        float debrisHeight = max(columnCells * 0.22, 3.0);
        if (dyCells < debrisHeight) {
          float groundFactor = clamp(1.0 - dyCells / debrisHeight, 0.0, 1.0);
          float loft = vTan * (inflowH + swirlWeight * 0.6) + 0.30 * strength * groundFactor;
          // Identify the surface directly under the vortex, not under each
          // affected pixel: a spout crossing a shoreline stays coherent.
          ivec2 root = ivec2(clamp(int(tornado.x * resolution.x), 0, int(resolution.x) - 1),
                             clamp(int(floor(baseY * resolution.y + 0.5)) - 1, 0, int(resolution.y) - 1));
          ivec4 rootWall = texelFetch(wallTex, root, 0);
          if (rootWall[DISTANCE] != 0 && rootWall[VERT_DISTANCE] > 0) {
            root.y = clamp(root.y - rootWall[VERT_DISTANCE], 0, int(resolution.y) - 1);
            rootWall = texelFetch(wallTex, root, 0);
          }
          int surfaceType = rootWall[TYPE];
          bool waterspout = surfaceType == WALLTYPE_WATER || surfaceType == WALLTYPE_SUPER_LAKE;
          if (waterspout) {
            // Spray is represented by the existing advected precipitation
            // visualization field, never smoke/fire or a new full-screen pass.
            float mistHeadroom = max(waterspoutMistCap - water[PRECIPITATION], 0.0);
            water[PRECIPITATION] += min(strength * waterspoutMistRate * (0.35 + loft) * groundFactor, mistHeadroom);
          } else {
            float debrisHeadroom = max(debrisSmokeCap - water[SMOKE], 0.0);
            water[SMOKE] += min(strength * debrisRate * (0.35 + loft) * groundFactor, debrisHeadroom);
          }
        }
      }
    }
#endif

    if (nextToWall) {
      if (wall[TYPE] != WALLTYPE_WATER && wall[TYPE] != WALLTYPE_SUPER_LAKE) { // any land
        float lightPower = 0.0;

        if (wallX0Ym[DISTANCE] == 0)
          lightPower += max(light[SUNLIGHT] * cos(sunAngle), 0.0); // Light power per horizontal surface area;

        if (wallXmY0[DISTANCE] == 0)
          lightPower += max(light[SUNLIGHT] * sin(sunAngle), 0.0); // Light power on right phasing vertical wall

        if (wallXpY0[DISTANCE] == 0)
          lightPower += max(light[SUNLIGHT] * sin(-sunAngle), 0.0); // Light power on left phasing vertical wall

        float albedoTotal = 1.0;

        if (isGroundWall(wall[TYPE])
#ifndef DISABLE_BUILT_WALLS_BND
            || wall[TYPE] == WALLTYPE_FIRE
#endif
        ) {
          float albedoSoil = map_rangeC(soilMoisture, 0., 20., ALBEDO_DRYSOIL, ALBEDO_WETSOIL);
          albedoSoil = map_rangeC(snowCover, 0.0, fullWhiteSnowHeight, albedoSoil, ALBEDO_SNOW);                         // add snow albedo
          float fullVegetationAlbedo = map_range(snowCover, 0., fullWhiteSnowHeight, ALBEDO_FOREST, ALBEDO_SNOW_FOREST); // the albedo of full tree height with snow taken into account
          albedoTotal = map_range(float(wallX0Ym[VEGETATION]), 0., 127., albedoSoil, fullVegetationAlbedo);
        }
#ifndef DISABLE_BUILT_WALLS_BND
        else if (wall[TYPE] == WALLTYPE_URBAN) {
          albedoTotal = ALBEDO_URBAN;
        } else if (wall[TYPE] == WALLTYPE_INDUSTRIAL) {
          albedoTotal = ALBEDO_INDUSTRIAL;
        } else if (wall[TYPE] == WALLTYPE_RUNWAY) {
          albedoTotal = ALBEDO_RUNWAY;
        }
#endif

        lightPower *= (1. - albedoTotal);
        if (wall[TYPE] == WALLTYPE_SUPER_LAND)
          lightPower *= SUPER_LAND_SUN_MULT; // super land absorbs 10x the sunlight
        lightPower *= lightHeatingConst;
        base[TEMPERATURE] += lightPower; // sun heating land
      }
    }

    if (!nextToWall) { // not next to wall

      // find nearest wall
      int nearest = 255;
      // int nearestType = 0; // not used, type is only extended vertically now
      if (wallX0Ym[DISTANCE] < nearest) {
        nearest = wallX0Ym[DISTANCE];
        //   nearestType = wallX0Ym[TYPE];
      }
      if (wallX0Yp[DISTANCE] < nearest) {
        nearest = wallX0Yp[DISTANCE];
        //  nearestType = wallX0Yp[TYPE];
      }
      if (wallXmY0[DISTANCE] < nearest) {
        nearest = wallXmY0[DISTANCE];
        //  nearestType = wallXmY0[TYPE];
      }
      if (wallXpY0[DISTANCE] < nearest) {
        nearest = wallXpY0[DISTANCE];
        //   nearestType = wallXpY0[TYPE];
      }

      wall[DISTANCE] = nearest + 1; // add one to dist to wall
                                    // wall[TYPE] = nearestType;     // type = type of nearest wall
    }

#define surfaceWindSmootingDist 5

    if (wall[VERT_DISTANCE] <= surfaceWindSmootingDist) { // above surface

      if (wall[VERT_DISTANCE] == 1) {
        float surfaceDrag = 0.0015; // water or runway
#ifndef DISABLE_BUILT_WALLS_BND
        if (wall[TYPE] == WALLTYPE_URBAN)
          surfaceDrag = 0.040;
        else if (isGroundWall(wall[TYPE]) || wall[TYPE] == WALLTYPE_FIRE)
          surfaceDrag = map_rangeC(float(wall[VEGETATION]), 50., 127., 0.0015, 0.020);
#else
        if (isGroundWall(wall[TYPE]))
          surfaceDrag = map_rangeC(float(wall[VEGETATION]), 50., 127., 0.0015, 0.020);
#endif

        // base[VX] *= 1. - surfaceDrag;                        // surface drag
        base[VX] -= abs(base[VX]) * base[VX] * surfaceDrag * 50.; // quadratic surface drag
      }

      // Smoothing near surface

      if (/*wallX0Yp[VERT_DISTANCE] != 0 && */ wallX0Yp[VERT_DISTANCE] <= surfaceWindSmootingDist) { // above
        exchangeWith(texCoordX0Yp);
      }

      if (wallX0Ym[VERT_DISTANCE] > 0 /* && wallX0Ym[1] <= wallManhattanInfluence*/) { // below
        exchangeWith(texCoordX0Ym);
      }

      // Microburst & strong convective outflow: intense rain/hail downdrafts
      // chill sub-cloud air slightly and loft dust curls over land or spray
      // mist over water. Quiet flows (<0.14 horizontal, >-0.025 vertical) stay
      // completely untouched.
      if (water[PRECIPITATION] > 0.18 && base[VY] < -0.025 && wall[VERT_DISTANCE] >= 2) {
        base[VY] -= min((water[PRECIPITATION] - 0.18) * 0.005, 0.012);
        float realTempMicro = potentialToRealT(base[TEMPERATURE]);
        if (realTempMicro > 273.15) {
          float satCap = maxWater(realTempMicro);
          float subsat = clamp((satCap - water[TOTAL]) / max(satCap, 1e-3), 0.0, 1.0);
          base[TEMPERATURE] -= min(water[PRECIPITATION] * subsat * 0.006, 0.020);
        }
      }
      float gustExcess = max(abs(base[VX]) - 0.14, 0.0);
      float downdraftImpact = wall[VERT_DISTANCE] <= 3 ? max(-base[VY] - 0.035, 0.0) : 0.0;
      float burstLift = gustExcess * 0.14 + downdraftImpact * 0.25;
      if (burstLift > 0.0) {
        if (wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE) {
          water[PRECIPITATION] = min(water[PRECIPITATION] + burstLift * 0.90, 2.5);
        } else if (wall[TYPE] != WALLTYPE_FIRE) {
          float surfaceMoist = texture(waterTex, texCoordX0Ym)[SOIL_MOISTURE];
          float dustScale = mix(1.0, 0.25, clamp(surfaceMoist / 15.0, 0.0, 1.0));
          water[SMOKE] = min(water[SMOKE] + burstLift * dustScale, 2.4);
        }
      }
    }

    if (wall[VERT_DISTANCE] <= 8) { // within height of buildings


      const float influenceDevider = float(wallVerticalInfluence); // devide by how many cells it's aplied to

      wall[VEGETATION] = wallX0Ym[VEGETATION];                     // vegetation is copied from below

      // base[PRESSURE] *= 0.995; // 0.999

      // base[PRESSURE]  += 0.001; // add air pressure at the suface. makes air rise everywhere and creates huge cells

      vec4 waterInSurface = texture(waterTex, texCoordX0Ym);

      switch (wall[TYPE]) {
#ifndef DISABLE_BUILT_WALLS_BND
      case WALLTYPE_FIRE:
        if (wall[VERT_DISTANCE] == 1) { // forest fire & one above surface
          float fireIntensity = calcFireIntensity(wall[VEGETATION], waterInSurface[SOIL_MOISTURE], water[PRECIPITATION]);

          fireIntensity = max(fireIntensity, 0.);
          base[TEMPERATURE] += fireIntensity;   // heat
          water[SMOKE] += fireIntensity * 2.0;  // smoke
          water[TOTAL] += fireIntensity * 0.50; // extra water from burning trees, both from water in the wood and from burning of hydrogen and hydrocarbons
        }
        // nobreak!
      case WALLTYPE_INDUSTRIAL:
        if (wall[TYPE] == WALLTYPE_INDUSTRIAL) { // exclude WALLTYPE_FIRE
          int texFragX = int(fragCoord.x) % 80;

          float coolingSpotWeight = 0.0;
          if (wall[VERT_DISTANCE] == 5) {
            if (texFragX == 18 || texFragX == 22)
              coolingSpotWeight = 1.0;
            else if (texFragX == 17 || texFragX == 19 || texFragX == 21 || texFragX == 23)
              coolingSpotWeight = 0.15; // +30% bigger emitting spot per cooling tower (1.0 -> 1.30)
          }
          if (coolingSpotWeight > 0.0) { // cooling towers
            water[TOTAL] += 25.0 * coolingSpotWeight; // 10x previous 2.5 vapor output
            // base[TEMPERATURE] += 0.02;
            base.xy *= mix(1.0, 0.5, coolingSpotWeight);
            base.y += 0.05 * coolingSpotWeight;
          } else {
            float stackSpotWeight = 0.0;
            if (wall[VERT_DISTANCE] == 6) {
              if (texFragX == 29)
                stackSpotWeight = 1.0;
              else if (texFragX == 28 || texFragX == 30)
                stackSpotWeight = 0.15; // +30% bigger emitting spot on smoke stack (1.0 -> 1.30)
            }
            if (stackSpotWeight > 0.0) { // smoke stack
              water[SMOKE] += 0.01 * stackSpotWeight;
              base[TEMPERATURE] += 0.02 * stackSpotWeight;
              base.xy *= mix(1.0, 0.5, stackSpotWeight);
            }
          }
        }
        // nobreak!
      case WALLTYPE_URBAN:
        water[SMOKE] += 0.000002; // Urban produces smog
        // nobreak!
#endif
      case WALLTYPE_SUPER_LAND: // super land: the land rule with more evaporation
      case WALLTYPE_LAND:
        if (wall[VERT_DISTANCE] <= wallVerticalInfluence) {
          float realTemp = potentialToRealT(base[TEMPERATURE]);
          float evaporation = calcEvaporation(realTemp, water[TOTAL], float(wall[VEGETATION]), waterInSurface[SOIL_MOISTURE]) / influenceDevider
            * (wall[TYPE] == WALLTYPE_SUPER_LAND ? SUPER_LAND_EVAP_MULT : 1.0);

          water[TOTAL] += evaporation;
          base[TEMPERATURE] -= evaporation * evapHeat * 0.5;                                // evaporative cooling (half the real value, to prevent boring non convective conditions)

          if (wall[VEGETATION] < 10 && water[SOIL_MOISTURE] < 5.0) {                        // Dry desert area
            water[SMOKE] = min(water[SMOKE] + (max(abs(base[VX]) - 0.12, 0.) * 0.15), 2.4); // Dust blowing up with wind
          }
        }
        break;
      case WALLTYPE_SUPER_LAKE: // super lake: fall through with 10x the exchange rates
      case WALLTYPE_WATER:
      {
        float waterMult = wall[TYPE] == WALLTYPE_SUPER_LAKE ? 10.0 : 1.0; // 10x heat exchange, 10x evaporation
        if (wall[VERT_DISTANCE] <= wallVerticalInfluence) {
          float realTemp = potentialToRealT(base[TEMPERATURE]);
          float LocalWaterTemperature = texture(baseTex, texCoordX0Ym)[TEMPERATURE];                                       // water temperature
          base[TEMPERATURE] += (LocalWaterTemperature - realTemp - 1.0) / influenceDevider * waterHeatExchangeRate * waterMult;        // air heated or cooled by water

          water[TOTAL] += max((maxWater(LocalWaterTemperature) - water[TOTAL]) * waterEvaporation * waterMult / influenceDevider, 0.); // water evaporating
        }
        break;
      }
      }
    }
  } else {                                                                 // this is wall

    wall[VERT_DISTANCE] = wallX0Yp[VERT_DISTANCE] - 1;                     // height below ground is counted

    if (wall[VERT_DISTANCE] < 0) {                                         // below surface
      water.gba = texture(waterTex, texCoordX0Yp).gba;                     // ground hail, soil moisture and snow copied from above
      wall[VEGETATION] = wallX0Yp[VEGETATION];                             // vegetation is copied from above
      if (wallX0Yp[DISTANCE] == 0 && (wallX0Yp[TYPE] == WALLTYPE_WATER || wallX0Yp[TYPE] == WALLTYPE_SUPER_LAKE)) {
        wall[VEGETATION] = 0;                                              // the lake floor carries no fuel: nothing under water can catch fire
        if (wall[TYPE] == WALLTYPE_FIRE)
          wall[TYPE] = WALLTYPE_LAND;                                      // bed under a lake is never on fire (old saves, painted-over burns)
      }

      if (wallX0Yp[DISTANCE] == 0) {                                       // if above is wall
        if (wallX0Yp[TYPE] != WALLTYPE_WATER && wallX0Yp[TYPE] != WALLTYPE_SUPER_LAKE) { // above is not water
          wall[TYPE] = wallX0Yp[TYPE];                                     // copy walltype from above
        } else if (wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE) { // this is water
                                                                           //   wall[TYPE] = wallX0Yp[TYPE];                                     // land can't be over water. copy walltype from above
          base[TEMPERATURE] = texture(baseTex, texCoordX0Yp)[TEMPERATURE]; // copy water temperature from above
        }
      }

    } else if (wall[VERT_DISTANCE] == 0) { // at/in surface layer

      vec4 waterX0Yp = texture(waterTex, texCoordX0Yp);
      vec4 baseAboveSurface = texture(baseTex, texCoordX0Yp);

#ifndef DISABLE_PRECIP_BND
      vec3 precipDeposition = texture(precipDepositionTex, texCoord).xyz;
      if (fixedPointFeedback)
        precipDeposition *= vec3(precipFixedDepositionScale);
#else
      vec3 precipDeposition = vec3(0.0);
#endif

      // A stroke to the crown of a tree (vegetation 51..127 is the tree tier):
      // a direct strike ALWAYS consumes the crown. Only about one strike in ten
      // also sets the cell alight — and an intense burst (superbolt/hyperbolt)
      // NEVER ignites at all: it blows the crown apart outright. The fire
      // lottery hashes the strike itself, so the outcome is stable and the
      // same whether the cell is visited before or after the strike's other
      // frames. Fires that do start then run the ordinary fire mechanics.
      if (treeStruck && wall[VERT_DISTANCE] == 0 && wall[VEGETATION] >= 51) {
        if (!treeBurst && wall[TYPE] == WALLTYPE_LAND && strikeFireHash < 0.1)
          wall[TYPE] = WALLTYPE_FIRE;   // 1-in-10 direct strikes also ignite the crown
        else
          wall[VEGETATION] = 0;         // the crown is consumed outright — no crown, no fire
      }

      // Downed or fault-arcing power lines can ignite dry brush/trees underneath.
      if (powerLineCount > 0 && wall[VERT_DISTANCE] == 0 &&
          wall[TYPE] == WALLTYPE_LAND && wall[VEGETATION] >= 25) { // ordinary land only: super land does not burn
        float arcIgniteProb = 0.0;
        for (int i = 0; i < powerLineCount; i++) {
          vec4 pl1 = texelFetch(powerLineDataTex, ivec2(i, 1), 0);
          if (pl1.z < 0.5 && pl1.w <= 0.12)
            continue;
          vec4 pl0 = texelFetch(powerLineDataTex, ivec2(i, 0), 0);
          float dxCells = abs((mod(texCoord.x - pl0.x + 0.5, 1.0) - 0.5) * resolution.x);
          float dyCells = abs((texCoord.y - pl0.y) * resolution.y);
          float igniteRadius = pl1.z >= 1.5 ? 4.2 : 2.2;
          if (dxCells <= igniteRadius && dyCells <= 2.5) {
            float proximity = 1.0 - smoothstep(0.4, igniteRadius, dxCells);
            float faultPower = max(pl1.w, pl1.z >= 1.5 ? 0.65 : 0.25);
            arcIgniteProb = max(arcIgniteProb, proximity * faultPower);
          }
          if (pl1.z >= 1.5 && pl0.w >= 0.0) {
            float spanDx = mod(pl0.z - pl0.x + 0.5, 1.0) - 0.5;
            float tip1X = mod(pl0.x + 0.32 * spanDx, 1.0);
            float tip2X = mod(pl0.x + 0.68 * spanDx, 1.0);
            float dTip1 = abs((mod(texCoord.x - tip1X + 0.5, 1.0) - 0.5) * resolution.x);
            float dTip2 = abs((mod(texCoord.x - tip2X + 0.5, 1.0) - 0.5) * resolution.x);
            float dMinTip = min(dTip1, dTip2);
            if (dMinTip <= 3.0 && dyCells <= 3.0) {
              float tipProx = 1.0 - smoothstep(0.3, 3.0, dMinTip);
              arcIgniteProb = max(arcIgniteProb, tipProx * max(pl1.w, 0.55));
            }
          }
        }
        if (arcIgniteProb > 0.05) {
          float potentialFire = calcFireIntensity(wall[VEGETATION], water[SOIL_MOISTURE], waterX0Yp[PRECIPITATION]);
          if (potentialFire >= minimalFireIntensity &&
              random2d(vec2(fragCoord.x * 17.3 + 2.1, iterNum * 2.37)) < arcIgniteProb * 0.045) {
            wall[TYPE] = WALLTYPE_FIRE;
          }
        }
      }

      // Direct tornado damage on the surface. The wind is the funnel's own surface
      // wind (tornadoSurfaceRaw, the same profile the forcing uses), so ambient
      // storm wind never bends trees or drops buildings; only a funnel does.
      //   bent trees and stripped foliage   from about 55 mph
      //   uprooted trees                    from about 90 mph
      //   buildings damaged                 from about 105 mph
      //   buildings destroyed (rubble)      from about 135 mph, a few per cent a step
      float tornadoSurfaceDamage = 0.0;
      float structDestroy = 0.0;
#ifndef DISABLE_TORNADO_BND
      float windScale = mphPerRaw > 0.0 ? mphPerRaw : 311.0;
      float tornadoWindMph = 0.0;
      for (int i = 0; i < tornadoCount; i++) {
        vec4 t = texelFetch(tornadoDataTex, ivec2(i, 0), 0);
        if (t.z < 0.12)
          continue;
        if (abs(texCoord.y - t.y) * resolution.y > 2.5)
          continue;
        float fParam = i == 0 ? tornadoFunnelSizes.x
                     : (i == 1 ? tornadoFunnelSizes.y
                     : (i == 2 ? tornadoFunnelSizes.z : tornadoFunnelSizes.w));
        float tDx = texCoord.x - t.x;
        float rCells = abs((tornadoWrapHorizontally ? mod(tDx + 0.5, 1.0) - 0.5 : tDx) * resolution.x);
        tornadoWindMph = max(tornadoWindMph, tornadoSurfaceRaw(t.z, rCells, fParam, vorticity) * windScale);
      }
      float treeBend = smoothstep(55.0, 80.0, tornadoWindMph);
      float treeUproot = smoothstep(90.0, 115.0, tornadoWindMph);
      float structDamage = smoothstep(105.0, 135.0, tornadoWindMph);
      structDestroy = smoothstep(135.0, 165.0, tornadoWindMph);
      tornadoSurfaceDamage = structDamage;
      if (wall[VEGETATION] > 50) {
        float roll = random2d(vec2(fragCoord.x * 13.7 + 0.3, iterNum * 1.91));
        if (treeUproot > 0.0 && roll < treeUproot * 0.06)
          wall[VEGETATION] = 15;
        else if (treeBend > 0.0 && roll < treeBend * 0.12)
          wall[VEGETATION] = max(wall[VEGETATION] - 6, 51);
      }
      if ((wall[TYPE] == WALLTYPE_URBAN || wall[TYPE] == WALLTYPE_INDUSTRIAL) && structDestroy > 0.0 &&
          random2d(vec2(fragCoord.x * 7.1 + 1.7, iterNum * 3.13)) < structDestroy * 0.015) {
        wall[TYPE] = WALLTYPE_LAND;  // rubble: the building is gone and the cell is ground
        wall[VEGETATION] = min(wall[VEGETATION], 15);
      }
#endif

      switch (wall[TYPE]) {
#ifndef DISABLE_BUILT_WALLS_BND
      case WALLTYPE_RUNWAY:
        if (base[TEMPERATURE] < 100.0 || base[TEMPERATURE] > 1000.0)
          base[TEMPERATURE] = 1000.0;
        base[TEMPERATURE] = max(base[TEMPERATURE] - precipDeposition[HAIL_DEPOSITION] * (1.0 + length(baseAboveSurface.xy) * 4.0) * 18.0 - tornadoSurfaceDamage * 2.2, 100.0);
        water[GROUND_HAIL] = clamp(water[GROUND_HAIL] + precipDeposition[HAIL_DEPOSITION] * snowMassToHeight * 0.75, 0.0, 2000.0);
        water[SNOW] = clamp(water[SNOW] + precipDeposition[SNOW_DEPOSITION] * snowMassToHeight, 0.0, 4000.0);
        break;
      case WALLTYPE_INDUSTRIAL:
        wall[VEGETATION] = min(wall[VEGETATION], 15); // limit vegetation in industrial areas
      case WALLTYPE_URBAN:
        wall[VEGETATION] = min(wall[VEGETATION], 75); // limit vegetation in urban areas
        if (wall[TYPE] == WALLTYPE_INDUSTRIAL || wall[TYPE] == WALLTYPE_URBAN) {
          if (base[TEMPERATURE] < 100.0 || base[TEMPERATURE] > 1000.0)
            base[TEMPERATURE] = 1000.0;
          base[TEMPERATURE] = max(base[TEMPERATURE] - precipDeposition[HAIL_DEPOSITION] * (1.0 + length(baseAboveSurface.xy) * 4.0) * 18.0 - tornadoSurfaceDamage * 2.2, 100.0);
        }
      case WALLTYPE_FIRE:
        if (wall[TYPE] == WALLTYPE_FIRE) {            // extra check to make sure it's not urban
          float fireIntensity = calcFireIntensity(wall[VEGETATION], water[SOIL_MOISTURE], waterX0Yp[PRECIPITATION]);

          if (fireIntensity < minimalFireIntensity) { // fire goes out
            wall[TYPE] = WALLTYPE_LAND;               // turn off fire
          } else if (int(iterNum) % (int(10. / fireIntensity) + 1) == 0) {
            wall[VEGETATION] -= 1;                    // reduce vegetation
            if (wall[VEGETATION] < 10)
              wall[TYPE] = WALLTYPE_LAND;             // turn off fire
          }
        }
#endif
      case WALLTYPE_SUPER_LAND: // super land: the land rule with more moisture storage and evaporation
      case WALLTYPE_LAND:                                                                                          // no break,can also be fire or urban:
        float soilStorage = wall[TYPE] == WALLTYPE_SUPER_LAND ? SUPER_LAND_MOISTURE_MULT : 1.0;
        water[SOIL_MOISTURE] = clamp(water[SOIL_MOISTURE] + precipDeposition[RAIN_DEPOSITION] * depositionMassToSoilWaterMm * soilStorage, 0.0, 1000.0);
        water[SNOW] = clamp(water[SNOW] + precipDeposition[SNOW_DEPOSITION] * snowMassToHeight, 0.0, 4000.0);      // snow accumulation in cm
        water[GROUND_HAIL] = clamp(water[GROUND_HAIL] + precipDeposition[HAIL_DEPOSITION] * snowMassToHeight * 0.75, 0.0, 2000.0);


        float realTempAboveSurface = potentialToRealT(baseAboveSurface[TEMPERATURE], texCoordX0Yp.y);

        float evaporation = calcEvaporation(realTempAboveSurface, waterX0Yp[TOTAL], float(wall[VEGETATION]), water[SOIL_MOISTURE]) * 0.10
          * (wall[TYPE] == WALLTYPE_SUPER_LAND ? SUPER_LAND_EVAP_MULT : 1.0);

        water[SOIL_MOISTURE] -= evaporation;


        if (int(iterNum) % 100 == 0) { // snow and soil moisture smoothing
          vec4 lightAboveSurface = texture(lightTex, texCoordX0Yp); // sample cell above surface

          // average out snow cover
          const float snowSmoothingRate = 0.02; // max 0.9
          const float moistureSmoothingRate = 0.02;

          float numNeighbors = 0.;
          float totalNeighborSnow = 0.0;
          float totalNeighborHail = 0.0;
          float totalNeighborSoilMoisture = 0.0;

          if (wallXmY0[VERT_DISTANCE] == 0 && (isGroundWall(wallXmY0[TYPE]) || wallXmY0[TYPE] == WALLTYPE_URBAN)) {
            vec4 neighborWater = texture(waterTex, texCoordXmY0);
            totalNeighborSnow += neighborWater[SNOW];
            totalNeighborHail += neighborWater[GROUND_HAIL];
            totalNeighborSoilMoisture += neighborWater[SOIL_MOISTURE];
            numNeighbors += 1.;
          }
          if (wallXpY0[VERT_DISTANCE] == 0 && (isGroundWall(wallXpY0[TYPE]) || wallXpY0[TYPE] == WALLTYPE_URBAN)) {
            vec4 neighborWater = texture(waterTex, texCoordXpY0);
            totalNeighborSnow += neighborWater[SNOW];
            totalNeighborHail += neighborWater[GROUND_HAIL];
            totalNeighborSoilMoisture += neighborWater[SOIL_MOISTURE];
            numNeighbors += 1.;
          }
          if (numNeighbors > 0.) { // prevent devide by 0
            float avgNeighborSnow = totalNeighborSnow / numNeighbors;
            water[SNOW] += (avgNeighborSnow - water[SNOW]) * snowSmoothingRate;

            float avgNeighborHail = totalNeighborHail / numNeighbors;
            water[GROUND_HAIL] += (avgNeighborHail - water[GROUND_HAIL]) * snowSmoothingRate;

            float avgNeighborSoilMoisture = totalNeighborSoilMoisture / numNeighbors;
            water[SOIL_MOISTURE] += (avgNeighborSoilMoisture - water[SOIL_MOISTURE]) * moistureSmoothingRate;
          }

          // dynamic vegetation

          int vegetationGrowthRate = int(water[SOIL_MOISTURE] * sqrt(lightAboveSurface[SUNLIGHT]) * 0.01);

          if (vegetationGrowthRate > 0 && int(iterNum) % ((100 / vegetationGrowthRate) * 100) == 0) {      // growth interval
            if (int(map_rangeC(realTempAboveSurface, CtoK(0.0), CtoK(25.0), 0., 127.)) > wall[VEGETATION]) // limit vegetation growth at lower temperatures
              wall[VEGETATION] = min(wall[VEGETATION] + 1, 127); // stay inside the Int8 vegetation channel
          }

          int subInterval = int(iterNum) / 100;

          if (subInterval % (int(water[SOIL_MOISTURE] * 0.1 + water[SNOW] * 0.5) + 10) == 0 && wall[VEGETATION] >= minimalFireVegetation &&
              wallX0Yp[TYPE] != WALLTYPE_WATER && wallX0Yp[TYPE] != WALLTYPE_SUPER_LAKE &&   // land buried under a water wall is never ignited
              (wallXmY0[TYPE] == WALLTYPE_FIRE || wallXpY0[TYPE] == WALLTYPE_FIRE || waterX0Yp[SMOKE] > 4.5)) { // if left or right is on fire or fire is blowing over
            wall[TYPE] = WALLTYPE_FIRE;                                                                                               // spread fire
          }
          //}
        }
        break;
      case WALLTYPE_SUPER_LAKE: // super lake: same body, 10x heat sensitivity
      case WALLTYPE_WATER:
      {
        float waterMult = wall[TYPE] == WALLTYPE_SUPER_LAKE ? 10.0 : 1.0; // 10x evaporation, 10x heat exchange

        const float waterTempUpdateInterval = 20.0; // Update less often but with bigger value to reduce rounding error

        if (dynamicWaterTemperature >= 1.0 && mod(iterNum, waterTempUpdateInterval) < 0.5) {
          vec4 lightAboveSurface = texture(lightTex, texCoordX0Yp); // sample cell above surface

          // average out temperature
          float numNeighbors = 0.;
          float totalNeighborTemp = 0.0;

          if (wallXmY0[TYPE] == WALLTYPE_WATER || wallXmY0[TYPE] == WALLTYPE_SUPER_LAKE) { // left is water
            totalNeighborTemp += texture(baseTex, texCoordXmY0)[TEMPERATURE];
            numNeighbors += 1.;
          }
          if (wallXpY0[TYPE] == WALLTYPE_WATER || wallXpY0[TYPE] == WALLTYPE_SUPER_LAKE) { // right is water
            totalNeighborTemp += texture(baseTex, texCoordXpY0)[TEMPERATURE];
            numNeighbors += 1.;
          }
          if (numNeighbors > 0.) { // prevent devide by 0
            float avgNeighborTemp = totalNeighborTemp / numNeighbors;
            base[TEMPERATURE] += (avgNeighborTemp - base[TEMPERATURE]) * 0.10;
          }
          if (base[TEMPERATURE] > 500.0) { // set water temperature for older savefiles
            base[TEMPERATURE] = CtoK(25.0);
          }

          float airTemperature = potentialToRealT(baseAboveSurface[TEMPERATURE], texCoordX0Yp.y);

          float netWaterHeating = 0.0;
          netWaterHeating += (airTemperature - base[TEMPERATURE]) * waterHeatExchangeRate * waterMult; // water heated or cooled by the air above

          netWaterHeating -=
            max((maxWater(base[TEMPERATURE]) - waterX0Yp[TOTAL]) * waterEvaporation * waterMult, 0.) * evapHeat * 0.5; // evaporative cooling (half the real value, to prevent boring non convective conditions)

          float lightPower = max(lightAboveSurface[SUNLIGHT] * cos(sunAngle), 0.0);                        // Light power per horizontal surface area;

          lightPower *= (1. - ALBEDO_WATER);
          lightPower *= lightHeatingConst;
          netWaterHeating += lightPower * waterMult; // sun heating water


          netWaterHeating += lightAboveSurface[NET_HEATING] * waterMult; // IR heating/cooling effect

          base[TEMPERATURE] += netWaterHeating / waterHeatCapacity * waterTempUpdateInterval;
        }

        base[TEMPERATURE] = clamp(base[TEMPERATURE], CtoK(0.0), CtoK(maxWaterTemp)); // limit water temperature range

        wall[VEGETATION] = 20;
        water[GROUND_HAIL] = 0.0;
        water[SOIL_MOISTURE] = 100.0;
        water[SNOW] = 0.0;
        }
        break;
      }
    }
  }

  stabilizeBaseState(base);
  if (wall[DISTANCE] != 0) {
    stabilizeAirWaterState(water);
  } else {
    water[GROUND_HAIL] = finiteClamp(water[GROUND_HAIL], 0.0, 0.0, 2000.0);
    water[SOIL_MOISTURE] = finiteClamp(water[SOIL_MOISTURE], 0.0, 0.0, 10000.0);
    water[SNOW] = finiteClamp(water[SNOW], 0.0, 0.0, 40000.0);
  }
} // main
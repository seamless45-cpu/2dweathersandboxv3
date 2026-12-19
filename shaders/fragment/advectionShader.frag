#version 300 es
precision highp float;
precision highp sampler2D;
precision highp isampler2D;

in vec2 fragCoord;

in vec2 texCoord;
in vec2 texCoordXmY0; // left
in vec2 texCoordX0Ym; // down
in vec2 texCoordXpY0; // right
in vec2 texCoordX0Yp; // up

in vec2 texCoordXmYp; // left up
in vec2 texCoordXpYm; // right down

uniform sampler2D baseTex;
uniform sampler2D waterTex;
uniform isampler2D wallTex;

uniform vec4 userInputValues; // xpos    Ypos     intensity     Brush Size

#define BRUSH_INTENSITY 2
#define BRUSH_SIZE 3

uniform bool wholeWidthBrush;
uniform float wholeWidthBrushWidth;
uniform float windPushVelocity;
uniform float windPushDirection;
uniform bool windPushSetTemperature;
uniform float windPushAirTemperatureC;
uniform bool windPushSetHumidity;
uniform float windPushRelativeHumidity;
uniform float windPushWidth;
uniform float windPushDepth;
uniform vec2 userInputMove;  // moveX  moveY
uniform int userInputType;   // 0 = nothing 	1 = temp ... 23 = precipitation

uniform vec4 airplaneValues; // xpos   Ypos   throttle   fire

uniform bool wrapHorizontally;

uniform float dryLapse;
uniform float evapHeat;
uniform float meltingHeat;
uniform float condensationRate;

uniform float globalEffectsStartAlt;
uniform float globalEffectsEndAlt;
uniform float globalDrying;
uniform float globalHeating;
uniform float soundingForcing;
uniform float waterTemperature;

layout(location = 0) out vec4 base;
layout(location = 1) out vec4 water;
layout(location = 2) out ivec4 wall;

uniform vec2 resolution;

// Funnels (the same data the boundary pass reads). Ordinary condensation is gated to inside a funnel.
uniform sampler2D tornadoDataTex;
uniform int tornadoCount;
uniform bool tornadoWrapHorizontally;
uniform vec4 tornadoFunnelSizes;
uniform float vorticity;

vec2 texelSize;

// The vertical temperature/water/velocity profiles are stored in a 504 x 4
// float texture (soundingTex), one row per profile:
//   row 0: initial temperature profile
//   row 1: real-world sounding temperature
//   row 2: real-world sounding water vapor
//   row 3: real-world sounding velocity
//
// These used to be vec4[126] uniform arrays, but the four arrays alone needed
// 504 fragment uniform vectors here, more than the 224 that WebGL2 guarantees,
// so shader compilation failed with "too many uniforms" errors on many GPUs.
uniform highp sampler2D soundingTex;

float getInitialT(int y) { return texelFetch(soundingTex, ivec2(clamp(y, 0, 503), 0), 0).r; }
float getRealWorldSounding_T(int y) {
  int upper = clamp(y, 0, 503);
  int lower = clamp(y - 1, 0, 503);
  return (texelFetch(soundingTex, ivec2(upper, 1), 0).r + texelFetch(soundingTex, ivec2(lower, 1), 0).r) / 2.;
}
float getRealWorldSounding_W(int y) {
  int upper = clamp(y, 0, 503);
  int lower = clamp(y - 1, 0, 503);
  return (texelFetch(soundingTex, ivec2(upper, 2), 0).r + texelFetch(soundingTex, ivec2(lower, 2), 0).r) / 2.;
}
float getRealWorldSounding_Vel(int y) {
  int upper = clamp(y, 0, 503);
  int lower = clamp(y - 1, 0, 503);
  return (texelFetch(soundingTex, ivec2(upper, 3), 0).r + texelFetch(soundingTex, ivec2(lower, 3), 0).r) / 2.;
}

#include "common.glsl"

// 1 when the cell lies in a funnel's condensation zone (inside its column and within its
// condensation reach), 0 otherwise. Ordinary weather does not condense anywhere else.
float funnelCondenseGate(vec2 tc)
{
  for (int i = 0; i < tornadoCount; i++) {
    vec4 tornado = texelFetch(tornadoDataTex, ivec2(i, 0), 0);
    float strength = clamp(tornado.z, 0.0, 1.0);
    if (strength < 0.02)
      continue;
    float baseY = tornado.y;
    float columnCells = max((tornado.w - baseY) * resolution.y, 1.0);
    float dyCells = (tc.y - baseY) * resolution.y;
    if (dyCells < -0.5 || dyCells > columnCells + 2.0)
      continue;
    float dx = tc.x - tornado.x;
    float dxCells = (tornadoWrapHorizontally ? mod(dx + 0.5, 1.0) - 0.5 : dx) * resolution.x;
    float funnelSizeParam = i == 0 ? tornadoFunnelSizes.x
                          : (i == 1 ? tornadoFunnelSizes.y
                          : (i == 2 ? tornadoFunnelSizes.z : tornadoFunnelSizes.w));
    if (abs(dxCells) <= tornadoCondenseReachCells(strength, funnelSizeParam, vorticity))
      return 1.0;
  }
  return 0.0;
}

void main()
{
  wall = texture(wallTex, texCoord);

  texelSize = vec2(1.) / resolution;

  float actualTempChange = 0.0, realTemp;

  if (wall[DISTANCE] != 0) { // not wall

    vec4 cellX0Y0 = texture(baseTex, texCoord);
    vec4 cellXmY0 = texture(baseTex, texCoordXmY0);
    vec4 cellX0Ym = texture(baseTex, texCoordX0Ym);
    vec4 cellXpY0 = texture(baseTex, texCoordXpY0);
    vec4 cellX0Yp = texture(baseTex, texCoordX0Yp);

    vec4 cellXmYp = texture(baseTex, texCoordXmYp);
    vec4 cellXpYm = texture(baseTex, texCoordXpYm);

    // calculate velocities for different positions within cell
    vec2 velAtP = vec2((cellXmY0.x + cellX0Y0.x) / 2.,
                       (cellX0Ym.y + cellX0Y0.y) / 2.);                                        // center of cell
    vec2 velAtVx = vec2(cellX0Y0.x, (cellX0Ym.y + cellXpY0.y + cellX0Y0.y + cellXpYm.y) / 4.); // midle of right edge of cell
    vec2 velAtVy = vec2((cellXmY0.x + cellX0Yp.x + cellXmYp.x + cellX0Y0.x) / 4.,
                        cellX0Y0.y);                                                           // midle of top edge of cell

    // ADVECT AIR:

    base[VX] = bilerp(baseTex, fragCoord - velAtVx).x;
    base[VY] = bilerp(baseTex, fragCoord - velAtVy).y;

    vec2 advectPos = fragCoord - velAtP;
    vec2 advectSt = advectPos - 0.5;
    float advectFyShift = advectSt.y + 0.05 - floor(advectSt.y);
    vec4 advectedBase, advectedWater;
    if (wall[DISTANCE] >= 3 && max(abs(velAtP.x), abs(velAtP.y)) < 0.94 && advectFyShift < 1.0) {
      vec2 advIpos = floor(advectSt);
      vec2 advFpos = advectSt - advIpos;
      vec2 advUv00 = (advIpos + vec2(0.5, 0.5)) * texelSize;
      vec2 advUv10 = advUv00 + vec2(texelSize.x, 0.0);
      vec2 advUv01 = advUv00 + vec2(0.0, texelSize.y);
      vec2 advUv11 = advUv00 + texelSize;
      vec4 b0 = mix(texture(baseTex, advUv00), texture(baseTex, advUv10), advFpos.x);
      vec4 b1 = mix(texture(baseTex, advUv01), texture(baseTex, advUv11), advFpos.x);
      advectedBase = mix(b0, b1, advFpos.y);
      vec4 w0 = mix(texture(waterTex, advUv00), texture(waterTex, advUv10), advFpos.x);
      vec4 w1 = mix(texture(waterTex, advUv01), texture(waterTex, advUv11), advFpos.x);
      advectedWater = mix(w0, w1, advFpos.y);
      base[PRESSURE] = advectedBase[PRESSURE];
      base[TEMPERATURE] = advectedBase[TEMPERATURE];
      water.xyw = advectedWater.xyw;
      water[PRECIPITATION] = mix(w0[PRECIPITATION], w1[PRECIPITATION], advectFyShift);
    } else if (advectFyShift < 1.0) {
      float advectedPrecip;
      bilerpWallPairWithShift(baseTex, waterTex, wallTex, advectPos, advectFyShift, advectedBase, advectedWater, advectedPrecip);
      base[PRESSURE] = advectedBase[PRESSURE];
      base[TEMPERATURE] = advectedBase[TEMPERATURE];
      water.xyw = advectedWater.xyw; // centered
      water[PRECIPITATION] = advectedPrecip;
    } else {
      bilerpWallPair(baseTex, waterTex, wallTex, fragCoord - velAtP, advectedBase, advectedWater);
      base[PRESSURE] = advectedBase[PRESSURE];
      base[TEMPERATURE] = advectedBase[TEMPERATURE];
      water.xyw = advectedWater.xyw; // centered

      // precipitation visualization advected with flow, and downward
      water[PRECIPITATION] = bilerpWall(waterTex, wallTex, fragCoord - velAtP + vec2(0, 0.05))[PRECIPITATION];
    }

    // Backtraces entering from above sample clear ambient air, not a repeated
    // copy of the top row. Outgoing parcels use the interior sample unchanged.
    // Blend over one cell so sub-cell inflow remains continuous.
    float outsideTop = clamp((fragCoord.y - velAtP.y) - (resolution.y - 0.5), 0.0, 1.0);
    if (outsideTop > 0.0) {
      float ambientTemperature = getInitialT(int(resolution.y) - 1);
      float ambientWater = maxWater(potentialToRealT(ambientTemperature, 1.0) - 20.0);
      base[PRESSURE] = mix(base[PRESSURE], 0.0, outsideTop);
      base[TEMPERATURE] = mix(base[TEMPERATURE], ambientTemperature, outsideTop);
      water = mix(water, vec4(ambientWater, 0.0, 0.0, 0.0), outsideTop);
    }

    // vec2 backTracedPos = fragCoord - velAtP; // advect / flow

    // vec2 backTracedPos = texCoord; // no flow

    // water.xy = bilerp(waterTex, backTracedPos).xy;

    realTemp = potentialToRealT(base[TEMPERATURE]);


    //  float excessWater = max(water[TOTAL] - maxWater(realTemp), 0.0); // calculate the amount of extra water beyond 100% rel hum, including both vapor and cloud water
    float excessWater = water[TOTAL] - maxWater(realTemp);

    float overSaturation = excessWater - water[CLOUD]; // amount of water vapor that should condence, but hasn't yet

    float condensation;

    // Ordinary weather condenses only inside a funnel (the boundary pass forms the funnel's own
    // cloud there). Outside it, existing cloud evaporates back to vapour, and vapour above
    // saturation is removed below, so humidity cannot pile up over the whole domain.
    float gate = funnelCondenseGate(texCoord);

    if (gate < 0.5) {
      condensation = -water[CLOUD] * 0.20;              // no ordinary condensation: cloud evaporates
    } else if (overSaturation < 0.) {                   // evaporation
      condensation = overSaturation * 0.20;             // evaporation is rapid
    } else {                                            // condensation
      condensation = overSaturation * condensationRate; // 0.002 0.25 amount of the oversaturated water vapor that slowly condences
    }
    condensation = max(condensation, -water[CLOUD]);    // Prevent cloudwater from going negative

    float dT = condensation * evapHeat * 1.0;           // how much that water phase change would change the temperature
    base[TEMPERATURE] += dT;
    realTemp += dT;
    water[CLOUD] += condensation;
    if (gate < 0.5)
      water[TOTAL] = min(water[TOTAL], maxWater(realTemp)); // remove vapour above saturation outside funnels


    // float newCloudWater = water[CLOUD] + condensation;                             // slowly condence the oversaturated vapor

    // float dWt = max(water[TOTAL] - maxWater(realTemp + dT), 0.0) - overSaturation; // how much that temperature change would change
    //  the amount of liquid water

    // actualTempChange = dT_saturated(dT, dWt * evapHeat);

    //  base[TEMPERATURE] += actualTempChange; // APPLY LATENT HEAT!

    // realTemp += actualTempChange;

    // float tempC = KtoC(realTemp);


    //   water[CLOUD] = max(water[TOTAL] - maxWater(realTemp), 0.0); // recalculate cloud water

    // float relHum = relativeHumd(realTemp, water[TOTAL]); // not used

    // Radiative cooling and heating effects

#ifndef DISABLE_GLOBAL_EFFECTS_ADV
    if (texCoord.y > globalEffectsStartAlt && texCoord.y < globalEffectsEndAlt) {
      if (globalDrying > 0.0)
        water[TOTAL] -= clamp(globalDrying, 0., max(water[TOTAL] - maxWater(max(realTemp - 20.0, CtoK(-80.))), 0.)); // only dry down to a dew point 20 C below the temperature

      base[TEMPERATURE] += globalHeating;


      // No sounding forcing is the common case. Skip profile texture reads
      // and the associated arithmetic when they cannot affect the state.
#ifndef DISABLE_SOUNDING_ADV
      if (soundingForcing != 0.0) {
        int soundingArrayindex = int(texCoord.y * (1.0 / texelSize.y));
        float Tdiff = base[TEMPERATURE] - getRealWorldSounding_T(soundingArrayindex);
        base[TEMPERATURE] -= Tdiff * 0.001 * soundingForcing;
        float Wdiff = water[TOTAL] - getRealWorldSounding_W(soundingArrayindex);
        water[TOTAL] -= Wdiff * 0.001 * soundingForcing;
        base.xy *= 1.0 - map_rangeC(soundingForcing, 0.1, 1.0, 0.0, 0.001);
        // Below this threshold the velocity forcing weight is exactly zero.
        if (soundingForcing > 0.9) {
          float velDiff = base[VX] - getRealWorldSounding_Vel(soundingArrayindex);
          base[VX] -= velDiff * map_rangeC(soundingForcing, 0.9, 1.0, 0.0, 0.001);
        }
      }
#endif

      // if (texCoord.y > 0.93) {
      //   base[TEMPERATURE] -= (KtoC(realTemp) - -55.0) * 0.0005; // tropopause temperature stabilization
      //   water[TOTAL] -= (water[TOTAL] - 0.0125) * 0.0001;       // keep stratosphere dew point around -80C
      // }
    }
#endif

    // water[0] -= max(water[1] - 0.1, 0.0) * 0.0001; // Precipitation effect
    // drying !


    water[TOTAL] = max(water[TOTAL], 0.0); // prevent water from going negative

  } else {                                 // this is wall

    base = texture(baseTex, texCoord);     // pass trough

    water = texture(waterTex, texCoord);

    if (isGroundWall(wall[TYPE])) { // land
      base[TEMPERATURE] = 1000.0;      // Set snow melting feedback to 0
    } else if (wall[TYPE] == WALLTYPE_URBAN || wall[TYPE] == WALLTYPE_INDUSTRIAL || wall[TYPE] == WALLTYPE_RUNWAY) {
      if (base[TEMPERATURE] < 100.0 || base[TEMPERATURE] > 1000.0)
        base[TEMPERATURE] = 1000.0;    // initialize structural integrity (1000 = intact, 100 = destroyed)
    }

    // water[TOTAL] = 1111.; // indicate this is wall

    ivec4 wallX0Yp = texture(wallTex, texCoordX0Yp);

    // keep the Int8 vegetation channel in range on both ends
    wall[VEGETATION] = min(max(wall[VEGETATION], 0), 127);
    water[SOIL_MOISTURE] = max(water[SOIL_MOISTURE], 0.0);
    water[GROUND_HAIL] = max(water[GROUND_HAIL], 0.0);

#ifdef DISABLE_USER_INPUT_ADV
    if (wallX0Yp[DISTANCE] == 0) {
      water[TOTAL] = (wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE) ? 1002.0 : 1001.0;
      stabilizeBaseState(base);
      water[GROUND_HAIL] = finiteClamp(water[GROUND_HAIL], 0.0, 0.0, 2000.0);
      water[SOIL_MOISTURE] = finiteClamp(water[SOIL_MOISTURE], 0.0, 0.0, 10000.0);
      water[SNOW] = finiteClamp(water[SNOW], 0.0, 0.0, 40000.0);
      return;
    }
#endif

    if (wallX0Yp[DISTANCE] != 0) { // cell above is not wall, surface layer


      vec4 baseX0Yp = texture(baseTex, texCoordX0Yp);
      vec4 waterX0Yp = texture(waterTex, texCoordX0Yp);

      float tempC = KtoC(potentialToRealT(baseX0Yp[TEMPERATURE])); // temperature of cell above

      if (water[SNOW] > 0.0 && tempC > 0.0) {                      // snow melting on ground
        float melting = min(tempC * snowMeltRate, water[SNOW]);
        water[SNOW] -= melting;
        if (isGroundWall(wall[TYPE]))
          base[TEMPERATURE] += melting / snowMassToHeight * meltingHeat; // signal snow melting mass, cooling will be applied in pressure shader
        water[SOIL_MOISTURE] += melting;                               // melting snow adds water to soil
      }

      if (water[GROUND_HAIL] > 0.0 && tempC > 0.0) {               // hail melting on ground (denser than snow -> slower melt)
        float hailMelting = min(tempC * snowMeltRate * 0.45, water[GROUND_HAIL]);
        water[GROUND_HAIL] -= hailMelting;
        if (isGroundWall(wall[TYPE]))
          base[TEMPERATURE] += hailMelting / snowMassToHeight * meltingHeat;
        water[SOIL_MOISTURE] += hailMelting;
      }

      if (water[SOIL_MOISTURE] > 0.0 && tempC > 0.0) { // water evaporating from ground
        float evaporation = max((maxWater(CtoK(tempC)) - water[TOTAL]) * 0.00001, 0.);
        water[SOIL_MOISTURE] -= evaporation;
      }
    }
  }

  // USER INPUT:

#ifndef DISABLE_USER_INPUT_ADV
  bool inBrush = false;           // if cell is in brush area
  float weight = 1.0;             // 1.0 at center, 0.0 at border

  // A disabled brush changes no state. Avoid distance, wrapping and
  // smoothstep calculations across the entire grid between user actions.
  if (userInputType != 0) {
    if (userInputType == 5) {
      float horizontalDist = wrapHorizontally ? absHorizontalDist(userInputValues.x, texCoord.x) : abs(userInputValues.x - texCoord.x);
      if (horizontalDist < windPushWidth * 0.5 && abs(userInputValues.y - texCoord.y) < windPushDepth * 0.5)
        inBrush = true;
    } else if (wholeWidthBrush) {
      float horizontalDist = wrapHorizontally ? absHorizontalDist(userInputValues.x, texCoord.x) : abs(userInputValues.x - texCoord.x);
      if ((wholeWidthBrushWidth >= 1.0 || horizontalDist < wholeWidthBrushWidth * 0.5) &&
          abs(userInputValues.y - texCoord.y) < userInputValues[BRUSH_SIZE] * texelSize.y)
        inBrush = true;
    } else { // circular brush

      vec2 vecFromMouse;

      if (wrapHorizontally) {
        vecFromMouse = vec2(absHorizontalDist(userInputValues.x, texCoord.x), userInputValues.y - texCoord.y);
      } else {
        vecFromMouse = vec2(abs(userInputValues.x - texCoord.x), userInputValues.y - texCoord.y);
      }

      vecFromMouse.x *= texelSize.y / texelSize.x; // aspect ratio correction to make it a circle

      float distFromMouse = length(vecFromMouse);

      weight = smoothstep(userInputValues[BRUSH_SIZE] * texelSize.y, 0., distFromMouse);

      if (distFromMouse < userInputValues[BRUSH_SIZE] * texelSize.y) {
        inBrush = true;
      }
    }
  }

  if (inBrush) {
    if (userInputType == 1) {                                              // temperature (air and water only; preserve structural integrity in buildings)
      if (wall[DISTANCE] != 0 || wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE)
        base[3] += userInputValues[BRUSH_INTENSITY];
      if ((wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE) && wall[DISTANCE] == 0) // water wall
        base[3] = clamp(base[TEMPERATURE], CtoK(0.0), CtoK(maxWaterTemp)); // limit water temperature range
    } else if (userInputType == 2) {                                       // water


      //     if ()

      float cloudWaterChange = userInputValues[BRUSH_INTENSITY]; // positive intensity
      // float vaporChange = max(userInputValues[BRUSH_INTENSITY]);


      if (water[CLOUD] > 0.0) {                // add as liquid
        water[CLOUD] += cloudWaterChange;
        water[CLOUD] = max(water[CLOUD], 0.0); // prevent negative cloudwater
      }                                        // else {                                 // add as gas
      water[TOTAL] += cloudWaterChange;
      water[TOTAL] = max(water[TOTAL], 0.0);
      // }

    } else if (userInputType == 3 && wall[DISTANCE] != 0) { // smoke, only apply if not wall
      water[SMOKE] += userInputValues[BRUSH_INTENSITY];
      water[SMOKE] = min(max(water[SMOKE], 0.0), 2.0);

    } else if (userInputType == 23 && wall[DISTANCE] != 0) {                    // precipitation, only apply if not wall
      // Painting rain or snow straight into the air: injects into the
      // precipitation field, which falls downward with the flow, decays slowly,
      // dims the sun and feeds reflectivity. The precipitation particle brush
      // (see precipitationShader.vert) spawns the real droplets that deposit
      // moisture on the ground. Ctrl paints the field back out.
      water[PRECIPITATION] = max(water[PRECIPITATION] + userInputValues[BRUSH_INTENSITY] * 0.5, 0.0);

    } else if (userInputType == 4) {                                                 // drag/move air

      if (wholeWidthBrush) {
        base.x += userInputMove.x * 5.0 * weight * userInputValues[BRUSH_INTENSITY]; // only move horizontally
      } else {
        base.xy += userInputMove * 5.0 * weight * userInputValues[BRUSH_INTENSITY];
      }
    } else if (userInputType == 5) { // wind push
      base.x = windPushVelocity * windPushDirection;
      if (windPushSetTemperature)
        base[TEMPERATURE] = realToPotentialT(CtoK(windPushAirTemperatureC));
      if (windPushSetHumidity) {
        float pushAirTemperature = potentialToRealT(base[TEMPERATURE]);
        water[TOTAL] = maxWater(pushAirTemperature) * windPushRelativeHumidity;
        water[CLOUD] = min(water[CLOUD], water[TOTAL]);
      }
    } else if (userInputType >= 10) {               // wall
      if (userInputValues[BRUSH_INTENSITY] > 0.0) { // build wall if positive value else remove wall

        bool setWall = false;

        switch (userInputType) {       // set wall type
        case 10:
          wall[TYPE] = WALLTYPE_INERT; // inert wall
          setWall = true;
          break;
        case 11:
          wall[TYPE] = WALLTYPE_LAND; // land
          setWall = true;
          break;
        case 12:
          wall[TYPE] = WALLTYPE_WATER; // lake / sea
                                       // wall[VEGETATION] = 0; // No vegetation
          setWall = true;
          break;
        case 24:
          wall[TYPE] = WALLTYPE_SUPER_LAKE; // super lake: lake physics, 10x evaporation and 10x heat exchange
          setWall = true;
          break;
        case 25:
          wall[TYPE] = WALLTYPE_SUPER_LAND; // super land: land physics with the super land multipliers
          setWall = true;
          break;
        case 13:                                                                                                     // set fire
        {
          ivec4 wallAboveFire = texture(wallTex, texCoordX0Yp);                                                          // no fire over a water wall either
          if (wall[DISTANCE] == 0 && wall[TYPE] == WALLTYPE_LAND && wallAboveFire[DISTANCE] != 0 &&
              wallAboveFire[TYPE] != WALLTYPE_WATER && wallAboveFire[TYPE] != WALLTYPE_SUPER_LAKE) { // if land wall, nothing above, and nothing water above
            wall[TYPE] = WALLTYPE_FIRE;
            setWall = true;
          }
          break;
        }
        case 14:                                               // set urban
          if (wall[DISTANCE] == 0 && (isGroundWall(wall[TYPE]) || wall[TYPE] == WALLTYPE_RUNWAY || wall[TYPE] == WALLTYPE_INDUSTRIAL) &&
              texture(wallTex, texCoordX0Yp)[DISTANCE] != 0) { // if land wall and no wall above
            wall[TYPE] = WALLTYPE_URBAN;
            base[TEMPERATURE] = 1000.0;                        // intact building
          }
          break;
        case 15:                                               // set runway
          if (wall[DISTANCE] == 0 && (isGroundWall(wall[TYPE]) || wall[TYPE] == WALLTYPE_URBAN || wall[TYPE] == WALLTYPE_INDUSTRIAL) &&
              texture(wallTex, texCoordX0Yp)[DISTANCE] != 0) { // if land wall and no wall above
            wall[TYPE] = WALLTYPE_RUNWAY;
            base[TEMPERATURE] = 1000.0;                        // intact runway
          }
          break;
        case 16:                                               // set industrial
          if (wall[DISTANCE] == 0 && (isGroundWall(wall[TYPE]) || wall[TYPE] == WALLTYPE_URBAN || wall[TYPE] == WALLTYPE_RUNWAY) &&
              texture(wallTex, texCoordX0Yp)[DISTANCE] != 0) { // if land wall and no wall above
            wall[TYPE] = WALLTYPE_INDUSTRIAL;
            base[TEMPERATURE] = 1000.0;                        // intact industrial facility
          }
          break;

        case 20:                                                                                                      // add soil moisture
          if (wall[DISTANCE] == 0 && wall[TYPE] != WALLTYPE_WATER && wall[TYPE] != WALLTYPE_SUPER_LAKE && texture(wallTex, texCoordX0Yp)[DISTANCE] != 0) { // if land wall and no wall above
            water[SOIL_MOISTURE] += userInputValues[BRUSH_INTENSITY] * 10.0;
          }
          break;
        case 21:                                               // add snow
          if (wall[DISTANCE] == 0 && (isGroundWall(wall[TYPE]) || wall[TYPE] == WALLTYPE_URBAN || wall[TYPE] == WALLTYPE_INDUSTRIAL) &&
              texture(wallTex, texCoordX0Yp)[DISTANCE] != 0) { // if land wall and no wall above
            water[SNOW] += userInputValues[BRUSH_INTENSITY] * 0.5;
          }
          break;
        case 22:                                               // add vegetation
          if (wall[DISTANCE] == 0 && (isGroundWall(wall[TYPE]) || wall[TYPE] == WALLTYPE_FIRE || wall[TYPE] == WALLTYPE_URBAN || wall[TYPE] == WALLTYPE_INDUSTRIAL) &&
              texture(wallTex, texCoordX0Yp)[DISTANCE] != 0) { // if land wall and no wall above
            wall[VEGETATION] += 1;                             // add vegetation
          }
          break;
        }

        if (setWall) {
          wall[DISTANCE] = 0;         // set wall
          base[TEMPERATURE] = 1000.0; // indicate this is wall and no snow cooling
                                      // water = vec4(0.0);

          if (isGroundWall(wall[TYPE])) {
            water[SOIL_MOISTURE] = 25.0;
            // wall[VEGETATION] = 100;
          } else if (wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE) { // water surface
            base[TEMPERATURE] = waterTemperature;
          }
        }
      } else {
        if (wall[DISTANCE] == 0) {           // remove wall only if it is a wall and not bottem layer

          if (userInputType == 13) {         // fire
            if (wall[TYPE] == WALLTYPE_FIRE) // extinguish fire
              wall[TYPE] = WALLTYPE_LAND;
          } else if (userInputType == 14) {
            if (wall[TYPE] == WALLTYPE_URBAN) // remove buildings
              wall[TYPE] = WALLTYPE_LAND;
          } else if (userInputType == 15) {
            if (wall[TYPE] == WALLTYPE_RUNWAY) // remove runway
              wall[TYPE] = WALLTYPE_LAND;
          } else if (userInputType == 16) {
            if (wall[TYPE] == WALLTYPE_INDUSTRIAL) // remove industry
              wall[TYPE] = WALLTYPE_LAND;
          } else if (userInputType == 20) {        // remove moisture
            water[SOIL_MOISTURE] += userInputValues[BRUSH_INTENSITY] * 10.0;
          } else if (userInputType == 21) {
            water[SNOW] += userInputValues[BRUSH_INTENSITY] * 0.5; // remove snow
          } else if (userInputType == 22) {
            wall[VEGETATION] = max(wall[VEGETATION] - 1, 0);       // remove vegetation
          } else if (texCoord.y > texelSize.y) {
            wall[DISTANCE] = 255;                                  // remove wall
            base[VX] = 0.0;                                        // reset all properties to prevent NaN bug
            base[VY] = 0.0;
            base[PRESSURE] = 0.0;
            base[TEMPERATURE] = getInitialT(int(texCoord.y * (1.0 / texelSize.y)));
            water[TOTAL] = 0.0;
            water[CLOUD] = 0.0;
            water[PRECIPITATION] = 0.0;
            water[SMOKE] = 0.0;
          }
        }
      }
    }
  }
#endif // !DISABLE_USER_INPUT_ADV

  if (wall[DISTANCE] == 0) { // is wall

    if (wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE) {
      water[TOTAL] = 1002.;
    } else { // any type of land wall
      water[TOTAL] = 1001.;
    }

  } else { // no wall
           //   water[CLOUD] = max(water[TOTAL] - maxWater(realTemp), 0.0); // recalculate cloud water
  }

  // Normal aircraft flight has no simulation-grid effect; only water dumps
  // and crashes need distance and influence calculations.
#ifndef DISABLE_AIRPLANE_ADV
  if (airplaneValues[3] < 0.0 || airplaneValues[3] > 0.9) {
    vec2 vecFromPlane;

    if (wrapHorizontally) {
      vecFromPlane = vec2(absHorizontalDist(airplaneValues.x, texCoord.x), airplaneValues.y - texCoord.y);
    } else {
      vecFromPlane = vec2(abs(airplaneValues.x - texCoord.x), airplaneValues.y - texCoord.y);
    }

    vecFromPlane.x *= texelSize.y / texelSize.x; // aspect ratio correction to make it a circle
    vecFromPlane *= resolution.y;                // convert to cell coordinates

    if (airplaneValues[3] < 0.0)
      vecFromPlane += vec2(0., -1.);            // dump water below plane

    float distFromPlane = length(vecFromPlane); // in cells


    float planeInfluence = max(1.0 - distFromPlane, 0.) * 0.03;


    if (airplaneValues[3] < 0.0) {
      water[PRECIPITATION] += planeInfluence * 100.0; // dump water
    }

    // water[TOTAL] += planeInfluence * airplaneValues[2] * 1.0; // moisture
    // water[SMOKE] += planeInfluence * 0.1;                     // smoke
    //   base[TEMPERATURE] += planeInfluence * 74.0; // heat


    if (airplaneValues[3] > 0.9) { // PLANE CRASH!

      if (distFromPlane < 1.5) {
        if (wall[DISTANCE] == 0) {
          if (wall[TYPE] == WALLTYPE_LAND && wall[VERT_DISTANCE] == 0 &&
              texture(wallTex, texCoordX0Yp)[DISTANCE] != 0 &&
              texture(wallTex, texCoordX0Yp)[TYPE] != WALLTYPE_WATER && texture(wallTex, texCoordX0Yp)[TYPE] != WALLTYPE_SUPER_LAKE) // if land surface, set ground on fire
            wall[TYPE] = WALLTYPE_FIRE;                                // start fire when plane hits the ground
        } else {                                                       // air, create FIRE BALL!
          base[PRESSURE] += 0.05;                                      // pressure wave
          base[TEMPERATURE] = CtoK(50.0);                              // heat
          water[TOTAL] += 1.;                                          // moisture
          water[SMOKE] += 10.;                                         // smoke
        }
      }
    }
  }
#endif // !DISABLE_AIRPLANE_ADV

  stabilizeBaseState(base);
  if (wall[DISTANCE] != 0) {
    stabilizeAirWaterState(water);
  } else {
    water[GROUND_HAIL] = finiteClamp(water[GROUND_HAIL], 0.0, 0.0, 2000.0);
    water[SOIL_MOISTURE] = finiteClamp(water[SOIL_MOISTURE], 0.0, 0.0, 10000.0);
    water[SNOW] = finiteClamp(water[SNOW], 0.0, 0.0, 40000.0);
    if (isnan(water[TOTAL]) || isinf(water[TOTAL]))
      water[TOTAL] = (wall[TYPE] == WALLTYPE_WATER || wall[TYPE] == WALLTYPE_SUPER_LAKE) ? 1002.0 : 1001.0;
  }
}
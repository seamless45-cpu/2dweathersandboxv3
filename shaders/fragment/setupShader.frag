#version 300 es
precision highp float;

uniform vec2 resolution;
uniform vec2 texelSize;

uniform float dryLapse;

uniform float simHeight;

uniform float seed;
uniform float heightMult;

// Initial temperature profile, stored in row 0 of soundingTex (504 x 4 float
// texture). Replaces the former vec4[126] uniform array so the program stays
// well below the WebGL2 fragment uniform vector limit.
uniform highp sampler2D soundingTex;

float getInitialT(int y) { return texelFetch(soundingTex, ivec2(clamp(y, 0, 503), 0), 0).r; }

in vec2 texCoord;
in vec2 fragCoord;

#include "common.glsl"

layout(location = 0) out vec4 base;
layout(location = 1) out vec4 water;
layout(location = 2) out ivec4 wall;

float rand(float n) { return fract(sin(n) * 43758.5453123); }

float noise(float p)
{
  float fl = floor(p);
  float fc = fract(p);
  return mix(rand(fl), rand(fl + 1.), fc) - 0.5;
}

void main()
{
  base = vec4(0.0);
  water = vec4(0.0);
  // Every integer attachment component must be defined on every path. Leaving
  // TYPE or VEGETATION unwritten in air/sea columns lets stale bytes masquerade
  // as FIRE/forest walls, producing red glow and striping in the setup preview.
  wall = ivec4(WALLTYPE_INERT, 127, 100, 0);

  // Cursor coordinates can be non-finite before the pointer's first move (or
  // after a lost pointer event); never let that poison the height noise.
  float safeSeed = (isnan(seed) || isinf(seed)) ? 0.0 : seed;
  float safeHeightMult = (isnan(heightMult) || isinf(heightMult)) ? 0.5 : clamp(heightMult, 0.0, 2.0);
  float safeSimHeight = (isnan(simHeight) || isinf(simHeight)) ? 12000.0 : clamp(simHeight, 1.0, 100000.0);

  // WALL SETUP

  float height = 0.0;
  float height_m = 0.0;

  if (safeHeightMult < 0.05) { // all sea

    height = 0.0;

  } else if (safeHeightMult < 0.10) { // all land

    height = 0.005;

  } else { // generate hills / mountains
    float var = fragCoord.x * 0.001;

    for (float i = 2.0; i < 1000.0; i *= 1.5) { // add multiple frequencies of noise together
      height += noise(var * i + rand(safeSeed + i) * 10.) * 0.5 / i;
    }

    height *= safeHeightMult;
    height_m = height * safeSimHeight; // sim height
  }

  if (texCoord.y < texelSize.y || texCoord.y < height) {                                                      // set to wall
    wall[DISTANCE] = 0;                                                                                       // set to wall
    if (height < texelSize.y) {
      wall[TYPE] = WALLTYPE_WATER;                                                                            // set walltype to water
      base[TEMPERATURE] = CtoK(25.0);                                                                         // set water temperature to 25 C
      water[TOTAL] = 1002.0;
    } else {
      wall[TYPE] = WALLTYPE_LAND;                                                                             // set walltype to land
      water[TOTAL] = 1001.0;
      water[SOIL_MOISTURE] = 25.0;                                                                            // soil moisture in mm

      // Clamp to the Int8 vegetation channel (0..127). The old unclamped
      // expression could produce values above 127, and an out-of-range write to
      // an RGBA8I target is driver-dependent (clamp on some, wrap into negatives
      // on others) - on wrapping drivers every column with raw > 127 came out
      // negative, no tree ever rendered there, and fire could never catch.
      wall[VEGETATION] = int(clamp(110.0 - fragCoord.y * 2. + noise(fragCoord.x * 0.01 + rand(safeSeed) * 10.) * 150., 0., 127.)); // set vegitation

      water[SNOW] = max(map_rangeC(height_m, 2000.0, 5000.0, 0.0, 100.0), 0.);                                // set snow
    }
  } else {                                                                                                    // air, not wall
    wall[DISTANCE] = 255;                                                                                     // reset distance to wall
    float profileT = getInitialT(int(texCoord.y * (1.0 / texelSize.y)));
    base[TEMPERATURE] = (isnan(profileT) || isinf(profileT)) ? 280.0 : clamp(profileT, 100.0, 1000.0);       // set finite temperature

    float realTemp = potentialToRealT(base[TEMPERATURE]);

    if (texCoord.y < 0.20) // set dew point
      water[TOTAL] = maxWater(realTemp - 2.0);
    else
      water[TOTAL] = maxWater(realTemp - 20.0);

    water[CLOUD] = max(water[TOTAL] - maxWater(realTemp), 0.0); // calculate cloud water
  }
  wall[VERT_DISTANCE] = 100;                                    // preset height above ground to prevent water being deleted in boundaryshader ln 250*`
}
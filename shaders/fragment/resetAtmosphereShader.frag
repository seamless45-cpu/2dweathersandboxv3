#version 300 es
precision highp float;
precision highp isampler2D;
precision highp sampler2D;

in vec2 texCoord;

uniform sampler2D baseTex;
uniform sampler2D waterTex;
uniform isampler2D wallTex;
uniform highp sampler2D soundingTex;
uniform vec2 resolution;
uniform vec2 texelSize;
uniform float dryLapse;

#include "common.glsl"

layout(location = 0) out vec4 base;
layout(location = 1) out vec4 water;
layout(location = 2) out ivec4 wall;

// Reset the atmosphere without running the terrain generator. The wall
// attachment is copied verbatim, including distance/height/vegetation data;
// solid cells keep their current surface state. Only air cells receive the
// initial sounding temperature and dew-point profile.
void main()
{
  wall = texture(wallTex, texCoord);
  if (wall[DISTANCE] == 0) {
    base = texture(baseTex, texCoord);
    water = texture(waterTex, texCoord);
    return;
  }

  int row = clamp(int(floor(texCoord.y * resolution.y)), 0, 503);
  float profileT = texelFetch(soundingTex, ivec2(row, 0), 0).r;
  if (isnan(profileT) || isinf(profileT))
    profileT = 280.0;
  profileT = clamp(profileT, 100.0, 1000.0);

  // This is the same initial-condition convention as setupShader.frag, but
  // deliberately has no terrain/noise/height-generation code.
  base = vec4(0.0, 0.0, 0.0, profileT);
  float realTemp = potentialToRealT(profileT);
  float vapor = texCoord.y < 0.20
    ? maxWater(realTemp - 2.0)
    : maxWater(realTemp - 20.0);
  vapor = max(vapor, 0.0);
  water = vec4(vapor, max(vapor - maxWater(realTemp), 0.0), 0.0, 0.0);
}

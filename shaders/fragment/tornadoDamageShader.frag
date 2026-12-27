#version 300 es
precision highp float;
precision highp isampler2D;

// common.glsl helpers reference these; this pass uses neither.
in vec2 texCoord;
uniform float dryLapse;
uniform vec2 texelSize;

#include "common.glsl"

// Tornado damage rating. Draws a 4x1 target, one texel per funnel slot (x = slot).
// For each funnel it finds the strongest surface wind, in mph, that actually
// reaches the things a tornado can damage:
//   r = trees (vegetation above grass)
//   g = buildings (urban and industrial walls)
//   b = lightning rods and vapor generators
// The wind uses tornadoSurfaceRaw, the same function the boundary pass uses to
// bend trees and break buildings, so the rating matches the damage on screen.
// Zero means nothing in that class was in reach. The CPU keeps the peak over
// each funnel's life and maps it to the EF scale.

uniform isampler2D wallTex;
uniform sampler2D rodDataTex;
uniform sampler2D tornadoDataTex;
uniform int tornadoCount;
uniform int rodCount;
uniform bool tornadoWrapHorizontally;
uniform vec4 tornadoFunnelSizes;
uniform vec2 resolution;
uniform float vorticity;
uniform float mphPerRaw;

out vec4 damageOut;

// The shared morphology helper determines the actual reach for each slot.
// The cap is only a malformed-uniform safeguard; normal funnels need at most
// about 24 cells, including the surface-taper margin.
#define MAX_DAMAGE_REACH 64

void main()
{
  int slot = int(gl_FragCoord.x);
  damageOut = vec4(0.0);
  if (slot >= tornadoCount)
    return;
  vec4 t = texelFetch(tornadoDataTex, ivec2(slot, 0), 0);
  if (t.z < 0.12)
    return;
  float fParam = slot == 0 ? tornadoFunnelSizes.x
               : (slot == 1 ? tornadoFunnelSizes.y
               : (slot == 2 ? tornadoFunnelSizes.z : tornadoFunnelSizes.w));
  float windScale = mphPerRaw > 0.0 ? mphPerRaw : 311.0;
  vec4 funnelGeometry = tornadoFunnelGeometry(t.z, fParam, vorticity);
  int damageReach = min(MAX_DAMAGE_REACH, int(ceil(funnelGeometry.z + 2.0)));
  int W = int(resolution.x);
  int H = int(resolution.y);
  int baseCol = int(floor(t.x * resolution.x));
  int baseRow = int(floor(t.y * resolution.y));

  float maxTree = 0.0;
  float maxBuilding = 0.0;
  float maxRod = 0.0;

  // Trees and buildings: the surface band around the funnel's root. Rows from
  // one below the root (the ground row) up through the canopy.
  for (int dx = -damageReach; dx <= damageReach; dx++) {
    int col = baseCol + dx;
    if (tornadoWrapHorizontally) {
      col = ((col % W) + W) % W;
    } else if (col < 0 || col >= W) {
      continue;
    }
    float mph = tornadoSurfaceRaw(t.z, float(abs(dx)), fParam, vorticity) * windScale;
    if (mph <= 0.0)
      continue;
    for (int dy = -2; dy <= 6; dy++) {
      int row = baseRow + dy;
      if (row < 0 || row >= H)
        continue;
      ivec4 w = texelFetch(wallTex, ivec2(col, row), 0);
      if (w[VEGETATION] > 50)
        maxTree = max(maxTree, mph);
      if (w[TYPE] == WALLTYPE_URBAN || w[TYPE] == WALLTYPE_INDUSTRIAL)
        maxBuilding = max(maxBuilding, mph);
    }
  }

  // Lightning rods and vapor generators: each is a separate entity with its own
  // position, so measure the wind at its foot.
  for (int r = 0; r < rodCount; r++) {
    vec4 rod = texelFetch(rodDataTex, ivec2(r, 0), 0);
    float dxr = tornadoWrapHorizontally
      ? (mod(rod.x - t.x + 0.5, 1.0) - 0.5) * resolution.x
      : (rod.x - t.x) * resolution.x;
    float mph = tornadoSurfaceRaw(t.z, abs(dxr), fParam, vorticity) * windScale;
    maxRod = max(maxRod, mph);
  }

  damageOut = vec4(maxTree, maxBuilding, maxRod, 0.0);
}

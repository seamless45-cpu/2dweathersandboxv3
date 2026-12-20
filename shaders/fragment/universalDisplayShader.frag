#version 300 es
precision highp float;
precision highp sampler2D;
precision highp isampler2D;

in vec2 texCoord;
in vec2 fragCoord;

uniform vec2 resolution;
uniform vec2 texelSize;

uniform sampler2D anyTex; // can be any RGBW32F texture
uniform isampler2D wallTex;

uniform int quantityIndex; // wich quantity to display
uniform float dispMultiplier;
uniform float fixedPointScale; // decodes fixed-point precipitation targets; 1 otherwise
uniform float precipFeedbackSigned; // 1 only for the feedback debug modes on the UNORM tier
uniform float precipUnormMassScale; // UNORM tier: mass lives in the deposition target's A channel
uniform sampler2D precipDepositionTex; // UNORM tier: mass in A; opened for the MASS debug mode

uniform vec3 view;   // Xpos  Ypos    Zoom
uniform vec4 cursor; // xpos   Ypos  Size   type

out vec4 fragmentColor;

#include "commonDisplay.glsl"

vec3 windHue(float hue)
{
  vec3 p = abs(fract(hue + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return clamp(p - 1.0, 0.0, 1.0) * 0.88 + 0.12;
}

void main()
{
  vec4 cell = texture(anyTex, texCoord);
  ivec2 wall = texture(wallTex, texCoord).xy;

  // quantityIndex 4 is a derived wind-speed view from the horizontal/vertical
  // velocity pair (baseTexture.xy), rather than a stored single channel.
  float val = quantityIndex == 4
    ? length(cell.xy) * dispMultiplier
    : cell[quantityIndex] * dispMultiplier * fixedPointScale;
  if (quantityIndex == 5) {
    float directionHue = fract(atan(cell.y, cell.x) / 6.28318530718 + 1.0);
    vec3 directionColor = windHue(directionHue);
    if (length(cell.xy) < 1e-5)
      directionColor = vec3(0.12, 0.14, 0.18);
    fragmentColor = wall[1] == 0
      ? (wall[0] == 2 ? vec4(0.0, 0.38, 0.7, 1.0) : vec4(0.09, 0.10, 0.13, 1.0))
      : vec4(directionColor, 1.0);
    drawCursor(cursor, view);
    return;
  }
  if (quantityIndex == 4) {
    float speed = clamp(val, 0.0, 1.0);
    vec3 calm = vec3(0.025, 0.07, 0.22);
    vec3 breeze = vec3(0.0, 0.78, 0.95);
    vec3 gale = vec3(1.0, 0.82, 0.12);
    vec3 extreme = vec3(1.0, 0.16, 0.32);
    vec3 windColor = speed < 0.45
      ? mix(calm, breeze, speed / 0.45)
      : (speed < 0.78 ? mix(breeze, gale, (speed - 0.45) / 0.33)
                      : mix(gale, extreme, (speed - 0.78) / 0.22));
    fragmentColor = vec4(windColor, 1.0);
    if (wall[1] == 0)
      fragmentColor = wall[0] == 2 ? vec4(0.0, 0.38, 0.7, 1.0) : vec4(0.09, 0.10, 0.13, 1.0);
    drawCursor(cursor, view);
    return;
  }
  if (precipFeedbackSigned > 0.5) {
    // UNORM tier: signed channels are split into non-negative halves that
    // additive blending can represent exactly. MASS rides in the deposition
    // target's A channel; HEAT and VAPOR are the differences.
    if (quantityIndex == 0)
      val = texture(precipDepositionTex, texCoord).a * precipUnormMassScale * dispMultiplier;
    else if (quantityIndex == 1)
      val = (cell.r - cell.g) * fixedPointScale * dispMultiplier;
    else
      val = (cell.b - cell.a) * fixedPointScale * dispMultiplier;
  }

  if (wall[1] == 0) {  // is wall
    switch (wall[0]) { // wall type
    case 0:
      fragmentColor = vec4(0, 0, 0, 1);
      break;
    case 1: // land wall
      fragmentColor = vec4(vec3(0.10), 1.0);
      break;
    case 2: // water wall
      fragmentColor = vec4(0, 0.5, 0.99, 1);
      break;
    case 3: // Fire wall
      fragmentColor = vec4(1.0, 0.5, 0.0, 1);
      break;
    }
  } else if (val > 0.0) {
    fragmentColor = vec4(1.0, 1.0 - val, 1.0 - val, 1.0);
  } else {
    fragmentColor = vec4(1.0 + val, 1.0 + val, 1.0, 1.0);
  }
  drawCursor(cursor, view);
}
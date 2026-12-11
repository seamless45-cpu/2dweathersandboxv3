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

void main()
{
  vec4 cell = texture(anyTex, texCoord);
  ivec2 wall = texture(wallTex, texCoord).xy;

  float val = cell[quantityIndex] * dispMultiplier * fixedPointScale;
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
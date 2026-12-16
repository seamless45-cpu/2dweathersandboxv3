#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 texCoord;     // this
in vec2 texCoordXmY0; // left
in vec2 texCoordX0Ym; // down
in vec2 texCoordXpY0; // right
in vec2 texCoordX0Yp; // up

uniform sampler2D hdrTex;
out vec3 fragmentColor;

void main()
{
  vec3 outputCol = texture(hdrTex, texCoord).rgb;
  // Prevent a non-finite scene sample from contaminating the bloom pyramid.
  if (any(isnan(outputCol)) || any(isinf(outputCol))) {
    fragmentColor = vec3(0.0);
    return;
  }

  // Threshold above normal clouds/sky (HDR <= 1.05) so daylight haze stays clean,
  // and gently knee-compress extreme lightning peaks so bolts glow vibrantly
  // without blooming into a solid white slab.
  float peak = max(outputCol.r, max(outputCol.g, outputCol.b));
  float excess = max(peak - 1.05, 0.0);
#ifdef BLOOM_DISCARD_DARK
  if (excess <= 0.0)
    discard;
#endif
  float gain = excess > 0.0 ? (excess / peak) / (1.0 + excess / 240.0) * 0.025 : 0.0;

  fragmentColor = outputCol * gain;
}

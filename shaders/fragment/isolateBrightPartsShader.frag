#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 texCoord;     // this
in vec2 texCoordXmY0; // left
in vec2 texCoordX0Ym; // down
in vec2 texCoordXpY0; // right
in vec2 texCoordX0Yp; // up

uniform sampler2D hdrTex;
// Bolt-free HDR background. Equal to hdrTex when no lightning coverage target is active.
uniform sampler2D lightningBackgroundTex;
// Share of the lightning emission (hdrTex - background) that reaches the bloom pyramid.
uniform float lightningBloomScale;
out vec3 fragmentColor;

void main()
{
  vec3 sceneCol = texture(hdrTex, texCoord).rgb;
  vec3 background = texture(lightningBackgroundTex, texCoord).rgb;

  // Lightning emission is scaled before extraction, so the upstream full-strength
  // pyramid does not wash the frame at this build's 18x lightning gain. Everything
  // else in the scene (sky, clouds, rod coronas) reaches bloom unchanged.
  vec3 outputCol = background + (sceneCol - background) * lightningBloomScale;
  // Prevent a non-finite scene sample from contaminating the bloom pyramid.
  if (any(isnan(outputCol)) || any(isinf(outputCol))) {
    fragmentColor = vec3(0.0);
    return;
  }

  // Threshold above normal clouds/sky (HDR <= 1.05) so daylight haze stays out of
  // the pyramid. Above it, light is extracted at Niels747's original 2% (0.02).
  float peak = max(outputCol.r, max(outputCol.g, outputCol.b));
  float excess = max(peak - 1.05, 0.0);
#ifdef BLOOM_DISCARD_DARK
  if (excess <= 0.0)
    discard;
#endif
  float gain = excess > 0.0 ? (excess / peak) * 0.02 : 0.0;

  // The extraction is bounded, and that bound is what keeps a bolt's glow round.
  // A return stroke is written up to HDR_CEILING (60,000), so the upstream 2% turns
  // one bolt texel into a bloom source of ~1200 - a thousand times white. Every mip
  // of the pyramid then saturated over its whole footprint, and the saturated area
  // took the shape of the mip grid the coarse levels were built on: concentric
  // white rectangles around the channel, which is what the eye reads as weird white
  // squares. 24 still saturates the channel's own core (it is a lightning bolt) but
  // leaves the halo behind it graded, so the glow fades instead of flooding, and
  // nothing the scene can contain (a sunlit cloud peaks near 5) reaches the bound.
  const float BLOOM_SOURCE_CEILING = 24.0;

  fragmentColor = min(outputCol * gain, vec3(BLOOM_SOURCE_CEILING));
}

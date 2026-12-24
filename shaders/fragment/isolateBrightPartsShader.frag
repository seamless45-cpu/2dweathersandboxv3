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
// Without coverage targets the background is the scene, and a bolt cannot be told apart by
// subtraction. The 1x1 strike gate, written this frame, says whether one is in it.
uniform bool lightningInScene;
uniform sampler2D lightningActiveTex;
// r: bolt coverage. g: coverage x how hard that strike type glows (ordinary negative CG = 1).
uniform sampler2D lightningCoverageTex;
// a: the part of the bright light that is lightning, so the post pass can treat only its glow.
out vec4 fragmentColor;

void main()
{
  vec3 sceneCol = texture(hdrTex, texCoord).rgb;
  vec3 background = texture(lightningBackgroundTex, texCoord).rgb;

  // A return stroke sits at the HDR ceiling (60000). At full strength the pyramid's
  // 1/distance tail turned it into a white oval over the whole view. Saturate the
  // lightning emission toward lightningBloomMax instead, so it still fades as the stroke
  // does; the high half point leaves leaders and faint branches crisp. The maximum is
  // high enough to light a wide halo: the post pass stops the glow next to the channel
  // from clipping to white. Everything else in the scene (sky, clouds, rod coronas)
  // reaches bloom unchanged.
  const float lightningBloomMax = 3000.0;
  const float lightningBloomHalf = 12000.0; // emission that glows at half the maximum
  vec3 lightning = sceneCol - background;
  float lightningPeak = max(lightning.r, max(lightning.g, lightning.b));
  vec2 cover = texture(lightningCoverageTex, texCoord).rg;
  float typeGlow = cover.r > 1e-4 ? clamp(cover.g / cover.r, 0.0, 4.0) : 1.0;
  lightning *= lightningBloomScale * typeGlow * lightningBloomMax / (max(lightningPeak, 0.0) + lightningBloomHalf);
  vec3 outputCol = background + lightning;
  float boltPeak = max(max(lightning.r, max(lightning.g, lightning.b)), 0.0);
  // Frames without coverage targets (the first ones of a natural strike, before the CPU has
  // heard of it, and canvases too large for the targets) have the bolt in the scene itself.
  // While one is on screen, saturate whatever is far brighter than lit cloud.
  if (lightningInScene) {
    const float litCloudMax = 10.0;
    float scenePeak = max(outputCol.r, max(outputCol.g, outputCol.b));
    float over = scenePeak - litCloudMax;
    if (over > 0.0 && texelFetch(lightningActiveTex, ivec2(0, 0), 0).r > 0.5) {
      outputCol *= (litCloudMax + over * lightningBloomMax / (over + lightningBloomHalf)) / scenePeak;
      boltPeak = max(outputCol.r, max(outputCol.g, outputCol.b));
    }
  }
  // Prevent a non-finite scene sample from contaminating the bloom pyramid.
  if (any(isnan(outputCol)) || any(isinf(outputCol))) {
    fragmentColor = vec4(0.0);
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

  fragmentColor = vec4(outputCol, min(boltPeak, peak)) * gain;
}

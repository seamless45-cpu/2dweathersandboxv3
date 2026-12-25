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
// True only when the coverage target really exists. Without it the app aliases the scene to
// this sampler, including in setup mode where lightningInScene is false by design.
uniform bool lightningCoverageEnabled;
// Optional high-resolution channel radiance and its separate coverage. When present,
// these replace only the low-resolution channel share; the rest of the scene and
// the existing no-detail fallback stay on their original path.
uniform sampler2D lightningDetailTex;
uniform sampler2D lightningDetailCoverageTex;
uniform bool lightningDetailEnabled;
// a: the part of the bright light that is lightning, so the post pass can treat only its glow.
out vec4 fragmentColor;

void main()
{
  vec3 sceneCol = texture(hdrTex, texCoord).rgb;

  vec3 background = texture(lightningBackgroundTex, texCoord).rgb;

  // Without a bolt-free background there is no safe way to subtract the channel.
  // `background` aliases the scene, so the lightning difference and its alpha are
  // zero. The ordinary thresholded bright pass remains available during onset;
  // the active uncovered fallback below additionally bounds very bright peaks.
  // The explicit coverage flag protects setup/quiet frames where the coverage
  // sampler is only an alias and must not be interpreted as a mask.

  // Non-strike frames retain bounded strike isolation and the ordinary bright pass.
  // A return stroke sits at the HDR ceiling (60000). At full strength the pyramid's
  // 1/distance tail turned it into a white oval over the whole view. Saturate the
  // lightning emission toward lightningBloomMax instead, so it still fades as the stroke
  // does; the high half point leaves leaders and faint branches crisp. The maximum is
  // high enough to light a wide halo: the post pass stops the glow next to the channel
  // from clipping to white. Everything else in the scene (sky, clouds, rod coronas)
  // reaches bloom unchanged.
  // Keep the core bounded, but do not starve the blurred outer halo. The post
  // pass shapes this share before tone mapping; a 12000 ceiling restores the
  // visible halo without restoring the old raw whole-scene 2% feed.
  const float lightningBloomMax = 12000.0;
  const float lightningBloomHalf = 12000.0; // emission that glows at half the maximum
  vec3 lightning = sceneCol - background;
  // The app aliases this sampler to the scene when no coverage target exists.
  // Never interpret that alias as a bolt mask or a strike-type multiplier.
  vec2 cover = lightningCoverageEnabled ? texture(lightningCoverageTex, texCoord).rg : vec2(0.0);
  if (lightningDetailEnabled) {
    vec3 detailChannel = texture(lightningDetailTex, texCoord).rgb;
    vec2 detailCover = texture(lightningDetailCoverageTex, texCoord).rg;
    float detailCoverage = detailCover.r;
    if (detailCoverage > 1e-6 || max(detailChannel.r, max(detailChannel.g, detailChannel.b)) > 1e-6) {
      // Replace only the channel share. Other bright scene content remains in
      // `background`, and pixels outside the detail draw keep the old fallback.
      lightning = detailChannel;
      cover = detailCover;
    }
  }
  float lightningPeak = max(lightning.r, max(lightning.g, lightning.b));
  float typeGlow = cover.r > 1e-4 ? clamp(cover.g / cover.r, 0.0, 4.0) : 1.0;
  lightning *= lightningBloomScale * typeGlow * lightningBloomMax / (max(lightningPeak, 0.0) + lightningBloomHalf);
  vec3 outputCol = background + lightning;
  float boltPeak = max(max(lightning.r, max(lightning.g, lightning.b)), 0.0);
  // Prevent a non-finite scene sample from contaminating the bloom pyramid.
  if (any(isnan(outputCol)) || any(isinf(outputCol))) {
    fragmentColor = vec4(0.0);
    return;
  }

  // On the uncovered active-strike path there is no bolt-free background and
  // therefore no per-pixel bolt mask. Do not return raw whole-scene bloom and
  // do not discard the strike either: conservatively compress only HDR values
  // above the lit-cloud ceiling while the real activity gate is set. This keeps
  // a bounded glow on a visible bolt; dim clouds and quiet highlights retain
  // the ordinary thresholded path below. Before that gate answers, the ordinary
  // path is used instead of the removed raw parity feed. The gate, rather than
  // lightningInScene alone, prevents idle bright lamps from being reshaped.
  if (lightningInScene && !lightningCoverageEnabled &&
      texelFetch(lightningActiveTex, ivec2(0, 0), 0).r > 0.5) {
    const float litCloudMax = 10.0;
    float scenePeak = max(outputCol.r, max(outputCol.g, outputCol.b));
    float over = scenePeak - litCloudMax;
    if (over > 0.0) {
      float boundedPeak = litCloudMax + over * lightningBloomMax / (over + lightningBloomHalf);
      outputCol *= boundedPeak / scenePeak;
    }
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

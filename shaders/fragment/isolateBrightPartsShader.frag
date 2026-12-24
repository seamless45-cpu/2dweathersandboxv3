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
// Active strikes use Niels747's original bright pass: the complete HDR scene, multiplied by
// 0.02, with no lightning cap or type weighting. Keeping this as a runtime path avoids a
// shader compile when a strike starts and leaves ordinary scene bloom untouched.
uniform bool lightningBloomParity;
// a: the part of the bright light that is lightning, so the post pass can treat only its glow.
out vec4 fragmentColor;

void main()
{
  vec3 sceneCol = texture(hdrTex, texCoord).rgb;

  if (lightningBloomParity) {
    // Niels747 feeds the raw HDR scene to the pyramid at 2%. In particular, do not subtract
    // the bolt-free background, saturate the return stroke, or weight it by strike type here:
    // those operations were what made the fork's glow much weaker than upstream.
    if (any(isnan(sceneCol)) || any(isinf(sceneCol))) {
      fragmentColor = vec4(0.0);
      return;
    }
#ifdef BLOOM_DISCARD_DARK
    // The gated variant still answers "is anything bright?" for the asynchronous query.
    // Forced strike frames do not define this macro and write every pixel, as upstream does.
    if (max(sceneCol.r, max(sceneCol.g, sceneCol.b)) <= 1.05)
      discard;
#endif
    // Alpha is deliberately zero: the post pass must not reshape this upstream bloom.
    fragmentColor = vec4(sceneCol * 0.02, 0.0);
    return;
  }

  vec3 background = texture(lightningBackgroundTex, texCoord).rgb;

  // Non-strike frames retain the fork's bounded isolation path. Active strike frames return
  // through the upstream-parity branch above before any of this work is needed.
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
  // Reuse the gate only for pixels above the lit-cloud ceiling, so quiet dark pixels do not
  // pay for another fetch. The raw override below handles that onset frame as well.
  bool sceneStrike = false;
  if (lightningInScene) {
    const float litCloudMax = 10.0;
    float scenePeak = max(outputCol.r, max(outputCol.g, outputCol.b));
    float over = scenePeak - litCloudMax;
    if (over > 0.0 && texelFetch(lightningActiveTex, ivec2(0, 0), 0).r > 0.5)
      sceneStrike = true;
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

  // A coverage mask can appear before the CPU's activity flag does. In that case, and in
  // the no-coverage onset path above, emit the bolt itself with the same raw 2% feed as the
  // steady-state parity branch. Without a coverage target the sampler aliases the scene, so
  // its red channel is not a mask and must not trigger this override. Non-bolt highlights
  // keep the bounded path above.
  if (sceneStrike || (lightningCoverageEnabled && cover.r > 1e-4)) {
    fragmentColor = vec4(sceneCol * 0.02, 0.0);
    return;
  }

  fragmentColor = vec4(outputCol, min(boltPeak, peak)) * gain;
}

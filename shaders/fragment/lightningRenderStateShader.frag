#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D lightningDataTex;
uniform float iterNum;
uniform vec2 resolution;
uniform vec2 aspectRatios;
uniform float cellHeight;
uniform sampler2D rodDataTex;
uniform int rodCount;
uniform float rodHeight;
vec2 texCoord;
vec2 texelSize;
float dryLapse;
#include "common.glsl"
float calcLightningTime(float startIterNum)
{
  float lightningTime = iterNum - startIterNum;
  return lightningTime / 5.0; // zero-latency flash timeline from trigger iteration
}

// The intensity curve used to peak at t=0 while the channel was still a
// dim leader, leaving the first return far weaker than later restrikes. Hold
// its peak through attachment and the return front, then rejoin the original
// curve before even the shortest IC restrike period. Do not extend the slot.
float firstReturnIntensity(float time, float intensity, float holdEnd, float fadeEnd)
{
  return (1.0 / 0.05 - 0.005) * intensity * intensity *
         (1.0 - smoothstep(holdEnd, fadeEnd, time));
}

float lightningIntensityOverTime(float Tin, vec2 lightningPos, float intensity)
{
  // The whole strike timeline is stretched or compressed by lifetimeScale so
  // intra-cloud flashes die sooner and +CC discharges linger - and the slot
  // manager holds the slot for exactly trainEnd * lifetimeScale, matching.
  float T0 = Tin / max(lightningLifetimeScale(vec4(lightningPos, 0., intensity)), 1e-3);

  vec4 strike = vec4(lightningPos, 0., intensity);
  float repeatPeriod = lightningRepeatPeriod(strike);          // per-strike spacing (shared with the slot manager)
  float numFlashes = lightningFlickers(strike);                 // 0.4

  float minT = max(T0 - (repeatPeriod * numFlashes), 0.);

  float T = max(mod(T0, repeatPeriod), minT);

  float curve = max((1. / (0.05 + pow(T * 2.0, 3.))) - 0.005, 0.) * pow(intensity, 2.0);
  return max(curve, firstReturnIntensity(Tin, intensity, 0.65, 0.78));
}

// Niels747's ordinary CG return curve: the leader occupies the first unit,
// then the original position-seeded restrike train and decay run unchanged.
float upstreamGroundIntensity(float time, vec2 pos, float intensity)
{
  float T0 = time - 1.0;
  float repeatPeriod = map_range(random2d(pos), 0.0, 1.0, 1.5, 3.0);
  float flashes = floor(map_range(random2d(pos * 2.737250), 0.0, 1.0, 1.0, max(intensity - 0.5, 0.0) * 2.0));
  float minT = max(T0 - repeatPeriod * flashes, 0.0);
  float T = max(mod(T0, repeatPeriod), minT);
  return max(1.0 / (0.05 + pow(T * 2.0, 3.0)) - 0.005, 0.0) * pow(intensity, 2.0);
}


vec4 rodDataAt(int index)
{
  return texelFetch(rodDataTex, ivec2(index, 0), 0);
}
// Lower bound in the sorted rod table; no per-fragment scan of distant rods.
int rodLowerBound(float x)
{
  int lo = 0, hi = rodCount;
  while (lo < hi) {
    int mid = (lo + hi) / 2;
    if (rodDataAt(mid).x < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
float findCapturedRodTipY(float strikeX)
{
  int index = rodLowerBound(strikeX - 1e-5);
  if (index < rodCount) {
    vec4 rod = rodDataAt(index);
    if (abs(strikeX - rod.x) < 1e-5)
      return rod.y + rodHeight * ((rod.z > 0.5 && rod.z < 1.5) ? 1.8 : 1.0) / max(resolution.y, 1.0); // super rods stand taller; vapor vents are ordinary height
  }
  return -1.0;
}

float lightningHeightScale()
{
  return (cellHeight * float(resolution.y) * 0.001) / 12.0;
}

// Conservative screen-space AABB for the channel emitted by one strike. The
// full-resolution scene uses this only when its broad-light cache is active:
// outside the AABB the channel functions return zero, while the cached pass
// still evaluates the smooth illumination everywhere. Bounds are deliberately
// no tighter than the existing renderer's own early-out tests. In particular,
// captured CGs get extra horizontal room for their rod bend and artwork shear.
// vec4 is (minX, maxX, minY, maxY); an empty AABB has min > max. An all-zero
// AABB is treated as unavailable by the scene, which safely disables culling.
vec4 lightningChannelBoundsRaw(vec4 data, vec4 meta, float rodTipY)
{
  vec2 pos = data.xy;
  float metaRawZ = artificialMetaRawZ(meta.z);
  bool isFlash = data[INTENSITY] <= LIGHTNING_IC_MAX_INTENSITY;
  bool isGeneratorStrike = abs(meta.y - 7.0) < 0.25;
  bool isExternalPositive = !isFlash && abs(meta.y - 1.0) < 0.25 && !isGeneratorStrike;
  bool isCloudToCloud = !isFlash && meta.y >= 1.5 && !isGeneratorStrike;
  bool isPositiveIC = isFlash && meta.y >= 3.5;

  if (isExternalPositive) {
    // Same conservative rectangle as displayExternalLightning's first clip.
    float endY = rodTipY >= 0.0 ? rodTipY : 0.0;
    float hw = (meta.x - pos.x) * aspectRatios[0];
    float topY = rodTipY >= 0.0 ? max(pos.y, endY + 0.04) : pos.y;
    float vertical = max(topY - endY, 0.05);
    float pad = 0.35 * max(vertical, 0.35);
    float minPx = min(0.0, hw) - pad;
    float maxPx = max(0.0, hw) + pad;
    float bound0 = pos.x + minPx / aspectRatios[0];
    float bound1 = pos.x + maxPx / aspectRatios[0];
    return vec4(min(bound0, bound1), max(bound0, bound1),
                endY, endY + vertical * 1.25 + pad);
  }

  if (isGeneratorStrike || isCloudToCloud) {
    // Same endpoint rectangle as the CC and generator renderers.
    vec2 start = vec2(meta.x * aspectRatios[0], pos.y);
    vec2 end = vec2(pos.x * aspectRatios[0], metaRawZ);
    float span = length(end - start);
    if (span < 1e-4) return vec4(1.0, 0.0, 0.0, 0.0);
    vec2 pad = vec2(span * 1.1);
    vec2 lo = min(start, end) - pad;
    vec2 hi = max(start, end) + pad;
    float bound0 = lo.x / aspectRatios[0];
    float bound1 = hi.x / aspectRatios[0];
    return vec4(min(bound0, bound1), max(bound0, bound1), lo.y, hi.y);
  }

  if (isFlash) {
    // displayAdaptedFlash's conservative square, including its aspect scale.
    float height = (isPositiveIC ? 0.095 : 0.075) * lightningHeightScale();
    float reach = height * 2.0 * 1.7;
    float bound0 = pos.x - reach / aspectRatios[0];
    float bound1 = pos.x + reach / aspectRatios[0];
    return vec4(min(bound0, bound1), max(bound0, bound1),
                pos.y - reach, pos.y + reach);
  }

  // displayLightning, including legacy ground-stroke variants which use the
  // same renderer. The y clip is linear; the x clip is an affine projection.
  bool rodHit = rodTipY >= 0.0;
  float endY = rodHit ? rodTipY : 0.0;
  float topY = rodHit ? max(pos.y, endY + 0.04) : pos.y;
  float spanY = max(topY - endY, 0.04);
  float scaleMult = 1.0 / spanY;
  float xScale = scaleMult * aspectRatios[0] / 0.5; // lightningTexAspect = 0.5
  float x0 = pos.x + (0.01 - 0.5) / xScale;
  float x1 = pos.x + (1.01 - 0.5) / xScale;
  float minX = min(x0, x1), maxX = max(x0, x1);
  float minY = topY - 1.01 * spanY;
  float maxY = topY - 0.01 * spanY;
  if (rodHit) {
    // The bend can contribute originOffset*(1-bend), and the artwork shear is
    // clamped to [-0.45, 0.45] by findBoltBottomU. Use 0.5 as a safe bound.
    float originOffset = meta.x - pos.x;
    float xPad = abs(originOffset) + 0.5 / max(abs(xScale), 1e-20);
    minX -= xPad;
    maxX += xPad;
  }
  return vec4(minX, maxX, minY, maxY);
}

vec4 lightningChannelBounds(vec4 data, vec4 meta, float rodTipY)
{
  vec4 bounds = lightningChannelBoundsRaw(data, meta, rodTipY);
  // Do not let a malformed metadata value turn into a dangerous culling
  // rectangle. NaN and infinity fail this comparison; the scene treats an
  // all-zero result as unavailable and keeps its original per-pixel path.
  bool finite = all(lessThan(abs(bounds), vec4(1e20)));
  if (!finite || all(equal(bounds, vec4(0.0))) ||
      bounds.x > bounds.y || bounds.z > bounds.w)
    return vec4(0.0);
  // Different shader invocations can round the same affine projection by a
  // few ulps. A small world-space margin keeps edge pixels conservatively in.
  return bounds + vec4(-0.0001, 0.0001, -0.0001, 0.0001);
}

out vec4 stateOutput;
void main()
{
  int slot = int(gl_FragCoord.x);
  stateOutput = vec4(0.0);
    vec4 lightningData = texelFetch(lightningDataTex, ivec2(slot, 0), 0);
    float lightningStartIterNum = lightningData[START_ITERNUM];
    if (lightningStartIterNum <= 0.0 || iterNum >= lightningStartIterNum + 2048.0)
      return; // empty or certainly expired; avoid metadata and lifetime hashes
    // The longest supported ordinary parent is under 140 iterations; even the
    // 8x legacy duration and 100-iteration optical minimum stay below 2048.
    // Recent strikes still use their exact end calculation below.
    vec4 lightningMeta = texelFetch(lightningDataTex, ivec2(slot, 1), 0);
    // Artificial (manually clicked) strikes mark their meta.z with the +10
    // offset; metaRawZ recovers the real height/sentinel, metaArt flags them.
    float metaRawZ = artificialMetaRawZ(lightningMeta.z);
    bool metaArt = artificialMeta(lightningMeta.z);
    // The parent channel retains its own animation even if an optical effect
    // keeps the slot alive longer for visibility at high iteration rates.
    // A loaded legacy upward-leader slot must not be reinterpreted as CC.
    if (abs(lightningMeta.y - 5.0) < 0.25)
      return;
    if (iterNum < lightningStartIterNum || (metaArt
        ? iterNum >= lightningSlotEnd(lightningData, lightningMeta)
        : iterNum >= parentStrikeAnimEnd(lightningData, lightningMeta)))
      return;

    vec2 lightningPos = lightningData.xy;
    bool isGeneratorStrike = abs(lightningMeta.y - 7.0) < 0.25;
    // metaArt timeline would run at 1/20 speed; the generator discharge runs on
    // its own stretched clock so the whole single-stroke event spans about
    // half a second at default iteration rates.
    float lightningTime = isGeneratorStrike
      ? (iterNum - lightningStartIterNum) / 120.0
      : (metaArt ? (iterNum - lightningStartIterNum) / 20.0 : calcLightningTime(lightningStartIterNum));
    if (isGeneratorStrike && lightningTime >= 2.93)
      return; // the single return stroke is over
    // Every strike starts directly on the trigger iteration with zero fixed delay.
    bool ordinaryCG = lightningData[INTENSITY] > LIGHTNING_IC_MAX_INTENSITY && abs(lightningMeta.y) < 0.25;
    float currentLightningIntensity = ordinaryCG
      ? upstreamGroundIntensity(lightningTime, lightningPos, lightningData[INTENSITY])
      : lightningIntensityOverTime(lightningTime, lightningPos, lightningData[INTENSITY]);
    if (currentLightningIntensity <= 0.0 && !(ordinaryCG && lightningTime <= 1.0))
      return;

    // The two kinds, two channels: a stroke is one channel down the picture, a
    // flash is a network spreading across the sky (see displayLightning and
    // displayFlash). The kind is a fact about the strike - its intensity - and it
    // is also what a lightning rod snaps to.
    //
    // A flash is not masked to the cloud it was born in. Its channels leave one deck
    // and carry on through the clear air to the next, which is what cloud-to-cloud
    // lightning is, and what a mask on cloud density threw away: every channel was
    // cut off at its own cloud's edge. What still applies to both kinds is the
    // cloud's attenuation of the *light* at the end of this function, which is a
    // filter on how bright a channel seen through a cloud is, not a mask on whether
    // the channel exists.
    bool isFlash = lightningData[INTENSITY] <= LIGHTNING_IC_MAX_INTENSITY;
    bool isPositiveIC = isFlash && lightningMeta.y >= 3.5;
    bool isExternalPositive = !isFlash && abs(lightningMeta.y - 1.0) < 0.25 && !isGeneratorStrike;
    bool isCloudToCloud = !isFlash && lightningMeta.y >= 1.5 && !isGeneratorStrike;
    bool isPositiveCC = isCloudToCloud && lightningMeta.y >= 2.5;
    bool isSuperbolt = isExternalPositive && lightningMeta.w >= 0.5;
    bool isHyperbolt = isExternalPositive && lightningMeta.w >= 1.5;
    const float superboltBrightnessMult = 12.0;
    const float superboltDurationShorten = 0.1;
    const float hyperboltBrightnessMult = 30.0; // 2.5x a superbolt
    const float hyperboltDurationShorten = 2.624; // 2.924 - 0.3: a 0.3 second lifetime
    float strokeBrightnessMult = isHyperbolt ? hyperboltBrightnessMult : superboltBrightnessMult;
    float strokeDurationShorten = isHyperbolt ? hyperboltDurationShorten : superboltDurationShorten;
    float effectiveLightningTime = lightningTime;
    float ccIntensityGain = 1.0;
    float ccTailFade = 1.0;
    float extCurve = 0.0;
    // Ordinary ground strokes and IC flashes never use CC/external tail or
    // intensity calculations. The classification is per strike, so this
    // coherent branch avoids multiple hashes, flicker curves and powers for
    // every affected screen fragment without changing any strike timing.
    if (isExternalPositive || isCloudToCloud) {
      float repeatPeriod = map_range(random2d(lightningPos), 0., 1., 1.5, 3.0);
      float flickers = lightningFlickers(lightningData);
      if (isSuperbolt && lightningTime >= repeatPeriod * flickers + (2.924 - strokeDurationShorten))
        return;
      effectiveLightningTime = isSuperbolt && lightningTime > 0.0
        ? lightningTime + strokeDurationShorten * smoothstep(0.0, 0.35, lightningTime)
        : lightningTime;
      if (isSuperbolt) {
        currentLightningIntensity = lightningIntensityOverTime(effectiveLightningTime, lightningPos, lightningData[INTENSITY]);
        if (currentLightningIntensity <= 0.0)
          return;
      }
      float tailT = max(effectiveLightningTime - repeatPeriod * flickers, 0.0);
      if (isCloudToCloud) {
        ccTailFade = pow(smoothstep(2.924, 1.25, tailT), 2.2);
        ccIntensityGain = (isPositiveCC ? 1.5 : 1.0) * (1.8 / max(pow(lightningData[INTENSITY], 2.0), 0.1));
      }
      if (isExternalPositive) {
        float extTailFade = pow(smoothstep(2.924, 1.15, tailT), 2.4);
        float extBaseIntensity = clamp(mix(1.8, 3.4, (lightningData[INTENSITY] - 4.6) / 0.8), 1.8, 3.4);
        float extIntensityGain = pow(extBaseIntensity / max(lightningData[INTENSITY], 1.0), 2.0);
        extCurve = currentLightningIntensity * extIntensityGain * extTailFade;
        if (isHyperbolt)
          extCurve = max(extCurve, firstReturnIntensity(lightningTime, lightningData[INTENSITY], 0.10, 0.26) * extIntensityGain);
      }
    }
    // Rows 0–1 retain the exact timeline. Rows 2–3 cache the seeded IC, CC and
    // generator shape parameters, which depend on the strike, not the pixel.
    // Row 3.w also caches the strike's Kelvin temperature; all rows are float32,
    // so the display and illumination passes can share them without per-pixel hashes.
    // Row 4 caches a conservative channel AABB for full-screen culling. Row 5
    // caches the final Planck RGB colour and variant glow (positive alpha also
    // marks a valid strike); unlike the shape rows, this is independent of geometry.
    float lightningKelvin = lightningStrikeTemperature(lightningData, lightningMeta);
    int row = int(gl_FragCoord.y);
    if (row == 0) {
      stateOutput = vec4(lightningTime, currentLightningIntensity, effectiveLightningTime, 1.0);
    } else if (row == 1) {
      // Row 1's spare component carries the captured mast tip. Resolve the
      // sorted rod lookup once per strike here instead of binary-searching the
      // rod table for every scene pixel in the full-screen lightning shader.
      float capturedRodTipY = (ordinaryCG || isExternalPositive)
        ? findCapturedRodTipY(lightningPos.x) : -1.0;
      stateOutput = vec4(ccIntensityGain, ccTailFade, extCurve, capturedRodTipY);
    } else if (row == 5) {
      // planckBlackbody contains logarithms, powers and normalization. Evaluate
      // it and the variant glow for six slots here, not once for every scene or
      // illumination pixel. Alpha is the glow, which is always positive for a
      // valid strike and zero for an inactive/incomplete slot.
      stateOutput = variantLookWithColor(planckBlackbody(lightningKelvin),
        isFlash, isPositiveIC, isCloudToCloud, isPositiveCC,
        isGeneratorStrike, isExternalPositive, isSuperbolt, isHyperbolt);
    } else if (row == 4) {
      float boundsRodTipY = (ordinaryCG || isExternalPositive)
        ? findCapturedRodTipY(lightningPos.x) : -1.0;
      stateOutput = lightningChannelBounds(lightningData, lightningMeta, boundsRodTipY);
    } else if (isFlash || isCloudToCloud) {
      float seed, shape;
      if (isFlash) {
        seed = random2d(vec2(lightningPos.x * 37.7 + lightningPos.y * 13.3, lightningPos.y * 29.1 + 3.17));
        shape = random2d(vec2(lightningPos.x * 61.3 + 7.9, lightningPos.y * 41.7 + 5.1));
      } else {
        vec2 originPos = vec2(lightningMeta.x, lightningPos.y);
        vec2 targetPos = vec2(lightningPos.x, metaRawZ);
        seed = random2d(vec2(originPos.x * 29.1 + originPos.y * 17.7,
                             targetPos.x * 41.3 + targetPos.y * 13.9));
        shape = random2d(vec2(targetPos.y * 61.1 + 11.7, originPos.x * 47.9 + 8.3));
      }
      vec2 axis = vec2(0.0);
      if (isFlash) {
        float angle = mix(-0.70, 0.70, seed);
        float direction = shape < 0.5 ? -1.0 : 1.0;
        axis = direction * vec2(cos(angle), sin(angle));
      }
      float bow = (seed < 0.5 ? -1.0 : 1.0) * mix(0.65, 1.05, shape);
      float skew = mix(-0.65, 0.65, seed);
      stateOutput = row == 2 ? vec4(seed, shape, axis) : vec4(bow, skew, 0.0, lightningKelvin);
    } else if (isGeneratorStrike) {
      // Lightning generator: cloud source (meta.x, data.y) arches down to the
      // rod tip (data.x, tipY in metaRawZ). Seed/shape from both endpoints.
      vec2 originPos = vec2(lightningMeta.x, lightningPos.y);
      vec2 targetPos = vec2(lightningPos.x, metaRawZ);
      float seed = random2d(vec2(originPos.x * 29.1 + originPos.y * 17.7,
                                 targetPos.x * 41.3 + targetPos.y * 13.9));
      float shape = random2d(vec2(targetPos.y * 61.1 + 11.7, originPos.x * 47.9 + 8.3));
      float bow = (seed < 0.5 ? -1.0 : 1.0) * mix(0.30, 0.62, shape); // a shorter, stiffer arc
      float skew = mix(-0.35, 0.35, seed);
      stateOutput = row == 2 ? vec4(seed, shape, vec2(0.0)) : vec4(bow, skew, 0.0, lightningKelvin);
    } else if (row == 2 || row == 3) {
      // Ordinary CG and external positive strikes have no cloud-shape row.
      // Keep row 3.w as their temperature cache too.
      stateOutput = vec4(0.0, 0.0, 0.0, lightningKelvin);
    }
}

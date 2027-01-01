#version 300 es
precision highp float;
precision highp sampler2D;
precision highp isampler2D;

in vec2 texCoord;        // this

uniform vec2 resolution; // sim resolution
uniform vec2 texelSize;

uniform float exposure;

uniform sampler2D hdrTex;
uniform sampler2D lightningCoverageTex;
uniform sampler2D lightningBackgroundTex;
uniform bool lightningCoverageEnabled;
uniform sampler2D lightningDetailTex;
uniform sampler2D lightningDetailCoverageTex;
uniform bool lightningDetailEnabled;
uniform sampler2D bloomTex;
uniform sampler2D historyTex;
uniform vec2 outputTexelSize;
uniform vec2 canvasTexelSize;
uniform bool zoomSupersampleEnabled;
uniform bool spatialUpscalingEnabled;
uniform bool bloomEnabled;
uniform bool toneMappingEnabled;
uniform bool fxaaEnabled;
uniform bool temporalAAEnabled;
uniform bool temporalHistoryValid;
uniform bool motionBlurEnabled;
uniform bool motionBlurHistoryValid;
uniform float motionBlurStrength; // 0..12 multiplier; 1 = legacy 100%, 3.5 = legacy 350%
// The shutter applies a 2x visual boost while preserving those control values.
uniform vec3 motionBlurView;        // current render view (x, y, zoom) including shake
uniform vec3 motionBlurPrevView;    // view the history texture was rendered with
uniform vec2 motionBlurAspects;     // (sim aspect, canvas aspect)
uniform sampler2D velocityTex;      // fluid state: xy = velocity in cells per iteration
uniform isampler2D motionBlurWallTex; // solid terrain stays fixed in world space
uniform vec2 motionBlurResolution;  // simulation grid in cells
uniform float motionBlurIterPerFrame; // actual simulation steps since the previous rendered frame
uniform bool motionBlurWrap;
out vec4 fragmentColor;


// This pass only needs the gamma constants. Including the complete display
// helper library here adds unused functions and uniforms to mobile shader
// compilation and linking without changing any active post-processing effect.
const float GAMMA = 2.0;
const vec3 ONE_OVER_GAMMA = vec3(1. / GAMMA);

float luminance(vec3 color)
{
  return dot(color, vec3(0.299, 0.587, 0.114));
}

/*
 * Nothing that reaches the tonemap may be infinite or NaN.
 *
 * The tonemap below divides a value by a polynomial of itself, so an infinity
 * comes out as NaN, and one NaN pixel is enough: FXAA samples it into its
 * neighbours, temporal AA writes it into the history and it spreads over the
 * frame from there. Both inputs are 16-bit float buffers written through
 * softHdrClamp() and a bounded bright pass, so in practice this is a backstop;
 * it costs two comparisons and it means no future change to what is written into
 * the HDR buffer can put a dead pixel on screen.
 */
const float hdrReadCeiling = 65504.0; // the largest finite value of a 16F texel
vec3 safeSample(vec3 value)
{
  if (isnan(value.r) || isnan(value.g) || isnan(value.b))
    return vec3(0.0);
  return clamp(value, vec3(0.0), vec3(hdrReadCeiling));
}

vec3 mapRadiance(vec3 color)
{
  float hdrPeak = max(color.r, max(color.g, color.b));
  if (hdrPeak > hdrReadCeiling)
    color *= hdrReadCeiling / max(hdrPeak, 1e-6);
  color *= exposure;
  if (toneMappingEnabled) {
    // Standard Narkowicz ACES with 0.6 pre-exposure applied per channel so
    // intense lightning cores naturally saturate toward white-hot while
    // preserving midtone cloud contrast and colored bolt halos.
    vec3 x = color * 0.6;
    color = clamp((x * (2.51 * x + 0.03)) /
                  (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }
  return clamp(pow(max(color, vec3(0.0)), ONE_OVER_GAMMA), 0.0, 1.0);
}

// A reused lightning bloom was built for the previous view. This maps a screen position of
// this frame into that one (xy = scale - 1, zw = offset; all zero for a fresh pyramid), so
// the glow stays on the bolt through a zoom, pan or shake.
uniform vec4 bloomReprojection;

// The bright pass keeps the lightning share of the glow in alpha, and only that share is
// shaped here; other glow passes through unchanged. The share becomes a wide halo in a
// deeper tone of the strike's colour, which levels off below the ceiling instead of
// washing the sky to white, plus a white-hot core where the channel itself is. Glow below
// the knee keeps its strength, so stronger strikes light a wider halo.
const float lightningGlowKnee = 0.25;
const float lightningGlowCeiling = 1.0;
const float lightningCoreStart = 6.0;
const float lightningCoreFull = 30.0;
const float lightningCoreGain = 0.9;
vec3 shapedBloom(vec4 sampled)
{
  vec3 bloom = safeSample(sampled.rgb);
  // Most pixels carry no bloom on most frames. Skip the shaping maths on zero-glow taps
  // so clouds, sun, fire and empty sky do not pay for lightning shaping they do not have.
  // This also avoids that work on every FXAA / TAA / motion-blur tap.
  if (max(bloom.r, max(bloom.g, bloom.b)) <= 0.0)
    return bloom;
  float peak = max(bloom.r, max(bloom.g, bloom.b));
  float bolt = isnan(sampled.a) ? 0.0 : clamp(sampled.a, 0.0, peak);
  if (bolt > 0.0) {
    vec3 hue = bloom / peak;
    float room = lightningGlowCeiling - lightningGlowKnee;
    float over = max(bolt - lightningGlowKnee, 0.0) / room;
    float halo = min(bolt, lightningGlowKnee) + room * over / (1.0 + over);
    float core = lightningCoreGain * clamp((bolt - lightningCoreStart) / (lightningCoreFull - lightningCoreStart), 0.0, 1.0);
    // Swap the bolt's light (hue * bolt) for the halo in the squared hue and the core.
    bloom += hue * (halo + core - bolt) - (hue - hue * hue) * halo;
  }
  return bloom;
}

vec3 sourceMappedColor(vec2 uv)
{
  vec3 scene = safeSample(texture(hdrTex, uv).rgb);
  vec3 bloom = vec3(0.0);
  // Runtime uniforms, not #ifdefs. Lightning coverage and detail are on for the
  // frames around every strike and off in between; neither changes the program.
  if (bloomEnabled) {
    bloom = shapedBloom(texture(bloomTex, uv + uv * bloomReprojection.xy + bloomReprojection.zw)) * 0.990;
  }
  if (lightningDetailEnabled) {
    vec3 detailChannel = safeSample(texture(lightningDetailTex, uv).rgb);
    float detailCoverage = clamp(texture(lightningDetailCoverageTex, uv).r, 0.0, 1.0);
    if (detailCoverage > 1e-6 || max(detailChannel.r, max(detailChannel.g, detailChannel.b)) > 1e-6) {
      // The detail target contains full channel radiance and separate coverage,
      // not scene color. Start with the ordinary bolt-free background so the low-resolution
      // bolt is replaced, not added twice. A zero-coverage emission remains additive.
      vec3 background = safeSample(texture(lightningBackgroundTex, uv).rgb) + bloom;
      vec3 core = background + (detailCoverage > 1e-6 ? detailChannel / detailCoverage : detailChannel);
      if (detailCoverage > 1e-6)
        return mix(mapRadiance(background), mapRadiance(core), detailCoverage);
      return mapRadiance(core);
    }
  }
  if (lightningCoverageEnabled) {
    float coverage = clamp(texture(lightningCoverageTex, uv).r, 0.0, 1.0);
    if (coverage > 1e-6) {
      // Resolve the bright covered part before averaging it with the uncovered
      // background. Clipping an averaged HDR value would make even a tiny
      // fraction of a bright channel a solid white pixel.
      vec3 backgroundScene = safeSample(texture(lightningBackgroundTex, uv).rgb);
      vec3 background = backgroundScene + bloom;
      vec3 core = background + max(scene - backgroundScene, vec3(0.0)) / coverage;
      return mix(mapRadiance(background), mapRadiance(core), coverage);
    }
  }
  return mapRadiance(scene + bloom);
}

// Spatial reconstruction at output resolution. Bounded by the local source
// range, and adaptive: flat regions (smooth gradients, clear sky) get no
// sharpening at all, while genuine detail (lightning edges, cloud tops) is
// pushed harder than the old fixed 0.22 tap allowed. The source texture is
// already bilinearly filtered, so the weights are a bounded, contrast-scaled
// unsharp mask rather than a specular hallucination.
vec3 mappedColor(vec2 uv)
{
  vec3 center = sourceMappedColor(uv);
  if (!spatialUpscalingEnabled) return center;
  vec2 d = outputTexelSize;
  vec3 left = sourceMappedColor(uv - vec2(d.x, 0.0));
  vec3 right = sourceMappedColor(uv + vec2(d.x, 0.0));
  vec3 down = sourceMappedColor(uv - vec2(0.0, d.y));
  vec3 up = sourceMappedColor(uv + vec2(0.0, d.y));
  vec3 low = min(center, min(min(left, right), min(down, up)));
  vec3 high = max(center, max(max(left, right), max(down, up)));
  vec3 laplacian = 4.0 * center - left - right - down - up;
  float localContrast = max(high.r - low.r, max(high.g - low.g, high.b - low.b));
  // Zero sharpening on near-flat neighbourhoods; up to 0.55 on strong edges.
  float strength = 0.55 * smoothstep(0.02, 0.20, localContrast);
  return clamp(center + strength * laplacian, low, high);
}

void main()
{
  vec3 outputCol;
  // This is the full post path. Every optional path below is a `uniform bool`;
  // app.js also links a precompiled fast main for frames without zoom supersampling,
  // TAA, FXAA, or motion blur. Both programs share these mapping functions, and neither
  // is selected from a strike-dependent compile-time key.
  if (zoomSupersampleEnabled) {
    // Resolve display-mapped samples, not HDR averages: clipping HDR first
    // turns subpixel lightning into fully white square pixels.
    vec2 offset = canvasTexelSize * 0.25;
    outputCol = 0.25 * (mappedColor(texCoord + vec2(-offset.x, -offset.y)) +
                        mappedColor(texCoord + vec2( offset.x, -offset.y)) +
                        mappedColor(texCoord + vec2(-offset.x,  offset.y)) +
                        mappedColor(texCoord + vec2( offset.x,  offset.y)));
  } else {
    outputCol = mappedColor(texCoord);
  }
  // World-space reprojection shared by TAA and the motion-blur shutter.
  // TAA consumes its history texture; the lightweight shutter measures flow
  // through the previous view and gathers the current frame instead. Unproject
  // the current fragment into an absolute world position, backtrace it by the
  // fluid advection that acted since the previous frame, then project through
  // the previous view. With a stationary view and no fluid motion
  // previousNdc == ndc, so historyUV == texCoord and stationary TAA frames
  // blend exactly as before. Without reprojection the same screen UV is a
  // different part of the world — blending that in froze the old camera view
  // onto the new one as a ghost.
  bool historyValid = false;
  vec2 historyUV = texCoord;
  vec2 ndc = vec2(0.0);
  vec2 previousNdc = vec2(0.0);
  if ((temporalAAEnabled && temporalHistoryValid) || (motionBlurEnabled && motionBlurHistoryValid)) {
    ndc = texCoord * 2.0 - 1.0;
    float sa = motionBlurAspects.x;
    float ca = motionBlurAspects.y;
    float zoom = max(motionBlurView.z, 0.0001);
    vec2 worldUV = vec2((ndc.x / zoom - motionBlurView.x) * 0.5 + 0.5,
                   (ndc.y * sa / (zoom * ca) - motionBlurView.y * sa) * 0.5 + 0.5);
    vec2 sampleUV = worldUV;
    if (motionBlurWrap)
      sampleUV.x = fract(sampleUV.x);
    bool inWorld = sampleUV.x >= 0.0 && sampleUV.x <= 1.0 &&
                   sampleUV.y >= 0.0 && sampleUV.y <= 1.0;
    vec2 velocity = vec2(0.0);
    if (inWorld && motionBlurIterPerFrame > 0.0) {
      ivec2 cell = clamp(ivec2(sampleUV * motionBlurResolution), ivec2(0), ivec2(motionBlurResolution) - 1);
      if (texelFetch(motionBlurWallTex, cell, 0).y != 0)
        velocity = texture(velocityTex, sampleUV).xy;
    }
    vec2 previousWorld = worldUV - velocity * motionBlurIterPerFrame / max(motionBlurResolution, vec2(1.0));
    // Choose the closest periodic camera image only for wrapped worlds.
    if (motionBlurWrap) {
      float viewDelta = motionBlurPrevView.x - motionBlurView.x;
      previousWorld.x -= floor(viewDelta * 0.5 + 0.5);
    }
    previousNdc = vec2((previousWorld.x * 2.0 - 1.0 + motionBlurPrevView.x) * motionBlurPrevView.z,
                       (previousWorld.y * 2.0 - 1.0 + motionBlurPrevView.y * sa) * motionBlurPrevView.z * ca / sa);
    historyUV = previousNdc * 0.5 + 0.5;
    if (motionBlurWrap)
      historyUV.x = fract(historyUV.x);
    historyValid = all(greaterThanEqual(historyUV, vec2(0.0))) && all(lessThanEqual(historyUV, vec2(1.0)));
  }

  // Only TAA needs a five-tap neighborhood to clamp its history.
  bool needsNeighborhood = temporalAAEnabled && temporalHistoryValid;
  vec3 neighborhoodMin = outputCol;
  vec3 neighborhoodMax = outputCol;
  if (needsNeighborhood) {
    vec3 left = mappedColor(texCoord - vec2(outputTexelSize.x, 0.0));
    vec3 right = mappedColor(texCoord + vec2(outputTexelSize.x, 0.0));
    vec3 down = mappedColor(texCoord - vec2(0.0, outputTexelSize.y));
    vec3 up = mappedColor(texCoord + vec2(0.0, outputTexelSize.y));
    neighborhoodMin = min(neighborhoodMin, left);
    neighborhoodMin = min(neighborhoodMin, right);
    neighborhoodMin = min(neighborhoodMin, down);
    neighborhoodMin = min(neighborhoodMin, up);
    neighborhoodMax = max(neighborhoodMax, left);
    neighborhoodMax = max(neighborhoodMax, right);
    neighborhoodMax = max(neighborhoodMax, down);
    neighborhoodMax = max(neighborhoodMax, up);
  }

  if (temporalAAEnabled && temporalHistoryValid && historyValid) {
    vec3 historyColor = clamp(texture(historyTex, historyUV).rgb, neighborhoodMin, neighborhoodMax);
    float historyDifference = max(max(abs(outputCol.r - historyColor.r), abs(outputCol.g - historyColor.g)),
                                  abs(outputCol.b - historyColor.b));
    float historyWeight = 0.12 * (1.0 - smoothstep(0.025, 0.12, historyDifference));
    outputCol = mix(outputCol, historyColor, historyWeight);
  }

  if (fxaaEnabled) {
    vec2 pixel = outputTexelSize;
    vec3 northWest = mappedColor(texCoord + vec2(-pixel.x, pixel.y));
    vec3 northEast = mappedColor(texCoord + vec2(pixel.x, pixel.y));
    vec3 southWest = mappedColor(texCoord + vec2(-pixel.x, -pixel.y));
    vec3 southEast = mappedColor(texCoord + vec2(pixel.x, -pixel.y));
    float centerLuma = luminance(outputCol);
    float minLuma = min(centerLuma, min(min(luminance(northWest), luminance(northEast)),
                                        min(luminance(southWest), luminance(southEast))));
    float maxLuma = max(centerLuma, max(max(luminance(northWest), luminance(northEast)),
                                        max(luminance(southWest), luminance(southEast))));
    float lumaRange = maxLuma - minLuma;
    if (lumaRange >= max(0.0312, maxLuma * 0.125)) {
      vec2 direction = vec2(-((luminance(northWest) + luminance(northEast)) -
                              (luminance(southWest) + luminance(southEast))),
                             (luminance(northWest) + luminance(southWest)) -
                             (luminance(northEast) + luminance(southEast)));
      float reduction = max((luminance(northWest) + luminance(northEast) +
                             luminance(southWest) + luminance(southEast)) * 0.03125, 0.0078125);
      float directionScale = 1.0 / (min(abs(direction.x), abs(direction.y)) + reduction);
      direction = clamp(direction * directionScale, vec2(-8.0), vec2(8.0)) * pixel;

      vec3 edgeA = 0.5 * (mappedColor(texCoord + direction * (1.0 / 3.0 - 0.5)) +
                          mappedColor(texCoord + direction * (2.0 / 3.0 - 0.5)));
      vec3 edgeB = edgeA * 0.5 + 0.25 * (mappedColor(texCoord + direction * -0.5) +
                                         mappedColor(texCoord + direction * 0.5));
      float edgeBLuma = luminance(edgeB);
      outputCol = edgeBLuma < minLuma || edgeBLuma > maxLuma ? edgeA : edgeB;
    }
  }

  if (motionBlurEnabled && motionBlurHistoryValid) {
    vec2 flow = (previousNdc - ndc) * 0.5;

    // A shutter gathers the current, unblurred frame along the measured motion
    // vector. Never feed last frame's already-blurred result back into the blur:
    // recursive history smears lightning and leaves trails after motion stops.
    vec2 flowPixels = flow / max(canvasTexelSize, vec2(1e-8));
    float flowLength = length(flowPixels);
    // The old percentage uniform was divided by 350. A 1× multiplier is the
    // old 100% setting, so divide by 3.5 instead; the upper bound is 12×.
    float strength = clamp(motionBlurStrength / 3.5, 0.0, 12.0 / 3.5);
    if (strength > 0.0 && flowLength > 0.1 && flowLength < 384.0) {
      // Preserve the selected multiplier while giving the default a visibly
      // longer exposure. The 96-pixel cap still bounds teleports and fast pans.
      float shutter = 7.0 * strength;
      vec2 trailPixels = flowPixels * shutter;
      float trailLength = length(trailPixels);
      // Bound the cost and footprint on teleports and very fast pans.
      trailPixels *= min(1.0, 96.0 / max(trailLength, 1e-6));
      vec2 trail = trailPixels * canvasTexelSize;
      // Smoothly fade the effect below one display pixel of motion, and ease
      // out at the discontinuity cutoff instead of making a hard visibility
      // jump when a camera teleports past it.
      float blend = smoothstep(0.1, 1.0, length(trailPixels));
      blend *= 1.0 - smoothstep(288.0, 384.0, flowLength);
      if (blend > 0.0) {
        if (trailLength < 2.0) {
          // A subpixel shutter is visually indistinguishable from one midpoint
          // sample. Avoid the full tap loop for this common case; longer trails
          // retain the smoother triangular kernel below.
          vec2 sampleUV = texCoord - trail * 0.5;
          if (all(greaterThanEqual(sampleUV, vec2(0.0))) && all(lessThanEqual(sampleUV, vec2(1.0)))) {
            vec3 blurred = mappedColor(sampleUV);
            outputCol = mix(outputCol, blurred, blend);
          }
        } else {
          // Eight triangular taps make the longer exposure smooth rather than
          // a hard streak. There is deliberately no previous-frame exposure:
          // that required an extra capture pass and could recursively smear
          // lightning after the camera stopped.
          const int TAPS = 8;
          vec3 acc = vec3(0.0);
          float coveredWeight = 0.0;
          for (int i = 0; i < TAPS; i++) {
            float t = (float(i) + 0.5) / float(TAPS);
            // A triangular shutter weights the center of the exposure most
            // heavily, avoiding the hard, equally-bright tail of a box filter.
            float tapWeight = 1.0 - abs(2.0 * t - 1.0);
            vec2 sampleUV = texCoord - trail * t;
            if (all(greaterThanEqual(sampleUV, vec2(0.0))) && all(lessThanEqual(sampleUV, vec2(1.0)))) {
              acc += mappedColor(sampleUV) * tapWeight;
              coveredWeight += tapWeight;
            }
          }
          if (coveredWeight > 0.0) {
            vec3 blurred = acc / coveredWeight;
            outputCol = mix(outputCol, blurred, blend);
          }
        }
      }
    }
  }

  /*
    { // Gamma correction test: left without, right with gamma correction
      float modTexCoordx = mod(texCoord.x, 0.5);
      // outputCol = vec3(pow(texCoord.y, 2.)); // light input

      outputCol = vec3(pow(0.9, (1. - texCoord.y) * 50.)); // simulate light coming down and being absorbed by clouds

      if (texCoord.x > 0.5)
        outputCol = pow(outputCol, GAMMA);              // gamma correction

      if (abs(outputCol.r - modTexCoordx * 2.) < 0.001) // plot brightness
        outputCol = vec3(1.0, 0., 0.);
    }
  */

  fragmentColor = vec4(outputCol, 1.0);
}

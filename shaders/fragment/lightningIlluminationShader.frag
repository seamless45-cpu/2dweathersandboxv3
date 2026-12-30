#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 texCoord;

uniform sampler2D lightningDataTex;
uniform sampler2D lightningRenderStateTex;
uniform sampler2D lightningActiveTex;
uniform vec2 resolution;
uniform vec2 aspectRatios;
uniform float cellHeight;

layout(location = 0) out vec4 illuminationOutput;

// common.glsl's helpers read these globals; nothing this pass calls uses them,
// but without declarations the whole shader fails to compile and the app
// silently drops to the full-resolution fallback.
vec2 texelSize;
float dryLapse;

#include "common.glsl"

float lightningHeightScale()
{
  return (cellHeight * float(resolution.y) * 0.001) / 12.0;
}

bool inLightningWorldTile()
{
  return texCoord.x >= 0.0 && texCoord.x < 1.0;
}

void main()
{
  vec3 illumination = vec3(0.0);
  vec2 gate = texelFetch(lightningActiveTex, ivec2(0, 0), 0).rg;
  if (gate.r > 0.5 && inLightningWorldTile()) {
    int slotLimit = int(round(gate.g * 255.0));
    float hScale = lightningHeightScale();
    const float lightningOnLightBrightness = 0.0008;

    for (int slot = 0; slot < LIGHTNING_SLOTS; slot++) {
      if (slot >= slotLimit) break;
      vec4 state = texelFetch(lightningRenderStateTex, ivec2(slot, 0), 0);
      if (state.w == 0.0) continue;
      vec4 data = texelFetch(lightningDataTex, ivec2(slot, 0), 0);
      vec4 meta = texelFetch(lightningDataTex, ivec2(slot, 1), 0);
      vec4 stateExtra = texelFetch(lightningRenderStateTex, ivec2(slot, 1), 0);
      // The state pass has already done the expensive Planck conversion for
      // this strike. Keep the old temperature path only for incomplete targets.
      vec4 colorState = texelFetch(lightningRenderStateTex, ivec2(slot, 5), 0);
      vec3 strikeTint;
      if (colorState.a > 0.0) {
        strikeTint = colorState.rgb;
      } else {
        vec4 temperatureState = texelFetch(lightningRenderStateTex, ivec2(slot, 3), 0);
        float strikeKelvin = temperatureState.w > 0.0
          ? temperatureState.w : lightningStrikeTemperature(data, meta);
        strikeTint = planckBlackbody(strikeKelvin);
      }

      vec2 strikePos = data.xy;
      float currentIntensity = state.y;
      float ccIntensityGain = stateExtra.x;
      float ccTailFade = stateExtra.y;
      float extCurve = stateExtra.z;
      float metaRawZ = artificialMetaRawZ(meta.z);
      bool isFlash = data[INTENSITY] <= LIGHTNING_IC_MAX_INTENSITY;
      bool isPositiveIC = isFlash && meta.y >= 3.5;
      bool isGeneratorStrike = abs(meta.y - 7.0) < 0.25;
      bool isExternalPositive = !isFlash && abs(meta.y - 1.0) < 0.25 && !isGeneratorStrike;
      bool isCloudToCloud = !isFlash && meta.y >= 1.5 && !isGeneratorStrike;
      bool isSuperbolt = isExternalPositive && meta.w >= 0.5;
      bool isHyperbolt = isExternalPositive && meta.w >= 1.5;
      float strokeBrightnessMult = isHyperbolt ? 30.0 : 12.0;

      float strikeLight;
      if (isFlash) {
        vec2 flashDist = vec2((strikePos.x - texCoord.x) * aspectRatios[0], texCoord.y - strikePos.y);
        strikeLight = lightningOnLightBrightness * 2.0 /
          ((dot(flashDist, flashDist) * 0.25) + 0.03 * hScale);
        if (isPositiveIC)
          strikeLight *= 1.5;
      } else if (isCloudToCloud || isGeneratorStrike) {
        vec2 targetDist = vec2((strikePos.x - texCoord.x) * aspectRatios[0], texCoord.y - metaRawZ);
        strikeLight = lightningOnLightBrightness * 0.55 /
          ((dot(targetDist, targetDist) * 0.25) + 0.03 * hScale) * ccIntensityGain * ccTailFade;
        float originDx = meta.x - texCoord.x;
        vec2 originDist = vec2(originDx * aspectRatios[0], texCoord.y - strikePos.y);
        float midDx = 0.5 * (strikePos.x + meta.x) - texCoord.x;
        vec2 midDist = vec2(midDx * aspectRatios[0], texCoord.y - 0.5 * (strikePos.y + metaRawZ));
        illumination += strikeTint * (lightningOnLightBrightness * 0.55 /
          ((dot(originDist, originDist) * 0.25) + 0.03 * hScale) *
          ccIntensityGain * ccTailFade * currentIntensity);
        illumination += strikeTint * (lightningOnLightBrightness * 0.45 /
          ((dot(midDist, midDist) * 0.3025) + 0.035 * hScale) *
          ccIntensityGain * ccTailFade * currentIntensity);
      } else {
        float cgDx = strikePos.x - texCoord.x;
        vec2 dist = vec2(cgDx, max((abs(strikePos.y / 2.0 - texCoord.y) - 0.1 * hScale), 0.0));
        dist.x *= aspectRatios[0];
        strikeLight = lightningOnLightBrightness / (dot(dist, dist) + 0.03 * hScale);
      }

      strikeLight *= isExternalPositive ? extCurve : currentIntensity;
      if (isSuperbolt)
        strikeLight *= strokeBrightnessMult;
      illumination += strikeTint * strikeLight;

      if (isExternalPositive) {
        // Preserve the original external-CG double shoulder contribution.
        illumination += strikeTint * strikeLight;
        float originDx = meta.x - texCoord.x;
        vec2 originDist = vec2(originDx * aspectRatios[0], texCoord.y - strikePos.y);
        illumination += strikeTint * (lightningOnLightBrightness * 2.0 /
          ((dot(originDist, originDist) * 0.49) + 0.03 * hScale) * extCurve *
          (isSuperbolt ? strokeBrightnessMult : 1.0));
      }
    }
  }
  illuminationOutput = vec4(illumination, 1.0);
}

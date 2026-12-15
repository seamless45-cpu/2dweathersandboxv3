#version 300 es
precision highp float;
uniform sampler2D lightningDataTex;
uniform float afterIteration;
uniform bool superboltOnly;
layout(location = 0) out vec4 ignoredColor;
// Slot start iterations persist until reused. A sample passes only for a new
// event; the CPU can poll the query without downloading the six slot records.
void main() {
  for (int slot = 0; slot < 6; ++slot) {
    float start = texelFetch(lightningDataTex, ivec2(slot, 0), 0).z;
    if (start > 0.0 && start > afterIteration) {
      if (superboltOnly && texelFetch(lightningDataTex, ivec2(slot, 1), 0).w < 0.5)
        continue;
      ignoredColor = vec4(0.0);
      return;
    }
  }
  discard;
}

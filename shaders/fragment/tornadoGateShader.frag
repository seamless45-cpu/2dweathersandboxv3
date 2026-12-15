#version 300 es
precision highp float;
uniform sampler2D waterTex;
uniform ivec2 simSize;
uniform int maxScanRow;
layout(location = 0) out vec4 ignoredColor;
// Pre-check whether any column reaches deep-convection cloud water (>= 0.48)
// before downloading the four full-grid fields for tornado genesis.
void main() {
  int x = clamp(int(gl_FragCoord.x), 0, simSize.x - 1);
  int limit = min(simSize.y, maxScanRow);
  for (int y = 0; y < limit; ++y) {
    if (texelFetch(waterTex, ivec2(x, y), 0).g >= 0.48) {
      ignoredColor = vec4(0.0);
      return;
    }
  }
  discard;
}

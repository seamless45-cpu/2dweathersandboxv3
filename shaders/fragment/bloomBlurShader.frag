#version 300 es
precision mediump float;
precision mediump sampler2D;

in highp vec2 texCoord;

out vec4 fragmentColor;

uniform sampler2D bloomTexture;
uniform vec2 texelSize;

// A NaN sample in the bloom pyramid smears across the whole frame as it
// iterates down the chain. Treat non-finite taps as black so a single bad
// texel can never spread — belt and braces next to softHdrClamp() on the
// scene side.
vec4 finiteTap(vec2 uv)
{
  vec4 s = texture(bloomTexture, uv);
  return any(isnan(s)) || any(isinf(s)) ? vec4(0.0) : s;
}

void main()
{
  // Derive neighbor UVs here instead of exporting four unused varyings from
  // the shared post vertex shader. The arithmetic is identical to the old
  // vertex-shader UVs, including the direction of Y.
  vec2 stepUv = texelSize;
  vec4 sum = vec4(0.0);
  sum += finiteTap(texCoord - vec2(stepUv.x, 0.0));
  sum += finiteTap(texCoord - vec2(0.0, stepUv.y));
  sum += finiteTap(texCoord + vec2(stepUv.x, 0.0));
  sum += finiteTap(texCoord + vec2(0.0, stepUv.y));
  fragmentColor = sum * 0.25;
}

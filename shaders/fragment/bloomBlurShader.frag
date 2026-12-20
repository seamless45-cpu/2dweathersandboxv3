#version 300 es
precision mediump float;
precision mediump sampler2D;

// in vec2 texCoord;     // this
in vec2 texCoordXmY0; // left
in vec2 texCoordX0Ym; // down
in vec2 texCoordXpY0; // right
in vec2 texCoordX0Yp; // up

out vec4 fragmentColor;

uniform sampler2D bloomTexture;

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
  vec4 sum = vec4(0.0);
  sum += finiteTap(texCoordXmY0);
  sum += finiteTap(texCoordX0Ym);
  sum += finiteTap(texCoordXpY0);
  sum += finiteTap(texCoordX0Yp);
  fragmentColor = sum * 0.25;
}

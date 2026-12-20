#version 300 es
precision mediump float;
precision mediump sampler2D;

in vec2 texCoord;     // this
in vec2 texCoordXmY0; // left
in vec2 texCoordX0Ym; // down
in vec2 texCoordXpY0; // right
in vec2 texCoordX0Yp; // up
in vec2 texCoordXmYp; // left up
in vec2 texCoordXpYm; // right down
in vec2 texCoordXpYp; // right up
in vec2 texCoordXmYm; // left down

out vec4 fragmentColor;

uniform sampler2D bloomTexture;

// 0: the four-tap cross this program has always used - the bloom downsample and
//    both ambient-light pyramids, whose output is therefore unchanged.
// 1: a 3x3 tent, for the bloom *upsample* only. That is the pass that magnifies a
//    coarse mip into the visible halo, and a four-tap cross has no diagonal
//    neighbours: its footprint is a plus sign, so a channel's glow came out with
//    axis-aligned shoulders - square white patches - instead of a round falloff.
//    Five more fetches on the upsample levels, none anywhere else.
uniform float tentWeight;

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
  vec4 quad = finiteTap(texCoordXmY0) + finiteTap(texCoordX0Ym) +
              finiteTap(texCoordXpY0) + finiteTap(texCoordX0Yp);
  if (tentWeight > 0.0) {
    // The corner taps are built in the vertex stage, next to the axis taps, so this
    // shader needs neither the texel size nor a second copy of the arithmetic.
    vec4 corners = finiteTap(texCoordXmYm) + finiteTap(texCoordXpYm) +
                   finiteTap(texCoordXmYp) + finiteTap(texCoordXpYp);
    // Centre 1/4, edges 1/8, corners 1/16: the weights sum to one, so a flat field
    // stays flat and only the shape of the falloff changes.
    fragmentColor = 0.25 * finiteTap(texCoord) + 0.125 * quad + 0.0625 * corners;
    return;
  }
  fragmentColor = quad * 0.25;
}

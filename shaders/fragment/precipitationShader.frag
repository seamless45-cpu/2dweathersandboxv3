#version 300 es
precision highp float;

in vec4 feedback;
in vec2 deposition;
in float isStrike;

layout(location = 0) out vec4 feedbackOut;
layout(location = 1) out vec4 depositionOut;
layout(location = 2) out vec4 rainDepositionAccumulationOut;

// true only on the RGBA8_UNORM last-resort tier. Signed channels are split
// into non-negative halves so ONE+ONE UNORM blending round-trips the signed
// sum exactly:
//   attachment 0: R heatPlus  G heatMinus  B vaporPlus  A vaporMinus
//   attachment 1: R rainDep   G snowDep    B 0          A mass
//   attachment 2: R rainAccum (persistent gauge, unchanged)
uniform bool precipUnormSigned;
uniform vec4 precipFixedChannelScales;  // x/y heat scale (R/G), z/w vapor scale (B/A) on the UNORM tier
uniform float precipUnormMassScale;     // scale for the mass channel in attachment 1 A
uniform float precipFixedDepositionScale; // unchanged on every fixed-point tier

void main() // simply pass through (UNORM tier: split the signed channels)
{
  if (precipUnormSigned) {
    if (isStrike > 0.5) {
      // corner mailbox, scale-only like every other tier:
      // plain channel-scale multiply decodes it there.
      feedbackOut = vec4(feedback.x / precipFixedChannelScales.x,
                         feedback.y / precipFixedChannelScales.y,
                         feedback.z / precipFixedChannelScales.z,
                         feedback.w / precipFixedChannelScales.w);
      depositionOut = vec4(deposition / precipFixedDepositionScale, 0.0, 0.0);
      rainDepositionAccumulationOut = vec4(0.0);
      return;
    }
    feedbackOut = vec4(max(feedback.y, 0.0) / precipFixedChannelScales.x, // heat+
                       max(-feedback.y, 0.0) / precipFixedChannelScales.y, // heat-
                       max(feedback.z, 0.0) / precipFixedChannelScales.z,  // vapor+
                       max(-feedback.z, 0.0) / precipFixedChannelScales.w); // vapor-
    depositionOut = vec4(deposition / precipFixedDepositionScale, 0.0,
                         max(feedback.x, 0.0) / precipUnormMassScale);    // mass
    rainDepositionAccumulationOut = vec4(deposition.x / precipFixedDepositionScale, 0.0, 0.0, 0.0);
    return;
  }
  feedbackOut = feedback;
  depositionOut = vec4(deposition, 0.0, 0.0);
  rainDepositionAccumulationOut = vec4(deposition.x, 0.0, 0.0, 0.0);
}

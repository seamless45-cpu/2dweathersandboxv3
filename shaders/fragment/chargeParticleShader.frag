#version 300 es
precision highp float;

// Pass-through for the charge-particle transform feedback: the discharge
// texel is whatever the vertex shader wrote into `feedback`.

in vec4 feedback;

layout(location = 0) out vec4 feedbackOut;

void main()
{
  feedbackOut = feedback;
}

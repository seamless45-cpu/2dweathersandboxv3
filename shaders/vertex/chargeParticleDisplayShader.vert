#version 300 es
precision highp float;

// Charge particles, drawn as tiny electrostatic glints over the cloud deck.
// Ice crystals shine cyan-white; graupel burns amber. The brighter the charge
// a carrier holds, the bigger and hotter its glint — so a storm that is about
// to flash sparkles first. Draw is gated by Settings > Performance >
// Render Charge Particles; physics continues while hidden.

layout(location = 0) in vec2 particlePosition; // clip space, -1..1
layout(location = 1) in float charge;
layout(location = 2) in float carrier;
layout(location = 3) in float age;
layout(location = 4) in float seed;

out vec2 vCarrierCharge; // x = carrier sign (0 inactive), y = |charge|

uniform vec2 texelSize;
uniform vec2 aspectRatios; // sim   canvas
uniform vec3 view;         // Xpos  Ypos    Zoom

void main()
{
  vec2 outpos = particlePosition;

  outpos.x += view.x;
  outpos.y += view.y * aspectRatios[0];

  outpos *= view[2]; // zoom

  outpos.y *= aspectRatios[1] / aspectRatios[0];

  gl_Position = vec4(outpos, 0.0, 1.0);

  float magnitude = clamp(abs(charge), 0.0, 2.0);
  float size = 1.5 + magnitude * 1.6; // 1.5 .. 4.7 artwork pixels, zoom-scaled below

  gl_PointSize = max(1.0, view[2] * size / aspectRatios[0]);

  vCarrierCharge = vec2(carrier, magnitude);
}

#version 300 es
precision highp float;

// Charge particles, drawn as charge signs over the cloud deck: "+" for ice
// crystals (lofted, positive), "-" for graupel (settling, negative), cyan-white
// and amber respectively. The brighter the charge a carrier holds, the bigger
// and hotter its sign — so a storm that is about to flash sparkles first. Size
// follows the carrier's rime: a fully grown
// graupel sign sits visibly larger than a fresh crystal, which is the same
// cross-section weighting the charging rate uses. Draw is gated by
// Physics > Render Charge Particles; physics continues while hidden.
//
// Each sign gets a deterministic phase off its seed, so the deck shimmers
// instead of strobing in sync; and a carrier near the breakdown floor lights
// up white-hot before it recombines.

layout(location = 0) in vec2 particlePosition; // clip space, -1..1
layout(location = 1) in float charge;
layout(location = 2) in float carrier;
layout(location = 3) in float age;
layout(location = 4) in float seed;
layout(location = 5) in float size; // 0 fresh .. 1 fully rimed

out vec2 vCarrierCharge; // x = carrier sign (0 inactive), y = |charge|
out float vPhase;        // per-particle shimmer phase
out float vExcited;      // 0..1 how close to the breakdown floor
out float vSize;         // carried through for the halo radius

uniform vec2 texelSize;
uniform vec2 aspectRatios; // sim canvas
uniform vec3 view;         // Xpos Ypos Zoom
uniform float uTime;       // wall-clock seconds (mod 3600)

void main()
{
  vec2 outpos = particlePosition;

  outpos.x += view.x;
  outpos.y += view.y * aspectRatios[0];

  outpos *= view[2]; // zoom

  outpos.y *= aspectRatios[1] / aspectRatios[0];

  gl_Position = vec4(outpos, 0.0, 1.0);

  float magnitude = clamp(abs(charge), 0.0, 2.0);
  // Ripeness: a rimed carrier sweeps more air, so it both charges faster and
  // draws a bigger sign. Sized so the stroke reads as a glyph once the camera
  // is a few cells out on the mixed-phase deck (a fresh carrier is a small
  // sign, a fully rimed carrier a large one).
  float glyphSize = (6.5 + magnitude * 3.0) * (0.8 + 0.5 * size);

  gl_PointSize = max(1.0, view[2] * glyphSize / aspectRatios[0]);

  vCarrierCharge = vec2(carrier, magnitude);
  vPhase = fract(seed * 7.13 + uTime * 0.23);  // ~4.3 s shimmer cycle per particle
  vExcited = smoothstep(0.72, 1.0, magnitude); // white-hot just before discharge
  vSize = size;
}

#version 300 es
precision highp float;

// The glint itself: a soft round emitter with a hot core, thin diffraction
// spikes, and a per-particle shimmer. Ice crystals read cyan-white; graupel
// burns amber; either goes white-hot in the instant before breakdown. Inactive
// pool particles are discarded. Additive-blended by the draw call.

in vec2 vCarrierCharge;
in float vPhase;
in float vExcited;
in float vSize;

out vec4 fragmentColor;

void main()
{
  float carrier = vCarrierCharge.x;
  if (abs(carrier) < 0.5)
    discard;
  float magnitude = vCarrierCharge.y;

  vec3 crystalCol = vec3(0.55, 0.85, 1.00);
  vec3 graupelCol = vec3(1.00, 0.72, 0.38);
  vec3 col = carrier > 0.0 ? crystalCol : graupelCol;

  vec2 d = gl_PointCoord - vec2(0.5);
  vec2 ad = abs(d);
  float distanceFromCenter = length(d);

  // hot round core + halo, smoother and tighter than a hard disc. The halo is
  // a little wider for a rimed carrier — more swept charge, more corona.
  float halo = smoothstep(0.5, 0.12, distanceFromCenter);
  float core = exp(-dot(d, d) * 42.0);
  float aura = exp(-distanceFromCenter * distanceFromCenter * 5.0) * (0.35 + 0.65 * vSize);

  // thin four-point diffraction spikes (horizontal & vertical)
  float streakH = exp(-pow(d.y * 26.0, 2.0)) * exp(-pow(ad.x * 2.6, 2.0));
  float streakV = exp(-pow(d.x * 26.0, 2.0)) * exp(-pow(ad.y * 2.6, 2.0));
  float spikes = (streakH + streakV) * 0.55;

  // charge-squared energy curve: a storm about to flash visibly dominates the
  // deck over the faint background of freshly nucleated carriers
  float magnitudeN = magnitude / 2.0;
  float energy = 0.22 + 0.78 * magnitudeN * magnitudeN;

  // shimmer: each glint breathes off its own phase, never in lockstep
  float shimmer = 0.68 + 0.32 * sin(vPhase * 6.2831853 * 2.0);

  // near breakdown: wash toward white and flare the spikes
  float flare = vExcited * vExcited;
  col = mix(col, vec3(1.0), flare * 0.85);

  vec3 rgb = col * (0.40 + 0.80 * energy) * shimmer +
             vec3(1.0) * core * (0.35 + 0.65 * energy) +
             col * aura * 0.30 * energy +
             col * spikes * (0.25 + 0.75 * flare);
  float alpha = clamp(halo * (0.28 + 0.58 * energy) + spikes * 0.35 * (0.4 + 0.6 * flare) + aura * 0.18 + core * 0.2, 0.0, 1.0);

  fragmentColor = vec4(rgb, alpha);
}

#version 300 es
precision highp float;

// Each carrier is drawn as the charge symbol it carries, not an anonymous
// glint: "+" for the ice crystals (lofted, positive), "-" for graupel
// (settling, negative). The sign of the charge IS the sprite — a storm's
// charge deck reads at a glance now. The upstream shimmer and charge-squared
// energy curve stay: a storm about to flash visibly dominates the deck, and
// near the breakdown floor the symbol burns toward white-hot. Inactive pool
// particles are discarded. Additive-blended by the draw call.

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

  vec3 crystalCol = vec3(0.55, 0.85, 1.00); // positive: ice crystals
  vec3 graupelCol = vec3(1.00, 0.72, 0.38); // negative: graupel
  vec3 col = carrier > 0.0 ? crystalCol : graupelCol;

  vec2 d = gl_PointCoord - vec2(0.5);

  // stroke geometry shared by both glyphs: one horizontal bar; the "+" adds a
  // vertical bar through the middle. Stroke arms span 60% of the sprite.
  const float bar = 0.105; // half stroke thickness
  const float arm = 0.30;  // half arm length
  float horizontal = max(abs(d.y) - bar, abs(d.x) - arm);
  float signDistance = horizontal;
  if (carrier > 0.0) {
    float vertical = max(abs(d.x) - bar, abs(d.y) - arm);
    signDistance = min(horizontal, vertical);
  }
  const float aa = 0.055; // thin anti-aliased edge
  float glyph = 1.0 - smoothstep(-aa, aa, signDistance);

  // faint halo behind the stroke so the symbol still reads against a bright
  // cloud top; the rimed carrier sweeps more charge, so its aura is wider
  float dCenter = length(d);
  float aura = exp(-dCenter * dCenter * 5.0) * (0.30 + 0.40 * vSize);

  // charge-squared energy curve: a storm about to flash visibly dominates the
  // deck over the faint background of freshly nucleated carriers
  float magnitudeN = magnitude / 2.0;
  float energy = 0.22 + 0.78 * magnitudeN * magnitudeN;

  // shimmer: each symbol breathes off its own phase, never in lockstep
  float shimmer = 0.72 + 0.28 * sin(vPhase * 6.2831853 * 2.0);

  // near breakdown: wash toward white and flare the stroke
  float flare = vExcited * vExcited;
  col = mix(col, vec3(1.0), flare * 0.85);

  vec3 rgb = col * (0.55 + 0.65 * energy) * shimmer * glyph +
             col * aura * 0.35 * energy +
             vec3(1.0) * glyph * flare * 0.6;
  float alpha = clamp(glyph * (0.72 + 0.28 * energy) + aura * 0.30 * energy, 0.0, 1.0);

  fragmentColor = vec4(rgb, alpha);
}

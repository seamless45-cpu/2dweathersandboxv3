#version 300 es
precision highp float;

// The glint itself: a soft round spark with a hot core. Ice crystals read
// cyan (lofted positive charge); graupel reads amber (settled negative
// charge). Inactive pool particles are discarded.

in vec2 vCarrierCharge;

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

  float distanceFromCenter = length(gl_PointCoord - vec2(0.5));
  float halo = smoothstep(0.5, 0.10, distanceFromCenter);
  float core = smoothstep(0.16, 0.03, distanceFromCenter);
  float energy = 0.35 + 0.65 * (magnitude / 2.0);

  vec3 rgb = col * (0.45 + 0.75 * energy) + vec3(1.0) * core * (0.35 + 0.65 * energy);
  float alpha = halo * (0.30 + 0.55 * energy);

  fragmentColor = vec4(rgb, alpha);
}

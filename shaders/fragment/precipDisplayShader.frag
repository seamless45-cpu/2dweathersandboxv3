#version 300 es
precision highp float;

in vec2 position_out;
in vec2 mass_out;
in float density_out;

out vec4 fragmentColor;

// Precipitation mass:
#define WATER 0
#define ICE 1

void main()
{

  if (mass_out[WATER] < 0.)
    discard;

  /* // dots:
  if(mass_out[1] > 0.){
      if(density_out < 1.0)
          fragmentColor = vec4(1.0, 1.0, 1.0, 1.0); // snow
      else
          fragmentColor = vec4(1.0, 1.0, 0.0, 1.0); // hail
  }else
  fragmentColor = vec4(0.0, 1.0, 1.0, 1.0); // rain
  */

  float opacity = (mass_out[WATER] + mass_out[ICE]) * 0.10;
  vec2 pt = gl_PointCoord - vec2(0.5);
  float dist = length(pt) * 2.0;
  float shapeMask = smoothstep(1.05, 0.30, dist);
  float spec = pow(max(1.0 - length(pt + vec2(0.16, 0.16)) * 2.2, 0.0), 2.5);

  if (mass_out[ICE] > 0.) { // has ice
    if (density_out >= 0.65) { // hail / dense graupel: translucent icy blue-white with specular core
      vec3 icyCol = mix(vec3(0.72, 0.89, 1.0), vec3(0.98, 1.0, 1.0), clamp(0.45 + spec * 0.65, 0.0, 1.0));
      float hailAlpha = clamp(opacity * 1.45, 0.22, 0.92) * shapeMask;
      fragmentColor = vec4(icyCol, hailAlpha);
    } else if (mass_out[WATER] == 0.) { // pure powdery snow
      fragmentColor = vec4(1.0, 1.0, 1.0, clamp(opacity, 0.0, 0.85) * shapeMask);
    } else { // melting sleet / wet mix
      fragmentColor = vec4(0.62, 0.88, 1.0, clamp(opacity, 0.0, 0.85) * shapeMask);
    }
  } else { // rain
    fragmentColor = vec4(0.12, 0.58, 1.0, clamp(opacity, 0.0, 0.85) * shapeMask);
  }
}
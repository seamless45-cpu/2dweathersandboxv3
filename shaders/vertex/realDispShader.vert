#version 300 es
precision highp float;

layout(location = 0) in vec2 vertPosition;
layout(location = 1) in vec2 vertTexCoord;

uniform vec2 texelSize;

uniform vec2 aspectRatios; // sim   canvas
uniform vec3 view;         // Xpos  Ypos    Zoom

out vec2 texCoord;         // normalized
out vec2 fragCoord;        // non normalized fragment coordinate

out vec2 texCoordXmY0;     // left
out vec2 texCoordXpY0;     // right
out vec2 texCoordX0Yp;     // up
out vec2 texCoordX0Ym;     // down

out vec2 onScreenUV;       // Normalized onscreen coordinates where canvas heigth = 1.0 and width is scaled acording to aspect ratio

uniform float Xmult;       // gl.uniform1f(gl.getUniformLocation(skyBackgroundDisplayProgram, 'Xmult'), horizontalDisplayMult);
uniform bool lightningDetailOnly;
uniform sampler2D lightningActiveTex;
uniform sampler2D lightningDetailBoundsTex;

const float Ymult = 45.;   // extends the display mesh beyond 100 km even at 5 km sim height

void main()
{
  if (lightningDetailOnly) {
    // Draw only the conservative active-channel rectangle. The fragment shader
    // still performs the exact channel test, but outside this rectangle there
    // are no detail-pass fragments to shade. Invalid state emits a clipped quad.
    vec4 activeState = texelFetch(lightningActiveTex, ivec2(0, 0), 0);
    vec4 bounds = texelFetch(lightningDetailBoundsTex, ivec2(0, 0), 0);
    bool valid = activeState.r > 0.5 && all(lessThan(abs(bounds), vec4(1e20))) &&
                 any(notEqual(bounds, vec4(0.0))) && bounds.x <= bounds.y && bounds.z <= bounds.w;
    // Lightning artwork owns the canonical horizontal tile. Do not replicate
    // the detail rectangle into neighboring wrapped display tiles.
    bounds.x = max(bounds.x, 0.0);
    bounds.y = min(bounds.y, 1.0);
    valid = valid && bounds.x <= bounds.y;
    if (!valid) {
      fragCoord = vec2(0.0);
      texCoord = vec2(0.0);
      texCoordXmY0 = vec2(0.0);
      texCoordXpY0 = vec2(0.0);
      texCoordX0Yp = vec2(0.0);
      texCoordX0Ym = vec2(0.0);
      onScreenUV = vec2(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec2 corner = step(vec2(0.0), vertPosition);
    vec2 world = mix(bounds.xz, bounds.yw, corner);
    vec2 adjustment = vec2((Xmult - 1.0) / (2.0 * texelSize.x),
                           (Ymult - 1.0) / (2.0 * texelSize.y));
    vec2 adjusted = world / texelSize;
    vec2 detailTexCoord = (adjusted + adjustment) / vec2(Xmult, Ymult);
    fragCoord = adjusted;
    texCoord = world;
    texCoordXmY0 = texCoord + vec2(-texelSize.x, 0.0);
    texCoordXpY0 = texCoord + vec2(texelSize.x, 0.0);
    texCoordX0Yp = texCoord + vec2(0.0, texelSize.y);
    texCoordX0Ym = texCoord + vec2(0.0, -texelSize.y);

    // Invert the original quad's texCoord/position relationship, then apply
    // exactly the same camera transform as the ordinary display mesh.
    vec2 outpos = detailTexCoord * texelSize * 2.0 - 1.0;
    outpos.x *= Xmult;
    outpos.y *= Ymult;
    outpos.x += view.x;
    outpos.y += view.y * aspectRatios[0];
    outpos *= view[2];
    outpos.y *= aspectRatios[1] / aspectRatios[0];
    onScreenUV = vec2(outpos.x * aspectRatios[1], outpos.y) * 0.5;
    gl_Position = vec4(outpos, 0.0, 1.0);
    return;
  }

  vec2 texCoordAdjusted = vertTexCoord;
  texCoordAdjusted.x *= Xmult;
  texCoordAdjusted.y *= Ymult;

  texCoordAdjusted.x -= (Xmult - 1.0) / (2. * texelSize.x); // make sure the position of texture coordinates stays constant on the screen
  texCoordAdjusted.y -= (Ymult - 1.0) / (2. * texelSize.y);

  // wrapped arround edge
  fragCoord = texCoordAdjusted;
  texCoord = texCoordAdjusted * texelSize; // normalize

  // single area, no wrapping
  // fragCoord = vertTexCoord;
  // texCoord = vertTexCoord * texelSize; // normalize

  texCoordXmY0 = texCoord + vec2(-texelSize.x, 0.0);
  texCoordXpY0 = texCoord + vec2(texelSize.x, 0.0);
  texCoordX0Yp = texCoord + vec2(0.0, texelSize.y);
  texCoordX0Ym = texCoord + vec2(0.0, -texelSize.y);

  vec2 outpos = vertPosition;

  outpos.x *= Xmult;
  outpos.y *= Ymult;

  outpos.x += view.x;
  outpos.y += view.y * aspectRatios[0];

  outpos *= view[2]; // zoom

  outpos.y *= aspectRatios[1] / aspectRatios[0];

  onScreenUV = vec2(outpos.x * aspectRatios[1], outpos.y) * 0.5;

  gl_Position = vec4(outpos, 0.0, 1.0);
}
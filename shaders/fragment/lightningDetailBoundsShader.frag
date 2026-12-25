#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D lightningRenderStateTex;

layout(location = 0) out vec4 detailBoundsOutput;

// Union of the active channels' conservative world-space AABBs. This is a
// separate one-pixel pass: the original active/event target stays RGBA8 and
// single-attachment, while the vertex stage can bound the optional detail draw
// without a CPU readback. All-zero means unavailable and disables the draw.
void main()
{
  vec4 unionBounds = vec4(1e20, -1e20, 1e20, -1e20);
  bool haveBounds = false;
  bool invalidBounds = false;
  float anyActive = 0.0;

  for (int slot = 0; slot < 6; slot++) {
    float slotActive = texelFetch(lightningRenderStateTex, ivec2(slot, 0), 0).w;
    anyActive = max(anyActive, slotActive);
    if (slotActive <= 0.5)
      continue;
    vec4 bounds = texelFetch(lightningRenderStateTex, ivec2(slot, 4), 0);
    bool valid = all(lessThan(abs(bounds), vec4(1e20))) &&
                 any(notEqual(bounds, vec4(0.0))) &&
                 bounds.x <= bounds.y && bounds.z <= bounds.w;
    if (!valid) {
      // An incomplete slot must not silently produce a clipped strike. Disable
      // the optional path; the ordinary scene renderer remains available.
      invalidBounds = true;
      continue;
    }
    unionBounds.x = min(unionBounds.x, bounds.x);
    unionBounds.y = max(unionBounds.y, bounds.y);
    unionBounds.z = min(unionBounds.z, bounds.z);
    unionBounds.w = max(unionBounds.w, bounds.w);
    haveBounds = true;
  }

  bool detailValid = anyActive > 0.5 && haveBounds && !invalidBounds;
  detailBoundsOutput = detailValid ? unionBounds : vec4(0.0);
}

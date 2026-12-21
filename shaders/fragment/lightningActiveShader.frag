#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D lightningRenderStateTex;

layout(location = 0) out vec4 activeOutput;

// One texel summary of the strike slot array. Row 0 of the render-state pass
// stores w = 1.0 for an animating strike and 0.0 otherwise (inactive slots
// early-return and leave the cleared zero behind). Fold the six w values into
// a single texel so the full-screen display pass can skip its per-pixel slot
// scan with one fetch instead of six when the sky is quiet.
// Keep the slot count in sync with LIGHTNING_SLOTS in common.glsl and
// numLightningSlots in app.js.
void main()
{
  float anyActive = 0.0;
  float activeSlotLimit = 0.0;
  for (int slot = 0; slot < 6; slot++) {
    float slotActive = texelFetch(lightningRenderStateTex, ivec2(slot, 0), 0).w;
    anyActive = max(anyActive, slotActive);
    if (slotActive > 0.5)
      activeSlotLimit = float(slot + 1);
  }
#ifdef DISCARD_QUIET
  if (anyActive < 0.5)
    discard;
#endif
  // RGBA8 stores the exclusive end of the highest live slot in the green byte.
  // The full-screen scene pass can then stop at that slot instead of fetching
  // all six state texels for every pixel when only the first slot is occupied.
  activeOutput = vec4(anyActive, activeSlotLimit / 255.0, 0.0, 1.0);
}

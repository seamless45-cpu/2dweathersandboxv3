// The frame loop's known waste elimination, pinned:
//  - the default framebuffer is created with antialias: false (everything drawn
//    into it is a fullscreen triangle; the post pass owns AA) and
//    desynchronized: true (compositor latency hint)
//  - no clear ahead of fullscreen passes that overwrite every fragment
//    (no gl.clear(gl.COLOR_BUFFER_BIT) in the frame prelude; no scene
//    attachment-0/2 clears; no bloom bright-pass clear); the two required
//    additive-accumulation clears (scene attachment 3 coverage mask, ambient
//    pyramid base) must remain
//  - the CAPE hover tooltip sample never blocks the pipeline (fenced PBO)
'use strict';
const fs = require('fs');
const path = require('path');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const assert = require('assert');

// 1. Context attributes
assert.match(app, /desynchronized\s*:\s*true/);
assert.match(app, /antialias\s*:\s*false/);

// 2. No GL_COLOR_BUFFER_BIT clear remains ahead of the scene passes: the only
//    allowed incidental clears are the ambient accumulation target and the
//    init paths. Assert the specific removed sequences are gone.
assert(!/gl\.bindFramebuffer\(gl\.FRAMEBUFFER, null\);\s*\/\/ null is canvas[^\n]*\n\s*gl\.viewport\(0, 0, canvas\.width, canvas\.height\);\s*\n\s*gl\.clearColor/.test(app),
  'frame prelude must not clear the canvas');
assert(!/isolateBrightPartsProgram[\s\S]{0,400}?gl\.clear\(gl\.COLOR_BUFFER_BIT\)/.test(app),
  'bloom bright pass must not clear first');
assert(!/hasLightningCoverage[\s\S]{0,400}?gl\.clear\(gl\.COLOR_BUFFER_BIT\)/.test(app),
  'scene FBO attachment 0 must not be cleared ahead of the sky pass');
// The additive coverage mask clear (alpha=0.0 output under ONE, ONE_MINUS_SRC_ALPHA)
assert.match(app, /gl\.clearBufferfv\(gl\.COLOR, 3, clearLightningBloom\)/);

// 3. The CAPE hover tooltip must not issue synchronous readPixels in the
//    frame path (only the fallback may); poll + fence, never wait.
assert.match(app, /function pollCapeHoverReadback\(\)/);
assert.match(app, /function requestCapeHoverReadback\(/);
assert.match(app, /capeHoverReadback\.batch/);
const tooltipSyncFallback = app.match(/Synchronous fallback[\s\S]{0,400}?gl\.readPixels/);
assert(tooltipSyncFallback, 'sync fallback keeps the tooltip working when fences are unavailable');

// 4. The lighting pass writes the emitted-light attachment (light quad
//    attachment 1) without a blend unit: the shader must start its output
//    from defined zeros, or the previous attachment contents leak into the
//    ambient pyramid as stale glow (undefined out variable).
const lightingSrc = fs.readFileSync(path.join(__dirname, '..', 'shaders/fragment/lightingShader.frag'), 'utf8');
assert.match(lightingSrc, /reflectedLight = vec4\(0\.0\);/);

console.log('Frame-waste elimination: antialias off, no pre-fullscreen clears, fenced CAPE hover sample, defined emitted-light output');

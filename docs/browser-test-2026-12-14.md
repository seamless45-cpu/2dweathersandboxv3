# Browser simulation test — 2026-12-14

Tested commit `25c377f4ca918339f6e8b1f2bdfdb60783e3a01d` in headless Chromium 158 with WebGL2 through ANGLE/SwiftShader, a software renderer. This is a functional smoke test, **not a hardware GPU benchmark or visual acceptance test**. The sandbox cannot reach the external sounding service.

## Interactive simulation

- A new 100 × 100 simulation reached the terrain setup screen, started, rendered the original-style clock and advanced its simulation iterations. In a run that waited until setup had finished, there were no uncaught JavaScript exceptions or WebGL errors and no lost context.
- Horizontal wrap, anisotropic filtering and smooth camera were off; HDR and bloom were 75% and 50% respectively.
- The artificial lightning tool accepted a click while paused: its status changed to `Queued: 1`. After resuming, the status returned to `Ready` within a 40-second observation. **This confirms queue acknowledgement, not that the channel was visually correct or that thunder played.** The previous five-second observation was too short to conclude the queue was stuck.
- Clicking near the ground with the Tornado tool created a funnel; the status displayed one tornado. The test did not validate its appearance or realistic motion.
- The software renderer reported approximately 2 FPS with one simulation iteration per frame at 480 × 300 display pixels. The browser emitted `ReadPixels` stall and fenced-buffer performance warnings. These results cannot quantify performance or lag on a hardware GPU.
- Fetches for the external sounding and preview failed because the test environment restricts outbound access. This does not establish a production sounding-service failure.
- One earlier run clicked as the application was still starting and observed `ReferenceError: Cannot access 'postProcessingProgram' before initialization`. A normal run that waited for setup completed without this exception; the early-click race should be reproduced in a dedicated test before assigning its cause.

## WebGL test suite findings

Ran all 30 `tests/gpu-*.js` scripts with the same software WebGL implementation: **20 passed and 10 failed**.

- `gpu-tornado.js` failed its monotonic flank-updraft assertion: axis +0.0102, core flank -0.0118, outer flank -0.0110. The shader also adds a signed, screen-plane swirl at the base, so this comparison includes both vertical lift and swirl. The test expectation and the resulting circulation both need review; this alone does not prove a regression in the bounded updraft.
- `gpu-vapor-generator.js` measured positive upward forcing of 0.00042, below its assertion threshold. Confirm whether the expected force remains appropriate for current physics and grid scaling.
- Three lightning render parity tests (`gpu-clear-air-lightning-parity.js`, `gpu-lightning-light-distance-parity.js`, and `gpu-lightning-state-parity.js`) failed against historical scene shaders. The mismatch occurs even at strike age -1, before a strike begins. Those fixtures also differ in cloud-lighting and other scene code, so they cannot by themselves establish a lightning regression. Isolate lightning from unrelated scene changes before drawing that conclusion.
- Three artwork tests (`gpu-adapted-upstream-artwork.js`, `gpu-lightning-culling-parity.js`, and `gpu-lightning-resolution.js`) fail to compile their **extracted test shaders** because `sampleArtworkCoverage` is omitted from the harness. This is a test-harness issue; it does not demonstrate that the application's complete shader fails to compile.
- `gpu-precipitation-fastpaths.js` fails linking an old vertex fixture with the current fragment shader because their varyings differ. `gpu-zoom-lightning-supersampling.js` fails to compile an extracted shader because `temporalAAEnabled` is missing from the harness. These need fixture/harness updates before their assertions can validate current behavior.
- Passing checks included rod capture, clear-smoke lighting parity, lightning timing fast paths, coverage, motion shutter, advection, wall ping-pong and upstream ground-lightning behavior.

The static startup smoke test also passed (28 checks). Hardware-accelerated browser testing, visual lightning and tornado verification, real-device frame-time measurements, and network-enabled sounding testing remain open.

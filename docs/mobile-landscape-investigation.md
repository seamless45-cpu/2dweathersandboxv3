# Landscape mobile performance investigation

User-reported results at 500 × 300 simulation resolution in landscape: Mali-G610 MC2 about 15–30 FPS, Adreno 610 about 4–12 FPS, and Mali-G57 MC2 about 10–20 FPS. In a separate lightning-strike test, the user reports **6–8 FPS on Adreno 610 during the strike**. The strike-test build, canvas dimensions, weather, iteration rate and quality settings were not supplied, and there is no paired before/after result. The user has also reported that lowering HDR resolution did not resolve the lag. Together, these reports confirm poor strike-time performance but do not identify whether scene rendering, simulation, bloom or driver stalls dominate. Simulation resolution is distinct from the landscape canvas dimensions used by the full-screen renderer.

The realistic shader no longer samples/interpolates the base (wind and temperature) texture in clear air where neither rainbows, tree wind lean nor velocity arrows need it. The wall-aware interpolation weights and all water samples remain unchanged. With the vector overlay disabled this can avoid four texture lookups per applicable scene pixel; actual savings depend on GPU compilation, weather and screen coverage. The scene still samples the base field where it is needed. No HDR quality, bloom quality or bloom mode setting, ambient-light cadence, precipitation update, or iteration scheduling was changed.

`tests/gpu-scene-fastpaths-parity.js` compares the historical and current scene on WebGL2 SwiftShader across dry/rainy air, smoke/fire, water/land, and wind vectors on/off with the lightning gate off; that quiet-scene comparison is exact. Active overlapping-strike cases are finite-output smoke checks, not historical visual parity, because the fixture predates intentional lightning colour/radiance changes. These are covered output cases, not real-device performance. Compare before/after profiles in the same saved scene, landscape orientation, viewport, zoom and simulation settings. Capture at least 30 seconds each with `?gpuProfile=scene` and `?gpuProfile=simulation`, using the Performance report button. Record canvas size, actual iterations per frame, frame intervals, scene GPU timings and lightning download timings where available. Use physical phone runs to determine whether this optimization helps and which remaining stage to address next.

## 2026-12-26 follow-up: polling candidate and orientation measurements

### What changed in the working candidate

The uncommitted candidate on this branch does **not** change simulation or rendering algorithms, HDR/bloom defaults, or the completed severe-weather baseline. It makes the GPU download decision shared by consumers in one animation-frame pass, gives a permanently busy queue one bounded retry followed by a fresh deferral window, and applies that decision to the direct tornado batch and generator-rod poll. The cap/fence-skipped readback batch no longer calls `pollTornadoGate()`: that function can harvest a result and submit another scan, while a skipped tick returns before its ordinary frame fence is added. The rendered-frame path still owns tornado-gate harvesting and dispatch.

The regression in `tests/check-tool-drag-and-strike-spikes.js` now specifies the bounded policy explicitly: four deferred gate calls, one shared retry, then a new window. It also covers retry state not leaking into the next frame and the skipped-tick tornado rule. The auto-iteration controller is unchanged; its existing throughput expectations pass.

### Controlled SwiftShader A/B (not phone evidence)

Both final runs used an 800 × 450 canvas, 500 × 300 simulation, one fixed iteration, precipitation and bloom enabled, a 2 second warmup and a 5 second measurement window. The application source was routed directly so the comparison used the same page and settings.

| Source | Rendered frames | Median frame interval | Mean frame interval |
|--------|-----------------:|-----------------------:|--------------------:|
| Saved baseline | 10 | 533.3 ms | 511.1 ms |
| Working candidate | 9 | 550.0 ms | 564.6 ms |

The candidate reduced instrumented query-status calls from **254 to 35**. The tornado-gate query accounted for **218 baseline calls versus 2 candidate calls**. Fence-wait calls decreased from 760 to 606, and each trace contained one instrumented buffer download. These are useful polling results, but the matched frame-time result is **no established FPS improvement**; the candidate is not being claimed as a completed lag fix. The traces were short and noisy, and SwiftShader is a software renderer.

A separate same-area orientation check used paused, precipitation/bloom-off scenes with identical canvas area and simulation settings. The scene-pass median was about **252 ms in landscape versus 66 ms in portrait** in the sampled profiles. Render-state capture showed landscape mapping the simulation through all 450 pixels (`simBottomPx=0`, `simTopPx=450`), while portrait used 272 pixels (`simTopPx=271`) and left the rest to the sky. This is consistent with orientation-dependent scene coverage, not evidence of an aspect-ratio sizing bug. Sparse GPU timer samples and software rendering make these numbers diagnostic only.

### Auto-iteration throughput

The existing controller adds `+1` when FPS is at or above the effective target. A VM probe at a steady 60 FPS with target/cap 60 moved from 10 to 50 steps over 40 calls. In the small browser configuration, fixed one iteration held about 60 FPS, fixed two about 31 FPS, and fixed ten about 12 FPS; the unmodified auto controller oscillated and averaged about 44 FPS. A temporary dead-band experiment held one iteration and improved that run to about 56 FPS, but it was reverted: under a 60 Hz frame cap it cannot probe upward from one iteration and could permanently reduce simulation throughput after an overload. FPS alone cannot distinguish a capped display with spare GPU capacity from an uncapped display at its target. A safe controller change needs an explicit bounded probe or another headroom measurement, not this dead band.

### Device limitations and next measurement

No physical phone or hardware-GPU run was available in this session. SwiftShader results cannot establish the reported Mali/Adreno FPS, strike-time behavior, or a real-device improvement. The user-reported strike test still lacks its canvas, weather, iteration and quality settings.

Before accepting any candidate, run paired physical-device profiles with the same saved scene, orientation, canvas size, zoom, simulation resolution, actual iterations and quality settings. Capture at least 30 seconds each with scene and simulation GPU profiling, and separately record strike-time frame intervals and readback timings. Keep factory quality defaults unchanged. The current candidate remains experimental until those paired device results and the visual/feature checks support it.

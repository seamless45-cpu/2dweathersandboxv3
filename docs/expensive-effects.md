# Expensive effects & heavy calculations — audit (2026-12-06; refreshed 2026-12-08)

> Historical audit: as of 2026-12-14 charge systems are removed, defaults are 75% HDR / 50% bloom, and lightning feedback is sampled every six frames. Earlier measurements and settings below describe the builds tested at the time.
>
> 2026-12-21 follow-up: the lightning-only detail target now follows the active HDR target (capped at canvas resolution), and motion blur uses four current-frame taps with no extra capture pass or previous-frame exposure.
>
> 2026-12-26 follow-up: the opt-in motion shutter now uses eight current-frame taps with a 96 px footprint cap and a 2× visual boost. It still has no extra capture pass or previous-frame color exposure. The older measurements below remain historical, not a claim about either follow-up's FPS on a particular device.

Inventory of every render pass and heavy calculation in 2D Weather Sandbox, what it
costs, when it runs, and which knob turns it down. Measured against a canvas of
~1280×800 at a default new-simulation grid of 2000×300 cells (600,000 droplets,
10,000 charge particles) on this branch's `DISP_REAL` path. Line numbers drift;
symbols are the anchor.

## How to measure on real hardware

Append `?gpuProfile=1` to the URL: EXT_disjoint_timer_query_webgl2 stage queries
are rotated across frames for `velocity / curl / vorticity / boundary / advection /
pressure / lighting / precipitation / charge separation / lightning slots /
lightning render state / ambient blur / sky / scene / bloom / post`
(`?gpuProfile=scene` or `?gpuProfile=simulation` focuses). Then run
`window.weatherPerformanceReport()` in the console. The Performance folder shows
FPS, frame time and the Current Performance score. CPU cost of the JS around the
draw calls is separately bounded (see "CPU-side" below).

## Frame order and cost drivers (DISP_REAL, every rendered frame)

| # | Pass (program) | Where | Rate | Cost driver |
|---|----------------|-------|------|-------------|
| 1 | Simulation batch ×`IterPerFrame` (default 10) | `velocity → curl → vorticity → boundary → advection → pressure → lighting → precipitation → charge particles → charge separation → lightning location` (`draw()`, `for (var i = 0; i < numIterations; i++)`) | per sim iteration | grid cells × iterations; see below |
| 2 | Lightning render state (`lightningRenderStateProgram`) | `lightningRenderStateFrameBuff`, viewport `numLightningSlots × 6` (timeline, shape, bounds and cached colour) | per frame (DISP_REAL) | 36 fragments — trivial |
| 3 | Lightning active flag (`lightningActiveProgram`) | 1×1 target | per frame (DISP_REAL) | 6 taps — trivial |
| 4 | Ambient light pyramid (`bloomBlurProgram` reused) | `ambientLightFBOs`, sim-res RGBA16F, 2×(9 down + 8 up) draws | every **second** frame (halved 2026-12-06); gated on `ambientLightDirty` (set every sim iteration) but only refreshed on even `frameNum`s | sim-res FP16; ~34 increasingly smaller draws |
| 5 | Sky background (`skyBackgroundDisplayProgram`) | scene HDR FBO | per frame (DISP_REAL) | screen pixels × a few taps |
| 6 | Realistic scene (`realisticDisplayProgram`) | scene HDR FBO, MRT (HDR + coverage) | per frame (DISP_REAL) | the most expensive per-pixel pass; see below |
| 7 | Lightning render-state 1×1 flag consumption | inside pass 6 | per frame | one texelFetch when quiet (slot scan skipped) |
| 8 | Bloom: bright pass + mip pyramid (`isolateBrightPartsProgram`, `bloomBlurProgram`) | `bloomFBOs`, `bloomRenderScale` (default 100% → ~10 levels, ~17 passes) | per frame when `bloomEnabled` (default on) | canvas pixels × pyramid depth × blend cost |
| 9 | Post-process (`postProcessingProgram`) | fullscreen to canvas | per frame | canvas pixels × tapped features (see below) |
| 10 | Precipitation particles (`precipDisplayProgram`), 600k `gl.POINTS` | over scene | per frame when `showDrops` (default **off**) | droplet count |
| 11 | Charge particles (`chargeParticleDisplayProgram`), 10k points | over scene | per frame when `showChargeParticles` (default **off**) | particle count |
| 12 | CAPE column (`capeColumnProgram`) | `capeColumnFBO` | every 30 frames when `DISP_CAPE` | sim grid column integration |
| 13 | Display-mode alternates (reflectivity / IR / universal / …) | canvas | only in their mode | cheaper than 6 in most cases |

Which side dominates is machine-dependent — grid size pushes the simulation, canvas area and HDR/bloom scale push display-side fill. This environment has no GPU, so the balance has not been measured here; `?gpuProfile=1` is the arbiter.

## The simulation core (per iteration, so ×10 by default)

| Pass | Reads | Writes | Notes |
|------|-------|--------|-------|
| velocity | base, wall | velocity FBO (RGBA32F cell state) | full grid |
| curl | base | curl FBO | full grid |
| vorticity | curl | vorticity force FBO | full grid |
| boundary | base, water, vortforce, wall, light, precip feedback+deposition | frameBuff_0 MRT ×3 | full grid; applies brush input, open boundaries |
| advection | base, water, wall (ping-pong from base_0 + unconditionally stable semi-Lagrangian advection) | frameBuff_1 MRT ×3 | full grid |
| pressure | base, wall | frameBuff_0 (one channel) | full grid |
| lighting | base, water, wall, (prev) light ×2 | light FBO MRT ×2 | full grid; the sun/light propagation step |
| precipitation | base, water, lightningData | transform feedback, NUM_DROPLETS points | 600,000 particles at 2000×300 (`NUM_DROPLETS = cells / 25`); **transform-feedback is the single heaviest per-iteration pass** — the code comment in `draw()` calls it out as such |
| charge particles | base, water | transform feedback, NUM_CHARGE_PARTICLES | `cells / 60` → 10,000; pool is **7 floats (28 B) per particle** since the riming rework; same single vertex pass — riming growth, Takahashi E(T) and Hallett–Mossop add only ALU per particle, no extra fetches or passes; a fully rimed graupel hails out early, which trims the live count in intense storms |
| charge separation | full grid | internal FBOs | skipped entirely unless the Physics toggle is on (default off) |
| lightning slots | tiny | `lightningDataFrameBuffs`, viewport `6 × 2` | trivial in itself |

**Multiplier:** `IterPerFrame` (default 10, range 1–50) with `auto_IterPerFrame = true`
steering it toward `autoFpsTarget` (default **60** FPS as of 2026-12-13; lower targets cut iterations).
Sim speed therefore trades directly against frame rate; the Performance Report shows
both. **Every** per-iteration cost above is multiplied by it. At the default 2000×300
grid each iteration is 600,000 cells × ~7 full-grid passes ≈ 4.2M cell-reads per pass
class — the GPU does this 10× per frame.

## Display-side heavyweights

### HDR scene pass — `realisticDisplayShader.frag` (1,668 lines)
Per scene-HDR pixel (canvas × `hdrRenderScale`): bilerp walls (4 taps), terrain
blend tree (grass/sand/rock/snow/ice/water + WDL vegetation masks), cloud shading
(density profile, optical depth, silver-lining, precipitation darkening), rainbow
(spectral zucconi integration), lightning artwork sampling (bounded, behind the
1×1 flag), A380 sprites, brush cursor. **This is the most expensive per-pixel
pass in the frame after the simulation core.** Its old 6-step ray-marched
"Volumetric Cloud Lighting" (6 `waterTex` taps + `exp()` + 4 neighbour taps +
rim light) was deleted in this branch; cloud shading now costs one `cloudwater`
read path only.

### Bloom — `isolateBrightPartsShader` + `bloomBlurShader`
`bloomRenderScale` = RENDER_QUALITY_SCALES[quality] (default **100%**). Mip chain
down-sampled by halving until <2 px (~10 levels on 1280×800), then up-sampled and
**additive-blended** back over the same pyramid — ~17 draws per frame plus the
bright-pass threshold. Cost is roughly 2× the bloom-resolution framebuffer pixels.
At 100% that is ≈ 1280×800 × 1.33 (down+up) ≈ 1.4 Mpixel-pairs of FP16 traffic;
at 25% it is ≈ 1/16th of that. Disabling bloom drops all of it.

### Post-processing — `postProcessingShader.frag` (canvas pixels)
One `mappedColor()` = 1 HDR sample (+1 bloom sample when bloom on) + gamma/ACES
polynomial. Extra features multiply that:
- **Zoom supersample** (opt-in): 4 `mappedColor()` calls per pixel.
- **Spatial Upscaling 67%** (opt-in): +4 `mappedColor()` calls (5 total).
- **TAA** (opt-in): +5 `mappedColor()` calls (neighborhood clamp) +history read/blend.
- **FXAA** (opt-in): edge detect (4 corner `mappedColor()` calls + more) — ≈ 6–10
  extra `mappedColor()` evaluations per pixel in the worst case; each is a full
  HDR+bloom+gamma evaluation, **not** a cheap tap. The most expensive anti-aliasing
  option this app ships.
- **Motion blur** (opt-in): eight current-frame `mappedColor()` taps along the
  shutter (bounded to 96 px), with triangular weights and no recursive history.
  It does **not** allocate an extra unblurred capture texture or draw an extra
  fullscreen capture pass; TAA alone owns the canvas history copy.
- **Zoom supersample HDR 2×**: renders scene at 4× pixels + 2× lightning coverage
  re-render — the zoomed-out lag fix shipped 2026-11; opt-in, off by default.
- **Super Sharp Detail** (opt-in): every display-side target (HDR, bloom, post)
  renders at 2× pixel ratio → **4× the pixels** through passes 5–9.
- **Filmic tone map** (opt-in): a rational polynomial per pixel — effectively free.

### Ambient light pyramid — `ambientLightFBOs` (sim-res RGBA16F)
Two full down/up rounds (`blurTimes < 2`, each 9-down + 8-up draws) of a sim-res
pyramid, run when `ambientLightDirty` — set by the lighting pass **every
iteration**, and refreshed **every second frame** (halved 2026-12-06); the
flag is cleared either way so cost never queues up. The pyramid is needed so
lightning/fire sky glow stays fresh; two rounds double the naive cost (~34
draws at halving resolutions; the small mips are cheap, the top one is sim-res).

### CAPE column — `capeColumnShader.frag`
Integrates a CAPE column per cell column of the grid; run as an FBO-wide pass at
most every 30 frames, only in `DISP_CAPE` display mode. Negligible in the default
Real view.

## CPU-side / JS heavy calculations

| Item | Where | Cadence | Cost |
|------|-------|---------|------|
| Lightning bolt artwork generation | `lightningGenerator.js` worker → `upstreamLightningGenerator.js`, OffscreenCanvas **2500×5000**, `getImageData`, branch walk | a new tile at most every ~400 sim iterations, off-thread | heavy but asynchronous; will not block frames, but does saturate one core while a tile is drawn |
| Lightning charge pattern artwork | same worker (`generateChargePattern`) | mirrors strikes | similar, off-thread |
| Precipitation count readback | `precipitationCountReadback`, fenced pack-buffer readback | every 600 iterations | tiny request; fenced, asynchronous |
| Tornado formation scan | `tornadoScanReadback` (4 PIXEL_PACK_BUFFERs — water, base, wall, curl — one `fenceSync`) | every `TORNADO_SCAN_INTERVAL = 360` iterations (~104 in-game seconds, 0.288 s/iteration); auto-genesis additionally rate-limited by `TORNADO_GENESIS_COOLDOWN = 900` iterations between funnels | ~4 grid-sized staged reads; fenced (`pollTornadoScan` polls the fence and never blocks); the CPU analysis is one column sweep; overlapping scan requests are refused while one is in flight; synchronous fallback exists but runs only when PBOs/fences are unavailable |
| Tornado steering wind + terrain re-root | `tornadoSteerReadback` (2 PIXEL_PACK_BUFFERs + fence) | every `TORNADO_WIND_INTERVAL = 12` iterations per funnel, max 4 funnels | one steering-level wind row plus the wall column under the axis; fenced (`pollTornadoSteering`) |
| Weather-station readbacks | `weatherStationReadback` (pack buffers + fence, sync fallback) | roughly once per simulated minute | batchd, fenced; the frame loop only polls fences |
| Ambient audio surface readback | fenced | ~1 Hz | small; fenced |
| Manual-strike acceptance readback | `createLightningReadback` | on manual strike | single 6×2 snapshot; fenced |
| Droplet follow / info canvas | `createDropletFollowReadback`, `dropletInfoCanvas` | 10 Hz requests while following | one 20-byte GPU copy plus a fenced staged download through the existing deferral/starvation policy; synchronous fallback when staging fails or is unavailable; the X-key selection scan is one-off |
| Sounding graph / CAPE panel | `graphCanvas` 2D canvas | user-triggered / throttled | full redraw; moderate |
| Weather-station cards | DOM + history canvases | 10 Hz | string/DOM writes, bounded; layout not per-frame |
| Clock / FPS text | cached text, writes only on change | 4 Hz-ish | negligible (was per-frame before 2026-11) |
| dat.gui change handlers | `guiControls` | user input | negligible |
| Animate loop itself | `requestAnimationFrame` | per frame | `draw()` JS overhead ~0.5 ms measured — GPU-bound app |

## Zoomed-in lag: where it actually comes from (2026-12-06)

There is **no zoom-specific code path** in the render loop. Camera zoom changes
only uniforms (`view`, shake offset) and cached-rect CPU math; every pass costs
the same per pixel at 1x and at 2x, HDR or not. Zoomed-in "lag" is the
always-on baseline (rows 1 and 5–9 above) exceeding what the GPU can hold —
the same frames are simply always rendered. Zoom interaction makes it obvious
because there is no resident headroom to absorb a dip; nothing caches. The
honest fixes are the baseline levers below (HDR Render Scale, Bloom Quality or
bloom off, Auto FPS Target 60); the half-rate ambient cadence (row 4) is one
free win. If zooming *specifically* drops frames on a fast GPU, capture
`?gpuProfile=1` stage timings at both zoom levels and compare `scene` — the
report includes `zoom: cam.curZoom`.

## What is *not* wasteful (left alone deliberately)

- `IterPerFrame` auto-adjustment toward the Auto FPS Target (the sim is the pacing lever).
- The ambient pyramid cadence: every second frame (halved 2026-12-06); the glow it feeds has hundreds-of-ms time constants, so this is invisible, but it was the honest place to cut in quiet weather.
- Bilinear wall sampling shared with the old `wallTex` tap (reused bilerp taps).
- The 1×1 lightning-active flag skipping per-pixel slot scans on clear sky.
- Fenced, batched readbacks (stations, precipitation count, manual strikes, tornado formation scan and steering wind).
- The out-of-the-box default is full quality: 100% HDR / 100% bloom, Bloom
  Effects on — restored 2026-12 by explicit user decision. Fresh installs do
  maximum display work, which is why the HDR Render Scale and Bloom Quality
  controls are one slider away for a weaker GPU, and saved settings are never
  overridden. There is no quality preset bundle (removed 2026-12-20 on request):
  nothing in the app rewrites those controls behind the user.
- Volumetric cloud lighting is **no longer present** (removed this branch); the
  default settings no longer carry it.

## Turning the cost down, in order of value

1. **HDR Render Scale 75%** (or 50%) together with **Bloom Quality 50%** (or Bloom Effects off).
2. **Lower Auto FPS Target** (e.g. 60) — cuts `IterPerFrame`, the dominant lever.
3. **Bloom Effects off** — removes the whole pyramid (~17 draws + bright pass).
4. **HDR Render Scale 50%** — display-side pixels quarter.
5. **Precipitation toggle off** — removes the 600k-point transform feedback per iteration.
6. **FXAA / TAA / Motion blur off** (default off) — they are the expensive AAs/blur.
7. **Super Sharp Detail off** (default off) — never combine with anything.
8. **Spatial Upscaling 67%** — cheap way to halve display-side pixels with mild softness.
9. **Zoomed-Out 2× HDR off** (default off) — only matters zoomed out with lightning.
10. **Iterations / Frame 1–5** manually, if you do not need sim speed.

## Recently removed as waste

- **Volumetric Cloud Lighting** (this branch): a 6-step ray-march per shaded cloud
  pixel (6 extra `waterTex` reads, `exp()`, 4 neighbour opacity taps, rim-light
  blend) plus an extra twilight atmosphere gradient in the sky pass — gone
  entirely from shader, uniform and settings paths.

## Update 2026-12-11 — frame-cost audit rounds (v2026-12-11.18/.19 territory)

- **Redundant full-screen clears eliminated (2026-12-11)**: three pre-draw
  clears were running ahead of fullscreen passes that overwrite every fragment
  anyway (no discards anywhere in these pipelines): the canvas-sized clear at
  the top of the frame (the post pass / diagnostic display programs write
  every pixel), the attachment-0 and attachment-2 clears of the scene HDR FBO
  (the sky pass is a fullscreen triangle with defined content — attachment 0
  opaque, attachment 2 the lightning background — and the realistic pass
  blends deterministically on top), and the bloom bright-pass base clear
  (`isolateBrightPartsShader` covers every pixel). All were pure FP16/RGB8 or
  canvas-sized wasted passes, ~4 full-screen passes per frame at default
  1080p-ish sizes. KEEP: attachment 3 of the scene FBO (coverage mask) is
  written only by the realistic pass with alpha exactly 0.0 under
  ONE, ONE_MINUS_SRC_ALPHA blending — an additive accumulation that requires
  a zeroed destination — and the ambient pyramid's base target (same
  additive-blend reason, needed since blur round 1 reads round 0's output).
- **Default framebuffer MSAA is gone**: `antialias: true` → `false`. Everything
  drawn into the canvas is a fullscreen triangle (post pass or diagnostic
  display programs) — there are no geometry edges for MSAA to smooth, and AA
  is done by the post pass (FXAA or optional supersampling) — so the default
  MSAA was pure fill cost plus a tile-based-GPU store/resolve for zero benefit.
  `desynchronized: true` lets the compositor sample the canvas without
  blocking on the vsync fence (Windows Chrome/Edge; other engines ignore it).
- **CAPE hover tooltip readback fenced (2026-12-11)**: the 150 ms tooltip
  refresh used to issue a synchronous `gl.readPixels` of one float4 on
  `capeColumnFBO` — a full pipeline drain every refresh while hovering a cape
  column, i.e. a recurring mid-frame stall on every device, flagships
  included. It now goes into one PIXEL_PACK_BUFFER behind a `fenceSync`;
  `pollCapeHoverReadback()` harvests it (never waits), the tooltip rebuilds
  from the previous column until the new one lands (indistinguishable at the
  CAPE drift timescale) and falls back to the old synchronous read only when
  pack buffers/fences cannot allocate.
- Unchanged on purpose: the tornado zero-funnel upload skip
  (v2026-12-11.18), the software-WebGL detection banner, the ambient-pyramid
  half-rate cadence, the panel stacking, all quality defaults (100% HDR,
  100% HDR / 100% bloom, Bloom Effects on, 2000×300 grid, Auto FPS 120; the FPS default moved to 60 on 2026-12-13).

## Update 2026-12-08 — what changed since the first audit pass

- **Fenced tornado formation scan + steering wind (2026-12-08)**: the genesis
  scan used to be a blocking full-grid `readPixels` every ~4 s of iterations —
  the frame stalled on it. It is now a 4-buffer `PIXEL_PACK_BUFFER` batch behind
  one `fenceSync`, harvested by `pollTornadoScan()` whenever the fence signals;
  the formation analysis runs on the CPU a frame or two later and may spawn at
  most one funnel per scan. The steering wind and terrain re-root
  (`pollTornadoSteering()`) are fenced the same way, at most every 12 iterations
  per funnel. The frame loop polls both; it never waits. A stale harvest after
  the Formation toggle is turned off is discarded (no genesis, no feed refresh).
  Formats above reflect the merged design.
- **Charge-particle riming rework (2026-12-08)**: graupel now carries a 0..1
  rime size in a 7th pool slot; collision power is weighted by swept
  cross-section (`areaFactor`), scaled by Takahashi's E(T) bell and boosted for
  Hallett–Mossop splintering. Same single transform-feedback pass; the pool
  grew from 24 B to 28 B per particle and the display glints gained a
  charge-squared energy curve and a size-scaled corona — no new passes.
- **CG channel meander artwork (2026-12-08)**: the artwork worker's trunk walk
  chases a sine spine instead of straight down. The walk is the same 2500×5000
  canvas, one tile at a time — off-thread, unchanged cost class.
- **Display-side changes**: nothing here moves the needle: the panel footer
  fix is DOM layout, and the glint aura adds one `exp()` per lit glint.
- Unverified on real hardware as of this writing — shaders are glslangValidator-clean
  and all checks are green, but no browser/GPU run has been done; the tornado
  scan and the charge-particle pool rework in particular deserve a `?gpuProfile=1`
  look before they are declared cheap.

## Audit notes for future changes

- Any new full-grid per-iteration pass multiplies by `IterPerFrame`; justify it there first.
- Any new fullscreen pass after pass 8 multiplies by canvas pixels × `hdrRenderScale`²
  when it reads HDR (mappedColor is not free).
- Any new AA/motion history texture must handle setup-mode camera changes
  (`temporalHistoryValid` / `motionBlurHistoryValid` guards) or it will smear.
- The charge-particle pool layout is 7 floats (28 B): keep it consistent across
  `initChargeParticles`, both ping-pong VAOs (attribute 5, stride 28 B),
  the transform-feedback varyings list (`..., 'seed_out', 'size_out'`) and the
  `layout(location = 5)` declarations in both charge-particle programs. An
  extra slot means touching all five or the display reads garbage.
- The charge-particle programs are created fail-soft (try/catch around the
  transform-feedback `createProgram`). A stale shader served next to a fresh
  `app.js` (the service worker's stale-while-revalidate window) can otherwise
  link an older vertex shader that lacks a requested varying and abort the
  whole boot. On failure `chargeParticleProgram` / `chargeParticleDisplayProgram`
  stay null, every use is skipped and the Physics toggles refuse to engage.
- Keep the query-stripped cache-key design of the service worker in mind: freshness
  comes from the `VERSION` lifecycle, never from the HTTP layer.

## Update 2026-12-12 — lag audit round (v2026-12-12.24): flat UI, vortex condensation, landscape notes

**Tornado vortex condensation no longer pumps the cloud full of its fuel.**
The boundary pass condensed local humidity into cloud at
`condenseRate = 0.030` per iteration (15× the background over-saturation path's
0.002) with `dryness = clamp(water[TOTAL] * 0.30, 0.0, 1.0)` — a curve that
saturates at 3.33 g/kg of total water, i.e. it pinned to **full strength in
almost every moist storm cell**. A fed supercell therefore converted its entire
uncondensed vapour inventory into visible cloud across the ~11-cell core in a
fraction of a second every frame, ballooning the wall cloud far past its fuel.
Now: `condenseRate = 0.010` (5× background) and
`dryness = clamp((water[TOTAL] - 0.30·satCapacity) / (0.70·satCapacity), 0, 1)`,
ramped against the local saturation capacity — dry cells condense nothing, a
saturated core condenses at half weight, only a supersaturated core at full
weight, and the existing `min(..., uncondensed)` cap still bounds the transfer
by the vapour actually present. The funnel stays visible exactly where it
belongs (at and above the saturation threshold); it can no longer manufacture
cloud from marginal air. tests/check-tornado.js re-pinned accordingly.

**The UI is flat and minimal; all UI motion is gone.** New `aero-ui.css`
(solid fills, hairline borders, one accent #1a6fb4, no gradients, no
backdrop-filter, no box-shadow/text-shadow/drop-shadow, a global
`animation: none !important; transition: none !important` backstop), flat
rewrite of the inline `<style>` block in index.html (7 transitions and a
station-marker text-shadow removed), and `aero-ui.js` no longer schedules any
Web Animations (menu entrance fades, staggered row reveals, hover/click
brightness pulses, deny glow — all deleted). Sounds, the folder accordion,
true hide/show of the panel and the H shortcut remain. tests/
check-aero-motion-shadows.js, check-aero-ui.js and check-aero-window.js
re-pinned to the flat contract. Note the thing this *removes*: pre-simulation
menu chrome used `backdrop-filter: blur(22px) saturate(1.45)` plus a 4 px
caption blur and multi-layer gradient frames — on every repaint of the menu
that re-blurs the live backdrop behind it, and hover/click animations on
controls forced style/paint work per interaction on devices that were already
fill-limited.

**Exhaustive lag-culprit inventory (as of this round).** Grouped by where the
cost lives; "canvas-pixel scaled" entries are the ones that grow with
landscape width/height on a phone. No GPU/browser exists in this environment —
none of this has been measured on a device; `?gpuProfile=1` +
`weatherPerformanceReport()` is the arbiter. Factory default is unchanged by
user decision (100% HDR / 100% bloom, Bloom Effects on).

*Display-side fill (canvas-pixel scaled):*
1. Realistic scene pass at the selected HDR scale (default 100%) —
   `realisticDisplayShader.frag`, bilerp walls + terrain blend + cloud
   shading + rainbow + cursor; the heaviest per-pixel pass after the sim core.
2. Bloom pyramid at the selected bloom scale (default 100%) — bright pass +
   ~10-level downsample + ~9 additive upsample draws at FP16, canvas-area
   scaled; ≈2× the bloom-resolution pixels of traffic per frame.
3. Post pass to canvas (1 mappedColor; FXAA opt-in ≈6–10 mappedColors; ACES
   off by default; motion blur opt-in adds eight current-frame shutter taps,
   without an extra capture pass).
4. Ambient-light pyramid — sim-res FP16, two down/up rounds (~34 draws),
   every second frame, on `ambientLightDirty`; already halved 2026-12-06.
5. Sky background pass per frame (cheap taps, full-screen).
6. Zoom supersample 2× HDR (opt-in, default off) and Super Sharp Detail 2×
   pixel ratio (opt-in, default off) — 4× the display-side pixels when on.
7. Precipitation/charge-particle display passes — off by default
   (`showDrops`, `showChargeParticles`).
8. MRT lightning coverage path — extra attachment traffic only while a strike
   is animating.

*Simulation core (grid × IterPerFrame; Auto FPS Target 60 steers it):*
9. velocity / curl / vorticity / boundary / advection / pressure / lighting
   passes (~7 full-grid passes × IterPerFrame; 600k cells at 2000×300).
10. Precipitation transform feedback — 600k particles processed **per
    iteration** regardless of `showDrops` (the display toggle only gates the
    point draw, not the physics step).
11. Charge-particle transform feedback — 10k particles per iteration.
12. Airplane smoke/logic, sounding forcing, global drying — skipped when
    inactive; not free otherwise.

*CPU / JS / DOM:*
13. Weather-station cards — marker style writes are cached; the ~12-fillText
    canvas repaint is throttled to 10 Hz per station; contrast sampling is
    fenced and async (1 Hz per station). Cost scales with visible stations.
14. Clock + FPS text — writes only on change (≈1 Hz); `updateClockDisplay()`
    itself runs per frame but early-returns on an unchanged key.
15. `updateDiagnosticOverlays()` — every frame: two `classList.toggle`s and a
    cached-rect check; the CAPE hover readback is PBO+fence (≤150 ms cadence).
16. dat.gui — DOM panel; `listen()` readouts update at 1 Hz; negligible.
17. `setBrushCursor` + camera shake — a few uniform writes per frame.
18. Lightning artwork worker — 2500×5000 canvas tiles, off-thread, at most one
    every ~400 iterations; saturates a core while a tile draws (can nudge
    frame pacing on weak CPUs, it is never on the render path).
19. Tornado genesis scan every 480 iterations + steering every 12 iterations —
    fenced PBO batches; the CPU analysis is a column sweep (never blocks).
20. `requestAnimationFrame` loop itself — ~0.5 ms JS per frame measured
    upstream; GPU-bound in practice.

*UI paint/compositing (before this round; all addressed by the flat redesign):*
21. `backdrop-filter: blur(22px) saturate(1.45)` on `.aero-window` + 4 px caption
    blur — every repaint re-blurs the backdrop.
22. Multi-layer gradient window frames, caption wells and folder titles
    (several hundred gradient layers), multi-layer `box-shadow`s, glowing
    text/glyph `text-shadow`s and `drop-shadow` filters.
23. Infinite `loading-bar-fill` sweep; entrance fades/staggers on every menu
    open; `brightness` pulses on every control hover/click; deny-glow on
    disabled buttons; 7 inline `transition` rules; `.weather-station-marker`
    `text-shadow`.
24. `.dg.ac` / clock / legend / nav `zoom: 0.88` — kept (user-requested sizes);
    triggers re-layout of those subtrees on change, which is ≤1 Hz.
25. Menu focus `outline` dotted glow — replaced by flat 2 px accent outline.

*Landscape on a phone — what the code does and does not say:*
26. There is **no orientation-dependent branch anywhere** in the app; canvas
    size is `100vw × 100vh × getRenderPixelRatio()` (1 unless Super Sharp
    Detail, then 2), and a landscape viewport carries only a few percent more
    or fewer pixels than portrait on the same device. The perceived
    "worse in landscape" is consistent with canvas-area fill-rate being the
    binding constraint on that phone plus the browser chrome collapse growing
    the viewport — and on rotation, `resizeSimulationCanvases()` re-creates the
    HDR target and the whole bloom pyramid every resize (a one-frame hitch per
    rotation, more if the rotation is scrubbed). Nothing in this repo can or
    should "detect landscape"; the levers are the same as any fill-bound
    device: HDR Render Scale, Bloom Quality, Bloom Effects off,
    Auto FPS Target 60. The software-renderer banner
    (SwiftShader/llvmpipe detection) remains the one cause that lags equally
    everywhere — check for it first.

**Housekeeping flag (no action without approval):** `2dweathersandboxv3.zip`
(~21 MB) is tracked in this repository. It bloats every fresh clone; untracking
it is a reasonable move but was not done without the owner's go-ahead.

The 2026-12-08 note below cites TORNADO_SCAN_INTERVAL = 360 and a 900-iteration
cooldown; both were widened 2026-12-11 (480 and 3000) — the values in the code
and `tests/check-tornado.js` are authoritative.

## Update 2026-12-12 (later round) — niels747 interface restored, vortex condensation cut harder, lightning direct-strike fires

**The interface is the niels747 upstream original again**, replacing both the
Windows-7/Aero layer and the December flat layer: a fixed translucent dark nav
(`rgba(0, 0, 0, 0.13)` + `backdrop-filter: blur(10px)` + `0 2px 10px` shadow,
always visible), one scrolling page (Arial; `rgba(255, 255, 255, 0.1)` panels,
12 px radii, `0 4px 6px` shadows, `fadeIn 1s`, 0.3 s transitions, `#007bff`
primary button), upstream's `Load Save File` row and the in-flow `#IntroScreen`.
The fork's extras are folded into the same visual family rather than dropped:
the performance-estimate panel, the Install App button (hidden until offered),
the extended tool notes, the legend scales (reflectivity/CAPE — functional data
graphics, kept), the weather-station overlays, and a dark translucent chip
family (`rgba(0, 0, 0, 0.45)` + blur) for in-sim text that must stay readable
against bright cloud tops. The control panel is **stock dat.gui** (no re-skin)
above every in-sim overlay (`.dg.ac { z-index: 10010 }` kept); H toggles it as
upstream ships it — the flat reopen chip, the folder accordion and the
hide/show interception are gone. **UI sounds are gone entirely**
(`resources/sounds/ui/*.wav` deleted, `tools/synthesize-ui-sounds.js` deleted,
precache entries removed, ATTRIBUTION trimmed) — matching upstream; engine,
ambience and thunder are untouched. The pre-simulation page therefore composites
more than the flat build did (backdrop blur over the fixed background, real
shadows, hover transforms). That is an intentional, user-briefed trade; no
frame-rate claim is made without a device run, and `?gpuProfile=1` remains the
arbiter. The in-sim hot paths the flat round flagged are unchanged (no
backdrop-filter added to any pass-driven layer beyond small chips).

**Tornado vortex condensation cut harder.** User-reported as still condensing
too much vapor after the 0.010 / 30%-capacity-ramp cut. Now
`condenseRate = 0.004` and `dryness = clamp((TOTAL − 0.90·satCapacity) /
(0.60·satCapacity), 0, 1)` — zero weight below 90% of local saturation capacity,
half at 120%, full only at 150%; at saturation (TOTAL = cap) the vortex
condenses at 1/6 of the full rate. tests/check-tornado.js re-pinned (rate pin +
new ramp pin; the old 0.010/0.30-0.70 pins are asserted gone).

**Lightning → trees: direct strike only, fire rare, bursts never ignite.**
The boundary-pass slot scan now also captures a stable per-strike hash
(`strikeFireHash = random2d(strike.xy * 3.317 + vec2(0.13, 0.71))`). A direct
ground-reaching strike in the tree's column **always consumes the crown**
(`VEGETATION = 0`); only draws under 0.1 (~1 in 10, non-burst, WALLTYPE_LAND
only) also set `WALLTYPE_FIRE`, and the fire lottery is a pure hash of the
strike — stable across frames, no flicker. An intense burst (superbolt/hyperbolt,
meta.w ≥ 0.5) **never** ignites: it blows the crown apart as before. The
same-cell column gate and the ground-reaching type test are unchanged (they
already are direct-strike semantics: the strike's landing column). Fires that
do start run the ordinary fire mechanics (adjacency/spread rules untouched —
not in scope, not changed). tests/check-trees.js re-pinned; the JS-side slot
manager/sound code is untouched (lightning timeline byte-identical).

**Housekeeping (approved and done):** `2dweathersandboxv3.zip` (~21 MB) is
untracked with `git rm --cached` (it remains on disk); `.gitignore` already
listed it, so clones no longer download it. The pre-existing doubled `</div>`
before the canvas area is gone with the markup rewrite (jsdom `jsdomError`
channel is clean in the new DOM test). jsdom-backed DOM checks run again
(`npm i --no-save jsdom`); the suite does not otherwise gain dependencies (no
package.json is added; `--no-save` keeps the tree clean).

Caveats, honestly: no GPU/browser exists in this environment — the flat→niels747
compositing delta, the taller-blur chips, and the stock dat.gui panel have not
executed on any device; the tornado/tree/fire changes are static review +
glslang validator + suite only. jsdom verifies markup/CSS/loading-screen
behavior, not paint. `?gpuProfile=1` and the user's device remain the arbiter;
factory Full Quality defaults are unchanged by explicit user decision.

## Update 2026-12-13 — measured profile: a phone in portrait (v2026-12-12.27)

First full on-device `?gpuProfile=1` report (user-submitted; real hardware, real
scene, ~30 s capture, 60 frame samples). Device class: **phone in portrait** —
canvas 360×769, zoomed 1.0001, 2000×300-class setups were already abandoned for
400×300, and `IterPerFrame` had auto-ratcheted to the floor (1). Settings in
effect: Full Quality defaults (HDR 100%, Bloom 100%, Bloom Effects on, "Custom"
no zoom supersample, no spatial upscaling, Super Sharp off, FXAA/TAA/motion
blur off, precipitation on, sound on, no stations, no rods, charge separation off
(`charge separation: null`).

| stage | median | notes |
|---|---|---|
| scene | **30.39 ms** (max 30.55) | ~74% of the display-side time; ~59% of the whole measured frame |
| post | 4.97 ms | the lean path (no FXAA/TAA/motion blur); HDR+bloom fetch + gamma |
| ambient blur | 2.78 ms | already every second frame |
| bloom | 1.90 ms | the pyramid at 100% |
| sky | 0.93 ms | |
| sim batch (400×300, ×1) | ≈ 10.3 ms | velocity .44 / curl .27 / vorticity .21 / boundary 3.62 / advection 4.01 / pressure .44 / lighting 1.05 / precipitation .25 |
| lightning slots / render state | ~0.006 ms each | the 1×1 quiet-sky flag is doing its job |
| lightning buffer download | median 4.4 ms, **max 74.2 ms** | fence is ALREADY_SIGNALED when it downloads; the spike lands inside the driver call itself |

Frame statistics: `frameInterval.medianMs` **18.0** (≈55 FPS), `maxMs` **256.2**;
`cpuFrame.medianMs` 3.3, `maxMs` 16.1; `gpuTimerSupported: true`,
`gpuDisjointSamples: 0`, `charge separation: null`. The CPU is not the bottleneck;
the display side is. Note the timer stages are sampled draws (one timer per
rotating slot per N frames) and on tile-based mobile GPUs a fenced readback can
force a tile flush, so the per-stage sum can exceed the wall-clock frame interval —
the **ratio** between stages is the actionable part, not the absolute sum.

**Diagnosis.** This frame is display-fill-bound on a weak/shared-memory phone GPU,
not simulation-bound. The simulation is already at its floor (1 iteration; lowering
grid resolution further would change almost nothing). The scene pass at 100% HDR on
276k pixels is ~30 ms of ALU/SFU work (per-pixel lightning/canopy/surface math),
so Full Quality here means ~30 ms of scene work every frame by design — hence the
"very laggy" report at what is otherwise a modest-resolution, tiny canvas.

**Honest caveats.** (1) No paint/frame-rate verification beyond the user's own
report; this environment still has no GPU/browser. (2) The 74 ms lightning-download
max is driver-level behaviour we cannot fix from JS — the poll never waits
(`clientWaitSync(..., 0, 0)`), the download path is fenced and tiny; the flush is
inside the driver. It coincides with the 256 ms frame spikes. Reducing the readback
request cadence would reduce the flush frequency but changes thunder/superbolt-shake
latency — offered to the user, not done without approval. (3) Timer-query support is
device-stated by the app itself (EXT_disjoint_timer_query_webgl2 present, zero
disjoint samples) so the stage medians are as trustworthy as that API gets.

**Levers, in order of value for this device (factory defaults unchanged per user
decision; saved settings always win over the sliders):**
1. **HDR Render Scale 100% → 75%** (scene pass pixels ×0.56; the HDR chain and
   bloom FBO sizing follow) or **→ 50%** (×0.25). This is the single biggest lever;
   the scene target scales with it.
2. **Bloom Quality 50%** — scales the pyramid with #1.
3. **Bloom Quality 100% → 50% / 25%**, or Bloom Effects off — removes the ~20-draw
   pyramid entirely (~1.9 ms → ~0.5 ms) and its FP16 traffic.
4. **Spatial Upscaling 67%** — source at 2/3 scale (scene pass ×0.44), but the post
   pass then evaluates `sourceMappedColor` 5× per pixel (center + 4 neighbours for
   the bounded reconstruction); on this phone that may eat much of the saving and
   must be judged by an on-device A/B, not assumed. Offered, not enabled.
5. **Auto FPS Target 60** instead of 120 — on faster moments the sim stops ramping
   iterations upward (this device is already pinned at 1).
6. Nothing else: `sim` at 1 iteration, sky 0.93 ms, ambient blur half-rate — leave.

The earlier "zoomed-out is the lag" finding stands: this capture is at zoom 1.0001
and still display-bound, so the diagnosis is not zoom-specific — Full Quality on a
phone portrait panel is simply beyond the fill rate, exactly what the HDR Render
Scale and Bloom Quality controls exist for. Factory Full Quality remains the
default by explicit user decision; these levers remain one slider away in the
Performance folder.

**2026-12-13 follow-up (this session): no shader or JS changes.** The scene pass
is intentionally dense (lightning bolt evaluation, canopy, surface shading) and
cannot be cut blind without paint verification; the lightning-readback flush is
driver-side; remaining cuts either change factory defaults (user decision) or
saved settings (not ours to flip). The only code change shipped this session is the
temporal-history ghost fix merged as PR #202 (v2026-12-12.27). This section records
the device evidence for the next round.

## Update 2026-12-20 — frame-loop CPU/DOM waste and the resize burst

The GPU side of this app is documented above and is where the milliseconds are on
a real device. This round went after the other half: work the frame loop did every
frame that only a *change* justifies, and one allocation storm on mobile.

| what | before | after |
|---|---|---|
| storm/tornado label DOM | up to 12 nodes × (display + class + 2 text + transform) per frame; hidden layer's `display` rewritten every frame | 0 writes on a steady frame, 1 (transform) when the camera moves, 0 while hidden |
| diagnostic legend | `hidden` + 2 `classList.toggle` per frame in every mode | written only when the display mode changes |
| CAPE tooltip | re-hidden every frame | written only when its state changes |
| camera shake | 4–7 `{x, y}` objects per frame | 0 (shared scratch objects) |
| temporal-view compare | 1 array + 1 closure per frame | 0 (field comparison, updated in place) |
| ambient sound sample | up to 400 `Vec2D` per 500 ms sample | 0 (plain number sums) |
| resize burst (URL bar, rotation) | full HDR + bloom + lightning-coverage reallocation **per event frame** | one reallocation, 120 ms after the size settles |

The resize one is the only true *spike* in the list: three listeners
(`window resize`, `visualViewport resize`, canvas `ResizeObserver`) plus the
fullscreen change each call `scheduleCanvasResize()`, and a phone toolbar
animation fires them on consecutive frames. `resizeSimulationCanvases()` allocates
a new RGBA16F HDR target, the full-res lightning coverage planes and a ~20-level
bloom pyramid, and runs a completeness check on each level — a few tens of
megabytes of texture creation per frame of the burst. Coalescing it to the end of
the burst turns that into one allocation. While it is pending, the canvas keeps
its previous backing size and the browser scales it into the new CSS box, which is
what every other canvas app does during a toolbar move.

Nothing in this round touches a shader, a render target format, the simulation
loop, any factory default or any saved setting, so no visual or GPU-time change is
claimed for it. `tests/check-frame-loop-waste.js` executes the label, legend,
shake and resize paths against counting fakes (8 checks) rather than grepping for
them. The device levers listed above (HDR render scale, bloom quality, bloom
quality, Auto FPS Target) remain the answer for a display-fill-bound phone, and a
real-GPU `?gpuProfile=1` report is still what an absolute frame-rate claim would
need.

### Update 2026-12-20 (round 2) — hover, variant pump, drop accounting

- `canvas.matches(':hover')` was evaluated inside the animation frame while the
  CAPE tooltip was up (style resolution, every frame, in the mode where the user
  is moving the pointer). Replaced with a `mouseenter`/`mouseleave` flag; the
  tooltip sees the same state and the frame loop sees a boolean.
- `pumpLazyFragmentVariants()` no longer builds a `[...values()]` snapshot per
  frame; Map iteration tolerates the deletions the pump itself performs, and the
  pump never inserts.
- The report gained `frameDrops` (`over2xMedian`, `over3xMedian`, `worstMs`,
  counted against the window's own median). This is the measurement gap that made
  earlier lag reports ambiguous: `frameInterval.maxMs` alone cannot distinguish a
  single hitch from a run of half-rate frames. If a future `?gpuProfile=1` report
  shows a high `over2xMedian`, the device is sustained-dropping (fill-bound —
  reach for HDR render scale / bloom quality); a high `worstMs` with a
  low `over2xMedian` is a one-off (first-frame compile, driver readback flush).

### Update 2026-12-20 (round 3) — the cap was quantising the frame rate, and the scene now fits itself to the device

Two findings, both about *rate* rather than about a single expensive effect.

**1. The render cap could not be hit on most displays.** `draw()`'s cap gate used to
re-anchor its deadline to the timestamp of the frame it had just rendered
(`nextRenderFrameAt = frameTimestamp + frameIntervalMs`). That discards the fractional
part of the interval the frame consumed, so the achieved rate is the cap only when the
panel refresh is an exact multiple of it. With the default 60 fps cap:

| display refresh | 60 | 75 | 90 | 100 | 120 | 144 | 165 | 240 |
|---|---|---|---|---|---|---|---|---|
| achieved (before) | 60 | 37.5 | 45 | 50 | 60 | 48 | 55 | 60 |
| achieved (now) | 60 | 60 | 60 | 60 | 60 | 60 | 60 | 60 |

Nothing in the shaders or the simulation was wrong on those machines — the loop was
simply rendering five of every six display frames and every other frame on a 90 Hz
panel. `scheduleCappedFrame()` now advances the deadline by whole intervals (average
rate = the cap) and restarts from *now* when it is more than an interval late, so a
hitch still cannot trigger a catch-up burst. `tests/check-frame-pacing.js` drives the
shipped function over synthetic rAF grids.

**2. Adaptive render scale — added, then removed on request.** This section used to
describe a guard that switched the scene to the 67% HDR target by itself when the
measured frame rate stayed under budget, and the Quality Preset dropdown it interacted
with. Both are **gone** (2026-12-20): the app no longer changes a rendering-quality
setting on its own, and there is no Quality Preset bundle to rewrite the HDR/bloom
controls. The display scale is only ever what the HDR Render Scale, Bloom Quality and
Spatial Upscaling controls say it is. The frame-cap pacing fix above is unaffected and
still shipped.

Note for future profiles: a high `over2xMedian` on a device that is already at HDR
Render Scale 75% or lower means the display side is still over budget — the remaining
levers are Bloom Quality/Bloom Effects, Spatial Upscaling 67%, then the simulation
settings (Iterations per Frame, Auto FPS Target).

### Update 2026-12-20 (round 5) — per-frame GPU round trips, and a spike readout that needs no flags

**The probe budget.** Chromium answers every WebGL query and fence status *synchronously*
through the GPU process. The frame loop used to ask for three or four of them every single
frame, whether or not it needed the answer that frame:

| ask | why it was per-frame | cost |
|---|---|---|
| `lightActQuery` availability | latches `lightningActiveDetected` | a round trip |
| `precipQuery` availability | latches `precipFeedbackActiveDetected` | a round trip |
| `bloomQuery` availability | latches `bloomDetectedBright` | a round trip |
| `lightningEventGate` query | decides whether a slot readback is worth requesting | a round trip |
| `gpuFrameFences` drain | GPU backpressure (kept — see below) | 1 round trip |

A round trip is cheap when the GPU process is idle and can stall for milliseconds when it
is not — which, in a storm, is precisely when this app asks. All four of the first group
latch their result and are consumed on a later frame anyway (one frame of extra latency on
a thunder rumble or a bloom gate is not observable), so they are now spread over a
four-frame cycle with `gpuProbeDue(slot)`: at most **one** of them per rendered frame
instead of four. The event gate takes a `probe` argument so the query status is only read
on its own slot; a latched `ready` stays latched, so nothing is dropped. The fence drain
stays per-frame on purpose: it is the backpressure that keeps a slow GPU from building a
multi-hundred-millisecond command queue, and it must know the answer to decide whether to
render at all. `tests/check-gpu-probe-budget.js` pins the cycle (one slot per frame, in
order) and that no query-status poll is left unguarded.

**Slow Frames in the Current Performance panel.** Every lag report so far has needed
`?gpuProfile=1` and a manual report to say *what kind* of lag it was. The panel now keeps a
60-frame ring of presented-frame intervals (recorded in `draw()` only for frames that
actually render, so cap and fence skips are excluded, and ignoring gaps over 2 s, which are
tab switches rather than spikes) and reports:

`Slow Frames (60):  n slow / x ms worst`

where *n* counts frames over **2×** the window's median and *x* is the worst interval in it.
The row is colour-coded: green for none, amber for any 2× frame, red once a frame exceeds
3×. Reading it:

- **n steady and small, x ≈ median** — the device is simply at its frame cost; lower HDR
  Render Scale / Bloom Quality or raise the cap.
- **n climbing and resetting, x >> median** — periodic work: the one-second timers, the
  lightning artwork worker, a readback landing, or the browser's own compositor.
- **n = 0 with one large x** — a single hitch (shader compile, driver call, tab focus).

This is measurement, not a fix: it is what makes the next report actionable, and it costs
one `performance.now()` subtraction and a 60-slot typed array per frame.

### Update 2026-12-20 (round 6): the frame gate was eating the frames

Round 5's hypothesis — that the four per-frame GPU status round trips were the hitch —
was refuted by the first profile taken after it shipped. That profile is worth recording
in full, because it moved the problem somewhere no earlier round had looked:

| reading | value |
| --- | --- |
| frame interval | **median 43.2 ms**, max 112.7 ms, 2 frames over 2× median, 0 over 3× |
| CPU per frame | median **1.7 ms**, max 7.7 ms |
| GPU per frame | boundary 4.29, scene 2.97, advection 2.77, lighting 1.90, velocity 0.72, sky 0.73, ambient blur 0.71, pressure 0.69, curl 0.44, post 0.43, vorticity 0.31, bloom 0.13 → **≈16 ms** |
| `gpuDisjointSamples` | 0 (no context loss, no timer resets) |
| canvas | 360×769, supersampling off; sim 400×300, 1 iteration per frame |

43.2 ms per rendered frame, 1.7 ms of CPU and 16 ms of GPU in it. So ~26 ms of every
frame was spent neither building the frame nor waiting inside a stage. The frame-interval
ring also showed the shape had changed: the median *was* the problem (a steady ~23 fps),
not a few spikes on top of a good median, and 43 ms is not a missed vsync (one dropped
60 Hz tick reads ~33 ms; two read ~50 ms).

The only code in the loop that declines a delivered animation-frame tick is the fence
gate. Frames pushed a `fenceSync` and the loop refused to draw whenever
`gpuFrameFences.length >= MAX_IN_FLIGHT_GPU_FRAMES` — a **fixed** limit of two. On a
desktop GPU that is invisible. On a phone, where the compositor shares the same GPU, a
frame's pipeline is routinely longer than two display intervals, so the gate fired most
frames and threw away ticks nobody had asked it to throw away. The `boundary` pass being
the largest *single* cost (4.29 ms at 400×300) was also a red herring: at 36 ns per cell
it is a normal fragment shader over 120k cells, and the 400×300 grid at one iteration per
frame is already the cheap end of the simulation.

**The limit is now a window.** `gpuFrameWindow` starts at 2, widens one step every time
the gate has to skip for want of a fence, and narrows one step after each full second in
which it did not have to skip, clamped to `MAX_IN_FLIGHT_GPU_FRAMES_CEILING = 4`:

```js
if (gpuFrameFences.length >= gpuFrameWindow) {
  widenGpuFrameWindow();     // a skipped tick is evidence the window is too tight
  pollPendingGpuReadbacks(); // never starve the async readbacks on a gated frame
  return;
}
```

Backlog stays bounded (four frames ≈ 67 ms at 60 Hz worst case) and the gate now only
fires when the GPU is genuinely behind, in which case widening is exactly right. Recovery
is deliberately slower than the response — one step per quiet second — so the window
settles instead of oscillating.

**Fence status on alternate ticks.** Each `clientWaitSync` is a synchronous round trip to
the GPU process, and most ticks are thrown away by the gate anyway. The sweep now runs
every other animation frame while the queue is inside its window, and on every tick once
it has reached the window (that answer is what the gate needs). A frame of extra latency
on a fence that has already signalled changes nothing.

**The report can now say where the frames went.** A frame interval alone cannot separate
"the display delivered 23 ticks" from "we drew 23 of 60 ticks", so `weatherPerformanceReport`
now carries the numbers that can:

```js
frameRateCap, animationFrameCeiling,
rafTicksPerSecond,            // ticks the browser actually delivered
renderedFramesPerSecond,      // frames the loop actually drew
gpuWindow: { limit, skipsPerSecond, skipsTotal, min, max }
```

Read together: `rafTicksPerSecond ≈ 60` with `renderedFramesPerSecond ≈ 23` and non-zero
`gpuWindow.skipsPerSecond` means this gate was the limiter (and the widening is the fix);
both rates low means the display or the compositor is the limit and there is nothing in
this loop to fix; skips at zero with low rendered FPS means the frame-rate cap did it, and
`frameRateCap` says so.

**Checks.** `tests/check-gpu-frame-window.js` (new, 12 checks) pins the floor/ceiling,
that a skip widens and counts, that widening stops at the ceiling, that narrowing is one
step per quiet second and never below the floor, that the gate compares against the window
and still polls readbacks, that the sweep keeps its alternate-tick guard and still handles
`WAIT_FAILED`, that narrowing only happens after a skip-free second, and that the report
carries all six new fields. `tests/check-lag-spike-fixes.js` was updated for the window and
now checks the gate's *shape* rather than the old constant.
`tests/check-render-resilience.js` had been silently selecting `'function draw()'`, which
matched nothing (the loop is `draw(frameTimestamp)`), so its "re-queue before any work"
check was comparing -1 with -1; it now selects the real loop and passes 11/11.

**Caveat.** No browser or GPU in this environment, so none of this is a measured FPS
claim: the frame interval, the skip counts and the widening are all now visible in the
report, which is the only way to confirm on the device that produced the table above.

### Update 2026-12-20 (round 7): the hitches that were never in the JavaScript

Every previous round optimised draw(). The `.47` report had already made that suspect:
43.2 ms frames around 1.7 ms of CPU and ~16 ms of GPU, with no disjoint samples and only
two frames over 2× the median. Round 6 closed the fence gate (the frames the app itself
was declining); round 7 went looking for the rest, and found three sources that a profile
of the frame's JavaScript cannot see at all, because none of them runs inside draw():

**(1) The browser was compositing the page over the canvas on every frame.** This is
invisible to every timer in the app and is the most expensive thing found in five rounds:

| CSS | what it costs per frame |
| --- | --- |
| `.main-nav { position: fixed; backdrop-filter: blur(10px) }` | a full-width fixed bar over the canvas: the canvas region behind it is re-sampled and re-blurred **every frame** |
| `.storm-cell-label { backdrop-filter: blur(4px) }` × up to 12 | same, under elements that are *moved* every frame by `renderStormLabels()` |
| `.cape-hover-tooltip`, `.performance-tooltip`, `.weather-station-menu-hint`, `.diagnostic-legend`, `.display-mode-toast` | same, whenever visible |
| *Historical, removed in the 2026-12-21 follow-up:* `.main-nav, .simulation-clock, .diagnostic-legend { animation: rainbowHudGlow 8s infinite }` and its `text-shadow` version on `.main-nav h1` | `box-shadow` and `text-shadow` are **paint** properties: animating them repaints those elements on every animation frame, forever |
| `body { animation: liveWeatherBackdrop 34s infinite }` animating `background-position` and `background-color`, with `background-attachment: fixed` | a full-viewport repaint on every frame, behind an opaque fixed canvas, i.e. entirely wasted |

Fixes: every `backdrop-filter` over the canvas is gone and the translucency is a darker
flat fill (`rgba(6,14,26,.62)` for the nav, `rgba(0,0,0,.75)` for tooltips, `rgba(10,18,30,.86)`
for storm labels) — the same reading, painted once. The 2026-12-21 follow-up also
removed the animated rainbow HUD and loading keyframes; the remaining HUD treatment is
static. Storm labels get `will-change: transform`.

**(2) dat.gui was writing the whole panel to the DOM every frame.** `listen()` puts a
controller in a list that dat.gui's own `requestAnimationFrame` loop walks once per frame,
calling `updateDisplay()` — which writes `input.value` unconditionally (and, for sliders,
the fill's style). This app listens to **37** controllers, almost all of them status
labels and settings that change a handful of times per session: 37-odd DOM writes plus the
style recalculation they cause, on every frame, from a task that is not draw(). Fixed by
patching `dat.GUI.prototype.listen` once (`installDatGuiListenMemo`) to wrap each listened
controller's `updateDisplay` in a value memo: dat.gui still asks every frame, the memo
answers "unchanged" and nothing touches the DOM. The DOM still updates on the frame the
value actually changes.

**(3) The bolt artwork upload was a 5-12.5 MB hitch between two frames.** A tile is
1600×3200 RG8 on a phone (5 MB) and 2500×5000 on a desktop (12.5 MB). The worker returns
it as its own task, so the old `generateLightningTexture` did the whole `texImage2D` of
that array plus a full `generateMipmap`, tens of milliseconds, *between* animation frames:
unattributable in the profiler, visible as a periodic hitch while the tiles arrive. Now
the level is allocated with `null` data and filled one band per rendered frame
(`LIGHTNING_UPLOAD_BAND_BYTES = 262144` per `texSubImage2D`, from views on the worker
buffer, no copies); the mip chain and `lightningTexturesReady` happen on the last band, so
a half-filled tile is never sampled. While nothing is ready at all the display binds a
1×1 placeholder texture instead of tile 0 — with a banded upload, tile 0 spends a few
frames as uninitialized texture memory, which is exactly what you do not want to sample.
A second tile is never started while one is banding, and context loss drops the upload.

**Checks.** `tests/check-frame-hitches.js` (new, 13 checks) is the contract for all three:
no `backdrop-filter` declaration anywhere in the stylesheet (comments stripped first), the
`simulation-started` gate that stops the body animation, no animation of any paint-only
property outside the loading screen, the canvas itself unfiltered/unfaded/unblended, the
static glow present, the dat.gui memo installed before the GUI is built and — executed
against a stand-in library — 60 idle frames writing the DOM once and a real change writing
once more, plus the whole banded-upload contract (allocation with `null`, per-band
`subarray`, ready only after the mips, pumped once per frame before the display binds the
tile, one upload in flight, context loss drops it). Three existing checks were updated
where the decision changed and the old pin was the thing being fixed:
`check-niels747-ui.js` (nav: flat fill + shadow, no live blur),
`check-lightning-bolt.js` (banded upload, placeholder binding) and
`check-gpu-portability.js` (tight-packing now straddles a `texSubImage2D` band).

**Caveats.** No browser or GPU here, so none of this is a measured FPS claim: the
compositor items are properties of the CSS (a blur or an animated shadow over a repainting
canvas cannot be free), the dat.gui item is a property of the library's loop (visible in
`libraries/dat.gui.min.js`), and the upload item is a property of the call sequence. What
the next report should show is the same GPU totals with the frame interval no longer
carrying tens of milliseconds that belong to neither the CPU nor a GPU stage.

**Not done, deliberately.** Weather-station markers are still positioned with `left`/`top`
(one layout per station per frame); switching them to `transform` would make them
composite-only, but it changes label anchoring and there were no stations in the profile
that prompted this round. The sounding graph and the balloon/station panels are already
change-gated and idle when closed.

## Round 8 — the two spikes that were not in the frame (build 2026-12-20.50)

Two reports: dragging any tool froze for about a second and recovered, and every lightning
strike produced a harsh sudden spike. The `.49` profile showed CPU max 7.7 ms with every
GPU stage timed, so neither could be simulation work — and the 2026-12-13 device table
further up this document already contains the strike.

**Downloads are flushes.** `lightning buffer download | median 4.4 ms, max 74.2 ms` with
the fence already `ALREADY_SIGNALED`, in the same profile whose frame max was 256 ms. That
number is not a copy: `getBufferSubData` on a staging buffer (and `readPixels` into client
memory) forces the driver to finish everything queued, then copy. A strike asks for exactly
one slot readback, so every strike could pay it, and the readbacks that poll on their own
cadence (station, balloon, ambient sound, sounding-graph column, aircraft telemetry,
tornado scans, storm labels, CAPE hover, generator rods, precipitation count) could pay it
on any frame.

`gpuDownloadsDeferred()` samples `gpuFrameFences.length` at the very top of `draw()`,
before the frame submits anything: an empty list means every earlier frame has completed
and there is nothing for the driver to flush. Every periodic poll consults it and, if the
queue is busy, leaves its fence in place and tries next frame. `GPU_DOWNLOAD_STARVE_FRAMES
= 4` bounds the wait: after four consecutive deferred frames one download is allowed
through anyway, because a device whose GPU is permanently one frame behind must not lose
thunder, camera shake, rod captures or label positions. The report exposes
`gpuDownloads { deferralsTotal, forcedTotal, starveFrames }`.

**A tool drag was a native drag.** `mouseDownEvent` carried
`// event.preventDefault(); // caused problems with dat.gui`. Correct for the panel, wrong
for the canvas: with the default unsuppressed, pressing and dragging on a canvas starts the
browser's own text selection (or an image/element drag), which is then composited over a
canvas that is still redrawing — a freeze that recovers by itself, in a frame budget that
contains none of it. The call is back, restricted to `canvas`/`graphCanvas` targets, with
`dragstart`/`selectstart` refused on the canvas and
`user-select: none; -webkit-user-drag: none` on `#mainCanvas` (`touch-action: none` was
already there).

**Pointer events outnumbered frames.** `mousemove` resolved the canvas rect per event and
pushed camera deltas while panning; a pen or a 240 Hz mouse does that 240 times a second for
a 60 Hz picture. The listener now only records the client position, and
`applyPendingPointerPosition()` applies it once at the top of the frame, before the brush
reads `mouseX`/`mouseY`. The lake/sea y-lock is preserved, including on the press itself
(`pendingPointerForcesY`), and panning is unchanged.

**A selected tool forced the full bloom pyramid.** `bloomForcedActive` listed bare
`cursorType !== 0`, on the theory that the brush outline can be bright; the effect was that
anyone with a tool selected paid the un-gated pyramid on every frame, forever. It is now
`brushApplyingNow = leftMousePressed && cursorType !== 0`. Lightning, fire, built walls and
the airplane still force it.

**Checks.** `tests/check-tool-drag-and-strike-spikes.js` (16 checks) runs the gate against a
stand-in queue (idle never defers, busy defers four frames and then forces, several sites in
one frame are one frame, a drained queue resets the streak), pins all download sites, the
canvas-only `preventDefault`, the CSS, the input coalescing, the bloom trigger, and that
strike detection is still the GPU-side event query. The 11 pre-existing failures on `main`
are unchanged, verified against a worktree at the base commit.

**Caveats.** No browser or GPU here: this is structure, not measured FPS. The expected
signature in the next report is `gpuDownloads.deferralsTotal` above zero with the lightning
slot download no longer spiking into the tens of milliseconds.

## Round 9 — the strike freeze was a shader compile between the passes (build 2026-12-20.51)

Round 8 removed the GPU→CPU downloads from busy frames. The strike still froze, which is
consistent with the `.49` profile: CPU 7.7 ms max, every GPU stage timed, and a 256 ms frame
that belonged to neither. That signature is work that happens *between* timed passes — a
compile, a link, an allocation, a driver pipeline change — and a strike was full of it.

**A post-processing program per set of flags, including flags that flip per strike.**
`selectPostProcessingProgram` keyed on seven booleans: coverage, spatial upscaling, zoom
supersample, FXAA, TAA, motion blur and bloom. Two of them change around every strike
(coverage appears for the flash, and bloom is forced on for it), and the zoom supersample is
deliberately held back during a flash, so for anyone with that opt-in toggle it changed too.
An unbuilt key was compiled **inside the frame**, synchronously: `gl.compileShader`,
`getShaderParameter(COMPILE_STATUS)` and `linkProgram` all block until the driver is done —
hundreds of milliseconds on a phone — and the frame then drew with a pipeline the driver had
just built for a different attachment configuration.

Every one of those seven paths was already a `uniform bool` branch in the shader
(`if (bloomEnabled)`, `if (lightningCoverageEnabled)`, `if (zoomSupersampleEnabled)`,
`if (!spatialUpscalingEnabled) return center;`, `if (fxaaEnabled)`,
`if (motionBlurEnabled && motionBlurHistoryValid)`), so the defines only removed coherent
branches — which cost essentially nothing. The post pass is now a single program for the
whole session, the variant family and all seven `DISABLE_*_POST` defines are gone, and no
frame can compile a post-processing shader at all. A graphics-setting change no longer
hitches either.

**The attachment set flapped.** The 1×1 `ANY_SAMPLES_PASSED` lightning probe is answered
once every four frames, and a flash's return strokes make it flicker, so the scene pass could
switch between one and four colour attachments several times inside a single strike. Each
switch is a draw-buffer and pipeline-configuration change for the entire scene pass — the
expensive part of a strike that no per-pass GPU timer can show. The state is now held for
`LIGHTNING_COVERAGE_HOLD_FRAMES = 8` frames past the last active answer: one transition in,
one out, per strike.

**The display precompiles did not cover a fresh scene.** The eight blocking load-time
layouts all assume rods and power lines are present. A new scene has neither, so the key a
strike requests is a different one — and on a driver without `KHR_parallel_shader_compile`
an unbuilt key is a synchronous compile on the frame that first needs it, which is the frame
the strike begins. Those keys are now queued on the lazy path and the loader drains
`realisticBuildQueue` and the lazy variants to empty (bounded at 4096 rounds) before play.

**The strike now has its own numbers.** `lightningStrikes { strikes, strikeFramesMeasured,
worstStrikeFrameMs, coverageTransitions, coverageAllocMs, coverageHoldFrames }` reports the
slowest presented frame within ten frames of a strike, which a session average cannot show.
Read it against `cpuFrame.maxMs` and the GPU stage maxima: slow frame with low CPU and low
GPU stages means the driver, and the remaining candidate is the 3-attachment coverage
configuration itself (the one strike cost this round did not remove).

**Checks.** `tests/check-lightning-strike-hitches.js` (13 checks) pins the single program, the
absence of `DISABLE_*_POST` defines and of conditional compilation in the shader, the runtime
guards, the hold window, the drained loader, the queued strike keys and the new report
fields, and re-asserts the round-8 contracts. `check-lightning-setup-performance.js` and
`check-render-fastpaths-and-variants.js` were updated where the decision changed. The 11
pre-existing failures on `main` are unchanged.

**Caveat.** No browser or GPU here: structure, not measured FPS. The expected signature in
the next report is `coverageTransitions` ≈ 2 per strike and `worstStrikeFrameMs` falling back
to the ordinary worst frame.

## Round 10 — dropped frames, and the channel that softened when you zoomed (build 2026-12-20.52)

**Dropped frames.** Three of them were the app's own doing, and none needed a profile to
find, only the code:

*The frame cap declined frames it could have drawn.* `scheduleCappedFrame()` chains a
deadline forward by the cap interval and renders a tick only when it arrives at or after
that deadline, minus a fixed **0.5 ms** allowance. Animation-frame timestamps do not arrive
on an exact 16.667 ms grid — browsers hand out values a millisecond or two either side — so
a tick the app could have rendered fell on the wrong side of the allowance and was
*skipped*. That is a dropped frame with nothing bought for it. The allowance is now a tenth
of the cap interval, clamped to 0.5–2 ms, still small enough that a cap genuinely below the
display rate holds its rate.

*The cap ran when it was not a cap.* A target of 60 on a 60 Hz panel is not a rate limit; it
is a second clock, and its only possible effect is to drop the ticks that disagree with it.
`draw()` now compares the target against `animationFrameCeiling` (measured once at startup,
`measureAnimationFrameCeiling()`) and bypasses pacing entirely when the target is at or
above 98 % of it. The deadline is cleared in that branch, so the first frame after the cap
is switched off cannot be skipped by a stale deadline. `frameCapGate { active,
skipsPerSecond, skipsTotal }` in the report now separates cap skips from
`gpuWindow.skipsPerSecond`, which the previous report conflated.

*The 1 Hz readout ran in a frame's budget.* Five dat.gui text writes, five
`dataset.level` flips and a median over sixty samples, all inside the timer task — which can
land between two frames and cost the one about to be presented. It is now
`schedulePerformanceReadoutUpdate()`: `requestIdleCallback` with a 500 ms timeout, one
pending update at a time, `setTimeout(0)` where idle callbacks do not exist.

**The channel changed shape when you zoomed in.** The bolt tile carries a thresholded
coverage mask roughly nine texels across a channel, and it is the *same tile* at every zoom.
Minified, the mip chain averages that mask faithfully. Magnified, bilinear filtering
reconstructs the mask's hard edge as a ramp tens of pixels wide, so the channel read as a
soft ribbon that grew rather than a channel seen from close up — and the ribbon width
changed with every zoom step, which is the "changes shape" part.

`boltCloseUpCoverage()` in `realisticDisplayShader.frag` fixes this where it happens, and is
keyed to the *artwork's* magnification (`max(length(gradX * texSize), length(gradY *
texSize))`, texels per pixel) rather than to the camera zoom, so the silhouette is identical
at every zoom:

* the sampled coverage is sharpened back to the mask's own 0.5 threshold
  (`smoothstep(0.32, 0.68)`), blended in by `closeUp = 1 - smoothstep(0.35, 1.4,
  texelsPerPixel)`, so the boundary sits exactly where the artwork drew it;
* the interior gains along-channel filaments (`boltDetailNoise`, a sine-free value noise)
  whose cell is two screen pixels long and eight wide at *any* magnification — the cell is a
  power of two of texels, so it is fixed to the artwork within a zoom step (nothing crawls
  while the camera moves) and re-anchors only when the zoom crosses a step, like a mip
  level. The filaments are gated to the reconstructed interior, so they cannot move the edge
  they restored;
* above 1.4 texels per pixel — every bolt that is not being magnified — the function returns
  the sampled coverage unchanged, so minified and wide views are bit-identical to `.51`.

It is used by both the cloud-to-ground return stroke and the shared artwork sampler (the IC
and CC projections), and the hash is sine-free because a magnified channel can cover most of
the screen.

**Checks.** `tests/check-frame-drops-and-zoom-detail.js` (new, 12 checks) drives
`scheduleCappedFrame` for real (1 ms early renders, 6 ms early does not), pins the cap
bypass against the measured ceiling, the cleared deadline, the skip counters and the
deferred readout, and pins the close-up path: the footprint keying, the exact-threshold
sharpening (mirrored in the test with the constants parsed out of the shader, so minified
input is identity and the 0.5 crossing does not move), the interior-gated filaments, the
sin-free hash and the cell choice at every zoom. Updated where the decision changed:
`check-frame-pacing.js` (`capIsBelowDisplay`), `check-auto-simulation-throughput.js` (the
allowance and the counted skip), and the three artwork-sampling pins in
`check-lightning-strikes.js`, `check-upstream-lightning-timing.js` and
`check-motion-reprojection-strokes.js`. The same 11 pre-existing failures on `main` remain.

**Caveat.** No browser or GPU here: structure, not measured FPS, and no screenshot of the
channel. What the next report should show: `frameCapGate.active` false at a target of 60 on
a 60 Hz panel, `frameCapSkipsPerSecond` near zero when it is false, and the `frameDrops`
counts below where `.51` sat at the same settings.

## Round 12 — the bloom gate could carry a frame (build 2026-12-20.55)

The report this round is about shape and timing, not cost: white squares that come and go so
fast they cannot be photographed, first around a strike, then "everywhere" while dragging a
flashlight back and forth. That timing is the diagnosis. A frame computed correctly on its
own cannot need *motion* to reveal an error, so something was surviving between frames inside
the one effect that keeps state.

The gated bright pass was written as an optimisation, in three parts:

* the bright-pass target was cleared only when a flag (`bloomBufferZeroed`) said it needed to
  be, not every frame;
* the shader it used is compiled with `BLOOM_DISCARD_DARK`, so every pixel below the
  brightness threshold *discards* instead of writing zero;
* and the draw was scissored to the simulation band on screen.

Discard plus a conditional clear means the target is the union of every bright thing drawn
since it was last cleared; a scissor means the target is zero outside the band, so the bloom
of anything near a band edge is sliced off along a straight line. Each of those is a
hard-edged white rectangle in a glow - and each appears and disappears with whatever is
moving through it, which is exactly the reported behaviour.

Both are gone. The gated path now clears its whole target on every frame it runs and draws
unscissored, so the bright pass always describes the current frame and nothing else; the
forced path already wrote every pixel and still pays for no clear. The pass also disables the
scissor test outright on entry rather than trusting the scene pass to have undone its own
band scissor - a leak there would have clipped bloom to the band silently, with no error and
nothing in any report. The occlusion query keeps
the discard variant - that is what makes `ANY_SAMPLES_PASSED` answer "something is *bright*"
rather than "something is on screen" - and the pyramid is still skipped when nothing is, so
the saving this optimisation was after (twenty draws) is untouched. What it cost instead is
a quarter-screen of half-resolution fill on gated frames, which the clear it replaces was
already paying for.

**Measured, in the model the check carries.** A bright source one row inside a band, put
through the same box-downsample / cross-upsample chain: the scissored pass produces a jump of
>2x the smooth gradient at the band edge, and the discontinuity lands on the boundary row;
the unscissored pass fades through it. `tests/check-bloom-frame-state.js` asserts both, plus
that nothing in the app still consults `bloomBufferZeroed`, that the bright pass contains no
scissor, that bloom is never composited from a base that was not blurred, and that the
occlusion query still wraps only the gated draw.

**`bloomGate` in the report.** `weatherPerformanceReport()` now carries
`bloomGate { forced, gated, skippedNoBloom, reusedPyramid }`: which bright-pass path each
frame took, how often the pyramid was skipped because nothing was bright, and how often a
lightning frame reused a complete pyramid instead of rebuilding it. The gate is the only piece
of bloom state that survives a frame, and until now no report could say what it did.

**Caveat.** This removes a *class* of brief, hard-edged bloom artifacts - both of the cuts
above are provable in the code and in the model - but it is not a screenshot of the reported
one, and if the squares survive this build they are not in the bright pass at all: the next
target would be the scene's multi-attachment resolve (`lightningCoverageTex` /
`lightningBackgroundTex`), which is the other place a single frame's content is assembled from
previous buffers. The way to catch it: cap the frame rate at 15 Hz (Performance → Max Frame
Rate) and drag the flashlight fast, which makes each frame last 66 ms and gives the artifact
long enough to be recorded with a screen recorder; a phone at 30-60 Hz cannot show it for long
enough to hit a screenshot.

## Round 13 — the glow started after the bolt did (build 2026-12-20.56)

The report was "lags in lightning", so this round started from the one thing about lightning
that is *supposed* to be instantaneous: the flash and its glow, on the same frame.

Two asynchronous predicates decide the expensive lightning work. Slot 1 of the probe rotation
says whether a strike is animating, which turns on the coverage attachments and forces the
bloom pyramid; slot 3 says whether anything in the frame is bright, which decides whether the
pyramid runs at all. Both are `ANY_SAMPLES_PASSED` queries, and each status read is a
synchronous round trip through the GPU process, so the app asks for one per frame on a
four-frame cycle. That is right for a latch that nothing reads immediately — and wrong for
these two, because a rotation slot can be three frames away. The bolt's own frame drew with
the previous answer: no glow, no coverage resolve, a saturated core tone-mapped straight to a
hard-clipped white shape. One to three frames later the answers arrived and the glow and the
resolve appeared. That is lightning appearing to lag behind itself, and the hard core in the
meantime is the shape the last two rounds kept chasing.

The budget stays one round trip per frame, but the *promptness* no longer has to: a frame whose
fence list is empty has no GPU work in flight, so every earlier frame has completed and a
pending query is ready by definition — collecting it waits for nothing. That is the same "the
queue has drained" reasoning that already gates every download (`gpuDownloadsDeferred`). So
those two answers are now collected on the very next frame whenever the queue has drained, and
on their normal rotation otherwise. A frame that is behind the GPU — every frame of a storm on
a slow device — is scheduled exactly as it was, so this adds no round trip to a frame that
would have to wait for it, and the other two probes (precipitation feedback, the lightning
event gate) keep their slots untouched.

**Measured, in the model the check carries.** Simulating the real schedule — one pending query,
issued on the frame it is asked, collected on its slot or on any drained frame — a fast GPU
that answers in one frame leaves the answer **3 frames stale** under the rotation and **0
frames stale** with the early collection (mean 1.5 → 0). A GPU that answers three frames late
never takes the early path, and its schedule is bit-identical (the test asserts the two
sequences are equal), which is the point: nothing got slower on the frames that matter.

**The other edge.** The same one-cycle-old answer also decided when to *stop*: the first frame
it said "nothing is bright", the pyramid was skipped and the composite dropped bloom while the
scene was still emitting light, so a still-bright core snapped back to a hard-clipped shape.
A finished pyramid is now reused for up to `BLOOM_PYRAMID_HOLD_FRAMES = 2` frames instead
(`bloomGate.heldPyramid` counts them), which is the same bounded reuse the lightning cache
already makes on alternate strike frames. Past the hold the gate skips exactly as before, so a
quiet sky is still cheap; the marker is advanced only by a pyramid that actually ran, and is
invalidated by `createBloomFBOs` and by both scenario resets, so a resized or restarted scene
cannot compose a pyramid from the previous one.

**Report.** `bloomGate` gains `heldPyramid` and `holdFrames`, and a new
`eventProbes { lightningActiveEarly, bloomBrightEarly, rotationFrames }` counts how often each
answer was collected early. A low early count is not a fault: it means the GPU queue was busy
on those frames, which is the state the rotation was designed for.

**What is left, and why it is not fixed here.** The bolt's *first* frame still has no glow:
"something is bright now" cannot be known before the frame that made it bright has been drawn,
and reading it back costs a round trip this app deliberately does not spend twice a frame.
One frame of that is now the floor instead of one to three. If a report still shows a hard core
that outlives a frame, the next instrument is `eventProbes.bloomBrightEarly` next to
`lightningStrikes.worstStrikeFrameMs`: a high early count with a late glow puts the problem in
the pyramid, a low one puts it in the queue.

**Checks.** `tests/check-lightning-glow-latency.js` (new, 9 checks) pins both halves: the early
collection exists only behind `!gpuQueueBusy`, both answers take it, the rotation still governs
busy frames, no poll escapes the slot-or-drained guard, the collection happens before the frame
reads either answer, the hold is bounded and cannot be refreshed by the reuse path, the marker
is reset in all three places, and the report fields exist — plus the latency model above.
`tests/check-gpu-probe-budget.js` was updated where the decision changed (its three slot
assertions became "slot, or early on a drained queue"), and `tests/check-bloom-frame-state.js`
where the skip branch changed shape. The same 10 pre-existing failures on `main` remain; the 40
`tests/gpu-*` and `smoke-app-headless` need `playwright-core` and `@sparticuz/chromium`, which
this environment does not have.

## Round 14 — the two per-frame costs that ignored every quality setting (build 2026-12-20.57)

The report was one line, after the questions were answered: **laggy mostly from lightning, on a
phone, and turning the HDR render scale down did not help.** That last part is the useful one.
A quality setting that changes nothing is not a slow device - it is a cost that never read the
setting.

**Bloom was sized from the canvas, never from the render scale.** `createBloomFBOs()` built the
pyramid from `canvas.width * bloomRenderScale`, so `hdrQuality` - the setting the Performance
panel offers first, and the one every "make it faster" answer points at - had no effect on the
single biggest full-screen effect in the frame: about 2.7x its base resolution over twenty-two
draws at 16 bytes a pixel, and *forced* by lightning on every second frame of a flash. Dropping
HDR to 60 % shrank the scene pass and left bloom exactly as expensive as before, which is what
"lower resolution did not help" looks like from the inside. The pyramid now follows the smaller
of Bloom Quality and the HDR target **actually allocated** (so the ladder step-down for devices
that cannot render the requested scale counts too), clamped so a supersampled 150-200 % target
does not make the glow coarser. At HDR 60 % that is 36 % of the pyramid's pixels, and
`bloomScale { qualityScale, baseScale, tracksHdr }` in the report plus a `(base 60%)` note in the
quality readout says which scale is in force.

**A strike could start an mp3 decode.** Thunder preloads one file at a time from three seconds
after the load, but `soundThunder()` used to `loadSound()` the *randomly chosen variant* from
inside the strike, so any strike that landed before that variant had been preloaded started a
fetch + `decodeAudioData` on the frame the bolt was drawn. That is tens of milliseconds on a
main thread that is already busy, and Safari decodes audio on the main thread outright. It is
also invisible to every render-quality lever: it is a one-off per strike, on the strike. Strikes
now play only from a pool of already-decoded buffers, choosing any decoded variant of the right
family (cg for cloud-to-ground, cc for cloud-to-cloud) when their first choice is not ready, and
staying silent rather than starting work. The preloader remains the only loader; it was already
one file at a time.

**Where this leaves the profile.** The sandbox can now boot a real browser with WebGL2
(Chromium from `@sparticuz/chromium`, plus stub NSS libraries so it links; `EXT_disjoint_timer_query`
is absent, so GPU stage timings are not available). It cannot run this app's display chain:
ANGLE's translator refuses `realisticDisplayShader.frag` with *"Too many temporary registers
required to compile shader"*, so `mainScript()` aborts at the required program and there is still
no headless profile of the scene pass. What the harness did establish is that the app boots,
loads every shader, and fails only at that compile - worth recording so the next round does not
rebuild it from scratch.

**Checks.** `tests/check-bloom-follows-render-scale.js` (new, 6 checks) pins the ratio (from
`hdrFBO`, clamped to ≤ 1 and ≥ 0.25), the `min()` with Bloom Quality, the size that follows it, the
absence of the canvas-only form, the device step-down being what is followed, the quadratic
saving modelled on the real pyramid (36 % at 60 %), the rebuild order in `applyRenderQuality`, and
the report/readout fields. `tests/check-thunder-never-decodes-on-strike.js` (new, 4 checks) pins
that `soundThunder` contains no `loadSound`, `fetch` or `decodeAudioData`, that the pool is filled
by `loadSound`, that family selection is unchanged, and that the acoustic delay, sim-speed
correction and distance gain all survived. The same 10 pre-existing failures remain; the 40
`tests/gpu-*` and `smoke-app-headless` need `playwright-core` and `@sparticuz/chromium`, which are
installed here now but still cannot compile the display shader.

## Round 15 — what the first report with GPU timers could and could not see (build 2026-12-20.58)

Build `.57` came back from the phone as a real `weatherPerformanceReport()` capture: canvas
360 x 769 portrait, HDR at 100 %, `gpuTimerSupported: true`, so this is the first capture where the
GPU stages are **measured** rather than inferred. It says three things, and the third one is the
whole problem.

**Measured CPU timing:** `cpuFrame` median 1.6 ms (max 6). That is small beside the 67.2 ms
rendered-frame interval, but does not by itself prove where the remaining time went.

**Measured lightning timing:** `lightningStrikes.strikes` was 0 in the capture; the report's
worst measured strike frame was 44.5 ms, and the lightning-slots and render-state stages each had a
0.007 ms median. This particular sample does not support attributing its long frame intervals to
lightning. It does not overturn the user's earlier observation that lag is mostly from lightning
under other conditions; there were no strikes to profile in this window.

**Measured:** the `frameInterval` median is 67.2 ms and the profiled GPU stage medians sum to
about 25.1 ms. The individual medians are velocity 0.70, curl 0.41, vorticity 0.32, boundary 4.49,
advection 3.23, pressure 0.70, lighting 1.70, precipitation 0.21, lightning slots 0.007,
lightning render state 0.007, ambient blur 0.84, sky 0.72, scene 5.89 (max 50.34), bloom 0.36,
and post 5.49 ms. The measured rendered rate was 11.03 fps against 90.24 animation-frame ticks a
second; `frameCapGate` and `gpuWindow` reported 30 and 49 skips/s respectively. **That 42 ms
subtraction is not a measured GPU cost:** `frameInterval` is time between rendered frames, while
the stage values are asynchronous GPU timer results. The old report could not compare like with
like, so it could not tell whether an untimed pass or GPU driver work accounted for the apparent
gap, or whether the time was outside the GPU draw altogether.

**Code-derived candidates, not findings from this capture:** a full-screen pass outside the timers;
per-draw driver work and render-target transitions; or presentation/compositing outside the GL
command stream. The frame query and command counters added below measure different parts of this
question; they do not change rendering and need a fresh device report before any cost is attributed:

- **Code-derived: `gpu.frame`** - one `TIME_ELAPSED` query around the draw command stream, sampled
  on the frames the stage rotation does not use (`frame % 4 === 2`), and closed with
  `gpuProfiler.finish()`. It measures GPU elapsed time for the draw, not display presentation. The
  per-stage cadence is untouched.
- **`gpuBudget`** - the report does the arithmetic a reader should not have to: `gpuFrameMs`, the sum
  of the stage medians (`stageSumMs`, approximate because each median comes from a different frame),
  `stagesMeasured` and `unaccountedMs`. A large `unaccountedMs` is the signal that something other
  than the physics carries the frame.
- **Code-derived: `precipitation display`** - the droplet-point pass (`gl.POINTS`, `NUM_DROPLETS`)
  draws to the default framebuffer at canvas resolution and was outside every profiler scope.
- **Code-derived: `gpuMissed`** - a selected stage that never reaches `begin()` (for example, if its
  conditional pass is skipped) used to read as "no data", indistinguishable from "this pass is
  free". A new capture can count those selections. The `.57` report predates this field, so it does
  not tell us why `simulation batch` was null.
- **Code-derived: `gpuCommands`** - per-frame counts of draws, framebuffer binds, framebuffer
  *switches* (a bind of the object already bound is not a switch), program switches, texture binds,
  `readPixels` and `getBufferSubData`, behind seven fixed-arity wrappers installed only while GPU
  profiling is enabled. Counts are not timings; a future capture can show whether command volume
  tracks any change in `gpu.frame`, but cannot assign milliseconds to individual calls.

**Measured but unresolved:** the `.57` report has `gpuDownloads` `deferralsTotal: 24` and
`forcedTotal: 1302`. Those counters alone do not show why downloads were forced or whether they
caused frame delay; this build does not change the download policy. The next report should be read
alongside its frame-level GPU time and command counts before drawing a conclusion.

**Checks.** `tests/check-gpu-frame-budget.js` (new, 5 groups) drives the profiler the way `draw()`
does and pins the frame span, the reconciliation arithmetic, the miss accounting and the no-timer
case; `tests/check-gpu-command-counters.js` (new, 5 groups) pins argument and return-value
forwarding, switch-versus-bind, per-frame reset, a context missing a method, and the opt-in wiring.
The full current suite has the same 50 failing test files as the pre-change run; this includes the
known baseline failures and GPU/headless checks blocked by the SwiftShader display-shader limit.

## Round 16 — stop carrying strike coverage through seven quiet frames (build 2026-12-20.59)

This is a **code-derived** strike-tail cost reduction, not a claim that a device capture has proven
or fixed the peak strike hitch. The `.57` phone capture had no strikes, and there is no `.58` strike
capture in this task. The `.58` code kept lightning coverage enabled for seven quiet rendered frames after
the last active-lightning answer (the hold counter decremented before that frame's draw). That hold prevents the four-frame asynchronous probe from
flapping the scene's MRT attachment set, but beyond one full four-frame probe cycle it can only
keep the extra background and coverage render targets attached on quiet frames. At the phone's
previously **measured** 11 rendered fps, the three redundant frames can extend that extra work by
about 0.27 seconds after the last active answer.

The hold is now exactly `GPU_PROBE_SLOTS` (four rendered frames), rather than eight. Active strikes
still re-arm it; the same held-state scene path avoids attachment flapping; immediate bloom and the
existing alternate-frame lightning bloom reuse are unchanged. This narrows the expensive MRT tail
without changing bolt timing, intensity, coverage math, sound, shake, capture or damage. It does not
remove the peak scene-shader or bloom work while a strike is active, so a fresh `.59` report during
an actual strike is still needed to tell whether the peak has improved enough.

**Check.** `tests/check-lightning-strike-tail.js` pins the hold to one probe cycle, the active and
quiet countdown behavior, and the unchanged live-strike bloom path. `tests/check-lightning-strike-hitches.js`
continues to pass (13 checks).

## Round 17 — reveal finer bolt filaments at extreme close-up (build 2026-12-20.60)

The artwork-space close-up path already restored the bolt's edge and added interior filaments. At
extreme magnification its cell was still rounded to a roughly two-pixel period, so the core could
read as a smooth ribbon instead of showing finer structure. The cell now moves from its existing
scale to a finer power-of-two scale only as the artwork footprint drops below 0.08 texels per
screen pixel, reaching the finer scale below 0.04. The cell stays above one screen pixel; both the
texture silhouette and its half-coverage edge are untouched. The effect is anchored to artwork
texels, and it reuses the existing one value-noise evaluation, so this adds no extra shader texture
fetches or noise calls during a strike. Minified and ordinary views retain the previous detail
scale.

**Code-derived, not device-measured:** very close views should show denser interior filament
variation without thickening or moving the bolt. `tests/check-frame-drops-and-zoom-detail.js`
continues to pin the close-up edge, minified identity and channel energy; it now also verifies the
deep-zoom cell is finer, remains above a screen pixel, and does not add a second noise evaluation.

## Round 18 — bolder channels and a strike-only frame budget (build 2026-12-20.61)

The user's correction was that the new zoom detail was still too fine to read. **Code-derived change:**
the original artwork generator draws a 9 px leader at its base scale; its path and branch geometry
are independent of `channelWidthScale`. The worker now rasterizes the same seeded artwork at 1.25x
stroke width on mobile and desktop (about 25% more channel coverage in the deterministic generator
fixture). This widens existing branches with the trunk, rather than adding a blur, extra branches or
extra per-fragment work. Fine close-up filament detail remains in place. Device appearance is not
measured here, so the target is a bolder, more legible channel, not a claim about a particular
phone screenshot.

**Strike-drop hunt:** code inspection identifies the high-cost active path, but does not prove which
part causes the user's drops: the full-screen realistic-scene pass scans up to six active slots and
writes the lightning coverage/background MRT attachments, and lightning forces the full bloom
pyramid on alternating strike frames. Round 16 only shortened the quiet-frame MRT tail; it did not
reduce this peak work. The profiler now treats an active lightning frame differently: the one non-overlapping asynchronous
GPU query alternates whole-draw timing with targeted `scene` and `bloom` pass timings. It also tags
active-frame CPU time and presented intervals. The normal per-stage schedule is unchanged on quiet
frames; no query is synchronously waited on.

For a capture on `.61` with `?gpuProfile=1`, inspect `gpuStrike.frameInterval`, `gpuStrike.cpuFrame`,
`gpuStrike.gpu.frame` (median/max and sample count), and any non-null `gpuStrike.gpu.scene` / `bloom`
values. A high strike GPU frame points to GPU draw/driver work; low GPU time with a high CPU frame
points elsewhere on the main thread; a slow frame interval with both low suggests presentation,
queueing or time outside the draw. This is instrumentation, not measured attribution. The `.57`
phone capture had no active strikes, and no `.61` phone report was supplied in this round.

**Checks.** `tests/check-lightning-narrow-artwork.js` verifies 25% greater rasterized coverage with
the same seeded centerline, `tests/check-gpu-frame-budget.js` drives separate strike CPU/interval/GPU
samples and verifies active-frame query priority, and `tests/check-lightning-appearance-performance.js`
keeps the shader appearance invariants.

## Round 19 — restore the original bolt width and skip empty strike slots per pixel (build 2026-12-20.62)

The user asked for the channel width back at Niels747's original setting and said the strike lag was
still happening, without being able to capture a profiler report. The `.61` width override is
removed; the worker now uses the generator default `channelWidthScale = 1`, preserving the original
9 px leader and branch widths exactly.

**Code-derived strike optimization:** the scene shader previously visited all six strike slots for
every rendered scene pixel whenever any slot was active. The existing 1x1 active-gate pass already
scans the six slots once per frame; it now also writes the exclusive end of the highest active slot
into the green byte of its existing RGBA8 result. The two full-screen lightning loops (main channel
and rod strike glow) stop at that bound. With the common case of only slot 0 active, each loop drops
from six slot iterations to one per scene pixel; if slot 5 is live, the scan remains six. Holes are
safe because the bound is the highest live slot plus one. The actual strike data, order, lifetime,
appearance formulas, rod capture and output are unchanged; this avoids repeated reads of known-empty
slot state rather than skipping live strikes. No extra target, draw call, readback, or synchronous
work is added.

This directly removes avoidable work from the active strike scene path, but no paired device run
was available to quantify the resulting frame-time change. In a subsequent user-reported lightning-
strike test, an Adreno 610 ran at **6–8 FPS during the strike**. The build and test settings were not
specified, so this is evidence of continuing poor strike-time performance, not a before/after result
or a diagnosis of the remaining bottleneck. The `.61` strike-specific `gpuStrike` data remains
available if a future report is possible; it is not required for this optimization to operate.

**Checks.** `tests/check-lightning-active-slot-budget.js` checks the gate encoding, both loop bounds,
startup safety and hole/final-slot cases. `tests/check-lightning-world-boundary.js` now pins the
bounded display loop. `tests/check-lightning-narrow-artwork.js` pins the original width and seeded
geometry again. The full suite has the same 50 failing files as the clean `.61` baseline.


## Round 20 — remove brush-triggered bloom work and smooth save loading (build 2026-12-20.63)

The user reports that lightning lag remains even on PC, brush-input lag spikes still occur, and loading
the simulation is excessively slow. A separate user-reported strike test measured 6–8 FPS on an
Adreno 610; its build and settings were not supplied, so it is not a controlled before/after result.

**Brush input, code-derived:** the full bloom pyramid was explicitly forced whenever a brush was held,
even though cursor outline colors top out at linear intensity 1.0 and the bright-pass threshold is
1.05. That made ordinary painting pay the whole multi-draw bloom cost on every rendered frame. The
brush-only force is removed; true bright scene pixels still activate the existing bright-pass query,
and lightning, aircraft, fire and built walls retain their forced paths. This leaves simulation and
strike rendering unchanged. `tests/check-tool-drag-and-strike-spikes.js` and
`tests/check-lightning-bloom-gate.js` pin that contract. No real-device brush timing is available,
so the reduction is code-derived, not an FPS claim.

**Lightning shader, code-derived:** the scene shader still carried a per-fragment chromatic bloom
accumulator and radiance transform guarded by `lightningBloomEnabled`, even though the app always
calls `ensureLightningBloomTarget(false)` and uses the shared scene bright-pass instead. That dead
branch was removed from the strike loop; the unused MRT output remains explicitly zero. The shared
bloom source, bolt color, channel coverage and effects are unchanged. This is redundant arithmetic
removal, not a measured strike-FPS result.

**Save loading, code-derived:** save decompression now runs in a dedicated worker when workers are
available, with the existing main-thread inflater as a compatibility fallback. The compressed
payload transfer is copied (typically much smaller than the inflated save) so fallback remains
possible; the decompressed buffer and a small summary of built-wall flags are transferred back. Air,
water and terrain arrays are views into that shared buffer instead of each being copied with
`Uint8Array.slice()` before upload. Precipitation is intentionally copied once because the in-sim
reload shortcut retains its seed array; this prevents that small retained view from pinning the whole
inflated save buffer. The worker also moves the full wall scan off the UI thread. These changes reduce
main-thread decompression/scanning stalls and avoid several large duplicate allocations while
preserving the byte layout. New-simulation startup also no longer
waits to compile the entire 48-key realistic-display matrix for rod/power/cursor combinations that
may never be used. Fresh-scene idle and strike keys remain queued at load; other keys request a
layout-safe fallback and compile on demand. `tests/check-save-load-performance.js` checks worker/
offline wiring, buffer bounds and shared backing storage; `check-realistic-variant-keys.js` pins the
fallback and startup-key contract. These changes are code-derived and do not measure wall-clock load
time or peak memory on a device.

The Adreno 610 strike report also confirms that the `.62` highest-active-slot bound alone was not
sufficient to demonstrate a fix. This round does not alter lightning appearance or claim a strike FPS
improvement; the peak strike scene and bloom costs still need an on-device measurement to attribute.

## Round 21 — cache rod capture per strike instead of per scene pixel (build 2026-12-20.64)

After build `.63`, the user reports the lightning result is still unchanged: mobile **8–9 FPS** and
PC **13–15 FPS**. These are user-reported device results, not a controlled before/after benchmark.

**Code-derived optimization:** the full-screen scene shader resolved a captured rod tip by binary
searching the sorted rod texture separately for every pixel of an ordinary or external CG strike.
The existing six-slot/four-row lightning state pass already binds that same rod table and has an
unused float component in row 1. It now resolves the tip once per relevant strike and stores it in
that component; the scene shader reuses the cached value for the channel geometry. Non-CG slots store
`-1`, the same “no captured rod” sentinel as before. Rod snap position, channel geometry, coverage,
lighting, timing and other lightning effects are intended to remain unchanged; no live strike or
appearance is removed. This moves the binary search from the full-screen pixel loop into the tiny
per-slot state pass, but the amount of FPS improvement is not known.

**Checks:** `check-lightning-render-state.js`, `check-lightning-rods.js` (63 checks),
`check-external-cg.js` (18 checks), `check-artificial-super-rod.js`, `check-cloud-to-cloud.js`, and
`check-lightning-strikes.js` pass. Synthetic GPU parity scripts were updated for the cached input,
but could not run here because `playwright-core` is not installed; no GLSL validator or phone/PC
benchmark was available. The user still needs to confirm the build on phone and PC. No profiler data
is required to try it, and no FPS gain is claimed.

## Round 22 — half-resolution lightning illumination field (build 2026-12-20.65)

The user reports build `.64` still runs at mobile **8–9 FPS** and PC **13–15 FPS** during strikes. No GPU-profiler data is required for this attempt, and those reported values are not a controlled benchmark.

**Code-derived optimization, not a measured result:** the realistic scene shader previously evaluated each active strike's smooth cloud/ground-light distance lobes at every full-resolution HDR fragment. A new half-resolution `RGBA16F` pass evaluates those lobes into a screen-aligned field, then the scene samples the filtered result once per pixel. Bolt generation, strike state, full-resolution channel geometry, HDR coverage, bloom isolation and post-processing remain on their existing paths. If the optional target cannot be allocated, the original full-resolution calculation remains enabled. The pass is restricted to realistic display while a strike/coverage state is active. The intent is to preserve the smooth lighting appearance while reducing repeated per-pixel math; visual parity and performance are not established without browser/device testing.

**Checks:** `tests/check-lightning-illumination.js`, `node --check app.js`, `node --check sw.js`, `check-pwa.js` (153 passed), `check-lightning-rods.js` (63 passed) and `check-external-cg.js` (18 passed). The existing `check-superbolt-fullscreen-perf.js` still reports two unrelated stale source-pattern failures recorded in the investigation notes. No GLSL validator or browser GPU harness is available in this environment. This build must be tested on the public app with real strikes; do not infer an FPS gain from the source change.

## Round 23 — skip close-up bolt noise outside the restored silhouette (build 2026-12-20.66)

The user reports a clear zoom-dependent correlation: lightning is smooth at the farthest zoom-out, then lags again when zoomed in. That points toward work which grows with on-screen bolt area, rather than the fixed-size half-resolution illumination target. The close-up coverage helper is specifically enabled when the bolt artwork is magnified; its filtered mask can produce broad edge ramps, and it evaluated four-corner procedural noise even for pixels whose sharpened interior weight is exactly zero.

**Code-derived, exact-output fast path:** after the existing edge reconstruction, the helper now returns immediately when `closeUp * sharpened` is zero. At those pixels, the later filament mix is mathematically an identity (`mix(1.0, filament, 0.0)`), so this skips noise hashing without changing the resulting coverage or channel appearance. It does not remove the close-up detail where the filament actually contributes. This is a targeted reduction of zoom-dependent per-fragment work, not proof that this path is the sole cause or that FPS improves.

**Checks:** `check-frame-drops-and-zoom-detail.js` (12 passed) pins both the fast-path ordering and exact unchanged output for zero filament weight. `check-lightning-appearance-performance.js`, `check-lightning-visible-colour.js`, `check-lightning-strikes.js`, `check-pwa.js` (153 passed), `node --check app.js`, `node --check sw.js`, and `git diff --check` passed. Device FPS and visual confirmation remain required; no GPU profiler is required.

## Round 24 — allow terrain preview drags in setup (build 2026-12-20.67)

The user clarified the terrain issue happens on the **terrain setup** screen, before the simulation starts. The setup preview is generated from pointer position, but the canvas mousedown handler immediately called `startSimulation()`. A mouse drag therefore left setup on its first press; on touch, `touchend` always started the simulation, even after a drag. This made it impossible to use a drag to browse terrain on setup.

**Behavior change:** setup now treats a movement of at least 6 CSS pixels as a preview drag and remains in setup, allowing the moving pointer to continue changing the terrain seed/height. A click/tap with less movement still starts the simulation. Multi-touch gestures and canceled touches cannot accidentally trigger start. The setup prompt now states these controls. This concerns setup interaction only; it does not change active-simulation camera panning or lightning.

**Checks:** `check-setup-terrain-navigation.js`, `check-tool-drag-and-strike-spikes.js` (16 passed), `check-startup.js` (expected shader-load count updated for the `.65` optional illumination shader), `check-pwa.js` and syntax checks. Device confirmation is still needed, and the user previously reported being unsure whether the `.66` page had loaded.

## Round 25 — drag to select and pan setup terrain (build 2026-12-20.68)

The setup gesture now separates *terrain choice* from *view navigation*. The pointer position at the start of a drag locks the procedural seed and height profile; the drag then pans the camera over that selected terrain without changing the locked profile. A click/tap without a drag still starts the simulation. Touch coordinates are mapped through the canvas display rectangle before applying the same camera pan scale. The setup hint describes this explicitly.

This is a correction to Round 24: keeping setup open while the pointer changed the generated terrain was not the requested interaction. `tests/check-setup-terrain-navigation.js` now checks that the terrain seed/profile lock on drag, camera movement consumes pointer deltas, and a tap still starts.

The user's separate zoomed-in lightning lag report remains unresolved. Prior source-level lightning changes have no real-device frame-time measurements, and this update does not claim to improve lightning performance. The display path still evaluates strike artwork in the per-pixel lightning loop; further optimization must retain the current bolt appearance and be validated on the affected hardware.

## Round 26 — cache close-up bolt detail noise (build 2026-12-20.69)

The user's zoom-in lag report was still open. The close-up-only shader path ran four hash evaluations and several interpolation operations for each lightning-covered fragment, and the number of covered fragments grows as a bolt is magnified. Keep the artwork mask, sharpening, silhouette, exposure and filament envelope unchanged, but move value-noise reconstruction out of the full-screen shader: generate a seamless 1024×1024 R8 smooth-value-noise field once, then sample it once per covered fragment. At the existing minimum cell size the tile spans 256 noise cells; only the subtle interior noise values repeat/change, while the bolt shape, width and radiance calculations are untouched. The texture adds about 1 MiB.

This is a targeted shader-work reduction, not a measured FPS claim. Checks cover sampler wiring, the single lookup, the existing close-up silhouette/energy invariants, shader-source regressions, lightning behavior and PWA versioning. Real-device GPU timing is not available in this workspace.

## Round 27 — restore the upstream terrain preview and lightning channel profile (build 2026-12-20.70)

The user says the setup and lightning still do not look like Niels747's original. The setup preview is pointer-driven again: the preview seed and height profile follow the pointer continuously, including during a drag; the drag no longer freezes the terrain or pans the camera across a locked seed. A click/tap without movement starts the simulation, while a drag stays in setup so the user can browse before starting. The terrain generator's upstream noise/profile formula was already unchanged; this restores its original preview interaction.

Restore the lightning channel's direct artwork sampling at close zoom. Remove the later magnification-only sharpening/filament path and the cached noise texture, including its extra sampler and per-pixel lookup. Return-stroke coverage now flows directly from the original Niels747 artwork/mip chain, with the existing source width, channel color and radiance constants. This removes zoom-triggered shader work and reverts the altered close-up channel profile. It is intended to improve the user's reported zoomed-in frame rate by roughly 1–2 FPS; that number is a target, not a measurement from this workspace.

**Validation:** setup pointer/drag test, upstream lightning timing/artwork checks, zoom/detail performance checks, lightning appearance/color/illumination checks, PWA checks, JS syntax, and `git diff --check`. No device FPS capture is available here.

## Round 28 — stop serving stale versioned app assets (build 2026-12-20.71)

The stale-site loop was in the service worker's versioned-asset strategy: it returned the cached `app.js`/`pwa.js` immediately and only revalidated in the background. The cache key strips `?v=`, so a new HTML page could request a new build URL and still execute the old cached script on that same load. Versioned shell assets are now network-first; cache responses are only an offline fallback. The install handler also overwrites entries instead of treating any existing cache hit as proof that the bytes are current. Registration uses `updateViaCache: 'none'` so HTTP cache entries cannot keep the worker or its imports stale during update checks. A shell version bump creates the fresh cache and activation still purges older shells. Cache fallback is limited to network failures; an online 404/5xx is returned as such rather than silently substituting an older site.

**Validation:** PWA checks now assert network-first versioned assets, install-time overwrite, and bypassing the HTTP cache for worker updates. Startup and syntax checks also pass. This prevents the specific service-worker stale response path; it cannot override a browser offline state or a stale deployment at the host.

## Round 30 — restore upstream lightning sampling

The renderer now follows the original Niels747 artwork path for ordinary ground lightning: it samples the packed raw grayscale artwork (green channel), applies the upstream 0.95 return-stroke cutoff after texture filtering, and uses the original moving threshold for the leader. Removed the fork's zoom-footprint conditional, LOD-zero lookup and scale multiplier that altered the channel profile. The 9 px source stroke and existing original color / brightness constants are retained. The RG8 packing, adapted placement and other lightning variants remain part of this fork; this is a targeted channel-restoration change, not a wholesale replacement of the simulation with upstream code.

Terrain's procedural height/noise formula is already the Niels747 formula. The finite-value guards and required WebGL texture-backed temperature profile remain in place; they do not change the normal terrain formula.

**Validation:** upstream lightning sampling/timing, appearance, zoom-path, motion-reprojection, terrain preview/finite-input, startup and PWA regression checks, JavaScript syntax and whitespace. No device FPS or browser visual measurement is claimed.

## Round 31 — initialize terrain from the selected setup pointer

Compared the setup shader and input flow with upstream commit `0fe98cf10bc844a41e3c5cdb91b897dfe2080e5f`. The multi-frequency terrain formula already matches upstream; the failure was committing setup before the latest pointer was used to draw both initial-condition framebuffers. A click/tap now marks a pending start, and the render loop transitions only after writing both buffers from the current preview. On touch devices, the initial contact seeds the pointer even without a hover or move. Mouse, pen and touch pointer updates now write the preview coordinates immediately in setup mode, matching upstream's immediate feedback; normal simulation input remains frame-coalesced. A drag still explores terrain rather than starting the simulation.

**Validation:** terrain navigation checks now assert the upstream noise formula, stationary-touch coordinates, and that simulation startup follows the setup-buffer draw; terrain finite-value, startup, PWA, shader-source, and whitespace checks.

## Round 32 — cull full-resolution channel work with per-strike bounds (build 2026-12-21.84)

The lightning state pass now has a fifth row containing a conservative screen-space AABB for each active strike. The realistic scene checks that row before fetching strike data or shape state and skips the expensive full-resolution channel renderer outside the rectangle. The half-resolution broad-illumination pass is unchanged, and the original per-pixel lighting path remains the fallback when that cache is unavailable. Captured-rod bend/shear and the existing world-tile clipping are included in the bounds.

**Validation:** `tests/gpu-lightning-bounds-parity.js` compares the real scene shader with and without only the new gate across strike families, timing, rod capture, artwork-shear extremes, fallback illumination, zero/inverted/non-finite bounds, and expired/pre-start slots; it passes with zero output difference and no GL error, including 10 non-finite fallback checks. Focused edge and unwrapped-tile parity harnesses also passed. The static lightning, world-boundary, illumination, and PWA checks pass (135/135), and all 36 shaders validate.

The lifecycle review found no additional invalidation needed for simulation resolution or height: both are fixed for a `mainScript()` lifetime and a start/load creates a fresh state allocation. `cellHeight` and aspect ratios are uploaded on every state draw, and rod edits invalidate the cached state through `lightningRodsVersion`; reset also clears that version. The display rejects non-finite as well as zero and inverted bounds, so malformed state safely retains the original path.

A final-shader, same-shader SwiftShader timer-query diagnostic used 11 interleaved pairs, five draws per query, and a 512×256 isolated channel-loop target. Median per-draw times were 39.72 ms quiet, 273.04 ms active without the gate, and 267.73 ms active with it; the corresponding means were 40.07, 271.61, and 270.46 ms. Warm gated/ungated output difference was zero and quiet output was zero. Full-scene A/B runs were neutral-to-slower, while a separate real-app synthetic-artwork diagnostic favored culling on strike frames (69.41 ms versus 77.03 ms) but had different frame counts and timing noise. These are SwiftShader diagnostics, not hardware FPS results. **Decision: keep the exact-output bounds path provisionally**, with real-device quiet-versus-strike profiling still required; no strike appearance or broad-light behavior is intentionally changed.

## Round 33 — premultiply thin lightning forks (build 2026-12-21.85)

The supplied high-lightning profile shows a GPU-bound frame (median GPU frame 64.44 ms versus CPU frame 3.1 ms), but frame load does not explain a spatially stair-stepped bolt. The artwork worker did explain a real aliasing defect: it weighted the trunk by canvas alpha but uploaded thin forks' raw colour without alpha. A partly covered fork edge could therefore retain full intensity, making its silhouette hard and dotted even though the RG8 mip chain and derivative-based shader sampling were enabled.

**Fix:** both packed artwork channels are now coverage-weighted. The trunk's existing pre-thresholding and full-intensity pixels are unchanged; thin forks retain their brightness at full alpha and fade with canvas coverage at partial alpha. A Chromium worker probe checked 3,532 partially covered thin-fork pixels with zero packing errors, and the regression covers partial, full, and zero alpha. This is a visual sampling fix, not a claim of an FPS improvement.

The profile also does not prove that final-pass AA is the cause. The generator-specific procedural path and the existing high-intensity coverage-boost contract were inspected but left unchanged; a real-device strike capture is still needed to separate any remaining temporal aliasing or low-frame-rate appearance from this confirmed artwork defect.

**Validation:** `tests/check-upstream-lightning.js`, focused lightning resolution/artwork checks, the actual-worker Chromium probe, and the existing isolated GPU sampling tests. PWA/version and shader checks are run before merge; no hardware FPS or device visual result is claimed.

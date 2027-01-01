# 2D Weather Sandbox

Previously called "Weather_Sim_4"

This projects aims to produce a semirealistic two-dimensional, realtime, interactive simulation of the weather in earth's troposphere.

The simulation requires a browser with WebGL2 and `EXT_color_buffer_float`; open it through a local web server rather than `file://`. Firefox performance depends on hardware acceleration being available. In Firefox, check the Graphics section of `about:support` if rendering is unexpectedly slow or WebGL is unavailable.

Audio assets use MP3 for broad Web Audio decoding support and load on demand, so unused sounds do not delay startup. Ambient sound-field samples use asynchronous GPU readback and update at most ten times per second.

### Mobile GPU compatibility

Precipitation attributes have explicit locations across update and display programs. When `EXT_float_blend` is unavailable, precipitation feedback, deposition and the station accumulator use blendable normalized fixed-point targets instead of half-float targets. The format is chosen at startup by probing a 1x1 framebuffer configured exactly like the real three-attachment framebuffer: first RGBA16_SNORM (with a 4-pixel splat and 64-unit encode scales, decoded in the boundary, lightning, universal-display and rain-gauge readback paths), then an 8-bit RGBA8_SNORM last resort with per-channel scales engineered to survive 127-step quantization (mass 8, heat 2, vapor/intensity 4, deposition 12; 1-pixel splat, so smallest droplets still register), then an RGBA8_UNORM tier (255 steps) for drivers that reject both SNORM formats. UNORM has no sign, so on that tier the fragment stage splits the signed feedback channels into non-negative halves (heat+/heat−, vapor+/vapor−) that additive blending round-trips exactly — heat and vapor feedback remain as accurate as on the SNORM tiers; mass rides in the deposition target's fourth channel. Nothing is silently dropped on any tier. All tiers decode back to model units everywhere the float path is consumed; inactive particles are counted from the transform-feedback buffer at the existing sampling interval, and lightning feedback encodes a count rather than large iteration numbers. Signed feedback saturates per sign at ±2 heat / ±4 vapor units per cell per sample window on both 8-bit tiers (±64 at 16-bit), and deposition at 64 units per cell per window at 16-bit, 12 at 8-bit. If no fixed-point target is renderable, startup logs one probe line per tier and reports the precipitation framebuffer error rather than silently drawing nothing. The simulation still requires WebGL 2 and `EXT_color_buffer_float`.

To reduce startup memory, the surface image is pre-sized to the resolution already used for GPU upload. On mobile browsers, lightning artwork uses one 1600 × 3200 tile (64% linear resolution), falling back to 1250 × 2500 when the GPU texture-size limit is below 3200. The tiles use the same logical shape. This does not change simulation resolution or saved display settings. A SwiftShader smoke test exercised the fallback, but physical Mali and Apple devices still need testing; a browser or GPU reset can have other causes.

### Lightning tools

Choose **Lightning Rod** or **Super Lightning Rod** from the Tool menu and click near the ground to place a mast (up to 12 total). The super rod is 1.8× taller, has 2.5 times the base attraction range and a larger guaranteed capture region; actual attraction also varies with height and current. Rod capture and its reach preview stop at the world seam, even when the simulation itself wraps. Shift-click or right-click either type to remove it, or use Clear Lightning Rods. Superbolts still obey their 9–37 km range even when rods attract them; other external positive CG strikes travel 5.5–34 km.

The in-simulation Tool, Display, and other option controls use stock dat.GUI dropdowns in the control panel, which now renders with the stock look and feel (the folders and control set are unchanged). Setup-screen selections are unchanged. Note: native browser dropdowns do not open while the page is in browser fullscreen; exit fullscreen to use them.

Interface controls change state instantly — the UI is the niels747 single-page interface (translucent dark nav, one scrolling page) with the original small transitions and shadows; there is no Windows chrome of any kind. The renderer and its lighting are unchanged.

Choose **Precipitation** and paint with the brush to rain (or snow, where the painted air is below 0 °C) directly into the sky — no cloud is required. Painting injects into the precipitation field, which falls with the flow, feeds the radar/reflectivity display and the realistic display, and the same stroke releases real droplets from the brush, so painted rain wets the soil and builds snow on the ground exactly like cloud rain. Hold Ctrl to paint the precipitation field back out (no droplets spawn while erasing). The circular brush diameter, intensity and whole-width mode behave as everywhere else.

Choose **Artificial Lightning** and click or tap the simulation. The **Artificial Lightning Variant** list offers ordinary CG, IC, positive IC, negative and positive CC, positive CG, superbolt and hyperbolt. Ground-striking variants obey rod capture. A queued click retains its selected variant; up to 16 requests wait for a free slot, including while paused. Older saved choices for removed variants fall back to ordinary CG. Artificial strikes are visual sandbox actions and use a longer animation clock.

### Lightning rendering

Lightning paths, their illumination, and rod strike flashes render only in the original 0–1 world tile even if the simulation background wraps; neighboring repeated tiles do not display duplicate lightning. Rod attraction also stays within the original tile. If there is not enough same-tile space for the minimum external range, the event uses the normal non-external classification; a superbolt without 9 km of room falls back to an ordinary external strike when possible.

Ground-to-cloud leaders, anvil crawlers, blue jets, red sprites and elves are no longer generated or rendered. Legacy upward-leader slots are ignored.

The fluid solver bounds sounding-profile lookups at the bottom of the grid and sanitizes non-finite or runaway state values between update passes. These safeguards are intended to prevent a single unstable cell from corrupting the wider simulation; they only intervene outside broad physical ranges and do not replace the model's simplified physics.

The realistic display defaults to 100% HDR and bloom; 75% HDR with 50% bloom is the usual step down on a weaker GPU. Lightning artwork uses two bundled fixed 2500 x 5000 PNGs, decoded after loading at full desktop size and scaled on mobile instead of reusing one tile. The legacy generator remains a fallback, with at most one load/upload job at a time and at most two resident tiles. Each desktop RG8 tile costs about 33.3 MB including mipmaps. The normal path no longer generates unused legacy bolt or separate IC network artwork during play. Lightning status checks use a reusable GPU readback buffer, with synchronous fallback if synchronization is unsupported. Device memory, display resolution and GPU performance still affect frame rate and reliability.


Lightning keeps the original Niels747 return-stroke radiance in the channel. During an active strike, the bright pass isolates the bolt/background difference, bounds it with a 12000 ceiling and half-point, and retains the ordinary 2% bright-pass gain. The post pass applies `shapedBloom()` at `× 0.990` before tone mapping, so the bolt core stays bounded while its outer halo remains visible. The uncovered active-strike fallback compresses only HDR values above the lit-cloud ceiling; non-strike highlights retain the ordinary path. The upstream `ONE, ONE` upsample and coverage resolve are retained. With filmic tone mapping off, the post pass uses the original exposure and gamma with per-component display clipping, so bright channels tend toward white and dimmer bloom retains colour. Filmic tone mapping retains its existing highlight shoulder. The scene framebuffer is additionally protected by `softHdrClamp()` against 16-bit float overflow, and the post pass guards non-finite samples. Exposure, bloom and bright backgrounds can still change the perceived colour. A lost WebGL context surfaces a reload overlay instead of silently leaving a black canvas.



No channel shines through the terrain. The flash is accumulated while the air is drawn, and the display pass tracks the exact coverage of solid geometry standing in front of every fragment - from the same wall data the silhouette is drawn from - and multiplies the accumulated flash by (1 - coverage) at the composite: 1 deep inside solid ground, 0 in open air, and the building/foliage texture's alpha in between, so the channel collides with the silhouette pixel by pixel instead of bleeding through its anti-aliased edge. Every opaque terrain foreground that replaces the air behind it (the 45° slope triangles at shorelines and ridge edges, urban and industrial silhouettes, the tree canopy with its snow caps) additionally drops the accumulated flash outright. Wall faces and everything below the simulation area never call the air path at all. Buildings still light their windows at night and the fire forest still glows, because that light was never part of the flash. The rod's own light is the deliberate exception: the mast stands in front of the terrain, and its tip corona and the surge down the mast composite on top of whatever is behind it - they accumulate in a separate term that is never attenuated. The one terrain-adjacent case that renders as air and keeps the lightning is the air band above a lake's waterline. The bloom screen-space halo can still soften the silhouette around a strike; that is the bloom pass and is not affected by the channel's collision.

Ordinary cloud-to-ground lightning uses artwork adapted from [Niels747’s original](https://github.com/niels747/2D-Weather-Sandbox/blob/0fe98cf10bc844a41e3c5cdb91b897dfe2080e5f/lightningGenerator.js), without added warp or procedural forks. Positive ground lightning and both IC and CC polarities project that same artwork onto their paths, each with a jaggedness set by its type and polarity: ordinary negative CG is the artwork unchanged, negative CC keeps 85% of the trunk's kinks and negative IC 75% (the artwork with its rows slid towards the trunk's smoothed path); the generator discharge keeps 60%, positive IC 45%, positive CC 40%, positive CG 35%, a superbolt 25% and a hyperbolt 15% (drawn as a clean stroke along that path, so no sideways steps stick out as barbs). Channel ends stay where they were, so they still meet their clouds, rods and targets. IC and CC use varied tilted, asymmetric arches; CC paths join their cloud endpoints. Their analytic projection avoids the old per-pixel cubic nearest-point search. The moving ordinary leader samples the original raw intensity; return strokes pre-threshold the same artwork before mip generation and filter coverage using projected pixel footprints. This helps narrow channels stay visible as zoom and resolution change without deliberately widening them. Close magnification is still limited by the source artwork resolution, and the result depends on exposure and display scale. Rod capture, manual strikes, variants and saved quality settings are retained. The RG8 bolt tile stores filtered coverage and raw leader data, reducing tile memory by one third compared with RGB8; unused legacy bolt and network artwork are no longer generated during play. When enabled and supported, up to 4× anisotropy reduces over-blurring along angled channels; unsupported devices retain trilinear filtering. The source resolution and physical channel width are unchanged. A narrowly scoped guard suppresses repeated natural feedback at nearly the same origin within two simulation iterations, while leaving manual clicks and distinct storms independent. When zoom falls below 0.75 and the Performance-folder **Zoomed-Out 2x HDR (Lightning Detail)** toggle is on, the realistic view can temporarily render into a 2×-per-axis HDR target and resolve four display-mapped samples per canvas pixel, with hysteresis until zoom reaches 0.85. This extra target is held back during active lightning and reused once the flash is over. This reduces blocky distant subpixel lightning without editing the saved HDR scale or motion-blur setting; the entire realistic scene is rendered at higher resolution while active, not only lightning. The extra RGBA16F target is limited to 64 MiB and allocation failures fall back to the selected scale. If Super Sharp Detail already doubles the canvas, no additional automatic target is allocated. Because it renders 4× the scene pixels (plus a 2× coverage re-render), it **used to run automatically and was the main cause of zoomed-out lag; it is now off by default**. Turn it on only if your GPU can take it — very thin distant channels can still disappear at very low zoom. Real-device appearance and performance need verification.

Special discharges retain their existing first-return envelope; the short hyperbolt uses its own fast initial envelope. Ordinary CG uses the upstream leader and return-stroke curve. Each strike type has its own channel colour and glow strength (`variantLook()`), at unchanged channel radiance: ordinary negative CG keeps Niels747's violet (0.70, 0.57, 1.0) at strength 1; negative IC is ice blue (1.5), negative CC blue (1.8), the generator cyan (0.85), positive IC lilac (1.6), positive CC pink (2.0), positive CG rose (1.4), a superbolt gold (1.9) and a hyperbolt red-orange (3.2). The IC and CC arcs are short and carry little light, so they need the higher strengths to show a halo; they still look far dimmer than any ground stroke. Cores still tone-map to white; the colour shows in the halo and the finer parts. Cloud illumination is neutral as in the upstream renderer. The special variants keep their path geometry, intensity and timing. Bloom follows Niels747's shared pipeline during strikes: the active path isolates and bounds the lightning share, applies the shared 2% bright-pass gain, and adds the shaped blurred bloom at 0.990 before the user's existing tone mapping. This applies to ordinary and special lightning; the existing strike override still keeps bloom available when the general Bloom Effects toggle is saved off. The original bloom single sample can miss thin channels at low bloom resolutions, and clipping can flatten bright regions. The visible channel uses a separate coverage mask and bolt-free HDR background to resolve partially covered pixels after display mapping, while the original HDR scene remains the bloom source. These auxiliary targets are prepared with HDR target creation so they do not allocate on the first strike frame. Optional zoomed-out supersampling is suspended during the strike and its short coverage tail to avoid its 4× scene cost; an already allocated target is retained for reuse instead of being disposed on every flash. The shared bloom pyramid still reuses a completed pyramid on alternate strike frames. Very small branches can still disappear under texture mipmap quantization. Earlier user reports of 6–8 FPS on an Adreno 610 motivated these strike-cost reductions, but no controlled before/after device measurement is available, so real-device performance still needs verification. Exposure, tone-mapping and saved settings remain unchanged. Supersampling and motion blur remain opt-in on a fresh install, and saved choices are preserved. Advection and realistic display share wall-aware interpolation work between fields at the same position, reducing repeated wall texture sampling without reducing resolution. The simulation skips inactive brush, aircraft, global drying and zero-weight sounding work; clear-air inactive droplets skip unnecessary sampling and only lightning-eligible droplets scan the strike slots. Long-expired lightning slots skip per-pixel lifetime calculations, while ordinary lightning and IC flashes skip special-variant calculations they do not use. GPU regression tests compare the simulation shader with its previous output across active controls and compare lightning variant timing before and after the fast paths. Lightning can still impact frame rate; real-device FPS and performance have not been benchmarked. Ambient-audio and precipitation count readback buffers are reused. Precipitation counts are staged asynchronously after GPU completion, including the compact mobile path; synchronization failure falls back to the original blocking read. The compact path allocates a staging buffer and CPU array of 20 bytes per droplet on first use and still scans the data on the CPU. Weather-station, clock contrast, manual strike and other reads can still block. These changes do not eliminate other simulation and rendering costs.

The finite simulation grid has an open upper edge: pressure can drive air outward or inward, incoming air uses the initial top-of-domain temperature and clear ambient humidity, and precipitation leaving the top is removed rather than trapped. This approximates an open atmosphere, not an infinitely tall simulation; clouds and particles that leave the grid are no longer simulated.

Lightning geometry uses a 12 km reference world scale, so channel dimensions and strike ranges remain stable as simulation resolution and height change.

A cloud-to-ground stroke lights the clouds around it, and no further. The bolt throws one lobe on the cloud it came out of (`lightningOnLightBrightness` 0.004), the value the app shipped with; it scales with the strike's own intensity curve and is added to `onLight`, which multiplies the scene's own colour - so a flash brightens what is there instead of painting a flat white over it. Later rounds had a second, wide lobe that lifted the sky and then a frame-wide flash driven by the strongest running stroke; both are gone.

A cloud-to-ground channel is the one the app ships as its negative stroke — a stepped leader, not a raked straight line. Every step is kicked by up to 40 degrees and reeled back in by 8% per pixel, exactly as before, but the pull no longer aims at straight down: the trunk chases a meandering spine — a sine of about one or two full turns down the column, randomized per bolt (phase, amplitude 0.55 rad ± the per-bolt factor, 1.35 turns per column height) — with a quadratic restoring bias (`CG_SHAPE.edgePull`) that tugs the spine back to centre past the mid-third so a bolt can wind across the artwork and never clips its edge. The result keeps the original high-frequency buzz (a third of a radian per pixel, reversals of direction all the way down) and rides broad S-curves on top of it — the long-wavelength tortuosity a negative stroke actually shows, where a positive CG (drawn by the procedural external-positive path) propagates as a straighter, single channel. Forks leave along the local spine tangent instead of diverging from a fixed vertical. The trunk is 9 artwork pixels wide on the 2500-pixel-wide tile and a fork leaves at up to half of that, shedding a fifth of a pixel each time it narrows (`CG_SHAPE.taper`); at the default camera that is about 1.8 screen pixels, because the tile and the channel scale together: a channel, not a slab. A uniform aim (a slow heading for arcs, a fast jag for the buzz) and a hair-thin or a heavy channel were all tried here and taken back out — the slow aim bent the channel but thinned it, and the meander plus buzz is the shape that held. `tests/check-lightning-bolt.js` renders the artwork and measures the width, the buzz, the meander (median bow off the chord, and against the same walk with the sweep zeroed out) and the edge bias against these numbers.

Ordinary CG uses the original leader threshold followed by a return-stroke and restrike intensity curve. Special variants retain their own animation and brightness. Rod capture and manual strikes remain available.

Each retained lightning class has its own channel colour and glow strength (above), with neutral cloud illumination. Negative intra-cloud and cloud-to-cloud channels use a 2.25× and 5.4× class gain (up from 1.5× and 3.6×) so they read at comparable strength to ordinary CG; positive variants and external CG keep their gains. Lightning HDR energy feeds bloom independently of the user’s bloom and exposure settings. Fire and built-wall demand is split: scene walls and wall-tool placements latch until reset, while lightning, crashes, fault arcs and smoke brushing apply only to the frame that produced them.

The growing CG and IC/CC leaders contribute more HDR energy to bloom before the return or reillumination, while remaining much dimmer than the fully lit channel. This is independent of the user’s bloom and exposure settings; the visual balance still needs validation on a real GPU.

IC, CC and positive ground strikes adapt the upstream bolt artwork to their respective paths. The cloud variants use their own growth and reillumination timing; the ordinary CG leader uses the original threshold animation. The brightness of channels seen through clouds is attenuated by cloud density. These are visual approximations, not microsecond-resolution electrical models.

**What the artwork costs in graphics memory.** One 2500 × 5000 RG8 bolt tile needs 25 MB at base level and about 33.3 MB including mipmaps; at most two are resident on desktop. Mobile uses one 1600 × 3200 tile (about 13.7 MB with mipmaps), or one 1250 × 2500 fallback tile (about 8.3 MB with mipmaps). The upstream artwork strokes are scaled to 70% width while retaining the original path and brightness calculations; this can also change the bloom. The worker creates only the original bolt for active rendering; IC and CC project the same artwork, and no separate network tile is generated or uploaded during play. A context loss reduces the next desktop load to one tile.

Simulation textures also consume substantial memory: the estimate is about 163 bytes per cell, or about 93 MiB at 2000 × 300. The setup screen reports this estimate and a context loss causes a lighter default on the next load. HDR, bloom, artwork, temporary zoom supersampling and driver overhead are additional costs; `tests/check-memory.js` prints a rough texture-only estimate.

**What crosses out of the artwork worker is data, and only data.** The tile arrives as `{width, height, data}` and `onmessage` builds that object field by field, because `postMessage` runs a structured clone and a structured clone refuses anything that is not data. When `readRedChannel()` replaced the `ImageBitmap` path it kept a `close()` method on the object it returned - a leftover of the bitmap it was written for - and the worker threw `DataCloneError` on the very first tile it tried to send. No artwork ever reached the main thread, both texture slots stayed at their empty 1 x 1 placeholder, and **every lightning channel disappeared, cloud-to-ground and intra-cloud alike**, while the rest of the app carried on as if nothing had happened. It cost one line in the console, because that is all the worker's `onerror` said.

So there are two fixes here, and the second is the one that lasts: the payload is built explicitly at the boundary, and a dying worker now logs the file and line it threw on, listens for `messageerror` as well, and says in plain words when it has given up trying. `tests/check-lightning-bolt.js` posts both pieces of artwork through a real structured clone with the transfer list and fails if the clone throws or comes back empty, and it measures that the trunk is still bright enough to survive the generator’s saturated trunk brightness. A silent worker looks exactly like "lightning does not work", which is a bug report about the wrong file.

**A strike only exists if it reaches a slot, and two numbers in that path said no to every one.** A freezing droplet writes its strike into one texel of the precipitation feedback, added up with every other droplet that strikes in the same iteration; the slot pass then reconstructs one strike out of that sum. That path had two faults that between them produced *no lightning at all* — no channel, no glow, no thunder, either kind, in any storm:

* **`lightningChanceMultiplier` was 2.72.** It multiplies cloud density to make the chance that a freezing droplet emits lightning, so it is a probability and has to sit well under one. At 2.72 the test `random2d(...) < lightningSpawnChance` was true for every freezing droplet in a dense cloud — hundreds of them per iteration, all summed into the same texel — where it should have been a rare event. It is 0.0075 now, the last value in its own tuning chain that was still a probability, and the gap between strikes is paced by `minIterationsSinceLastLightningBolt` (30 iterations, the original number) instead of by nothing at all.
* **The count recovered from that sum was capped at 64.** The texel holds `k * iterNum` in its start field, so it is divided by `k` to average the contributions; with `clamp(..., 1., 64.)` and `k` above 64 the division left a start iteration *ahead* of the current one, and the "is this strike from now?" test threw it away. So a dense storm dropped every strike it produced, silently, for the whole session — which is a `k` of hundreds, i.e. any storm that is freezing hard, i.e. always. The start iteration is no longer recovered by division at all (the texel is cleared every iteration, so anything in it formed this iteration), and the count is used only to average the position and intensity.

Because this is the kind of failure that leaves no trace, the app now says what it knows: the console prints the build it is running (the cache-buster on `app.js`, which is how you tell a stale service worker from a bug), and after twelve seconds it prints how many bolt tiles arrived and whether the artwork worker has failed.

Both are checks now: `tests/check-lightning-strikes.js` reads the multiplier and the cooldown out of the shader, runs a 6000-iteration storm through the spawn probability and the cooldown, and requires that strikes actually start and never start closer together than the cooldown; it also ports the reconstruction and requires a strike at k = 1, 2, 64, 65, 200, 1200 and 5000 contributions, with the right position and intensity.

Two more things were released rather than shrunk. The decoded pictures are dropped as soon as they are uploaded - the original 4096 x 2560 source is no longer decoded at startup; the pre-sized 2048 x 1280 upload is released after use. And `background.png`, a CSS backdrop at 2560 x 1600, is composited once by the browser rather than resident in the context.

The surface texture map was the other thing worth shrinking. It is authored at 4096 x 2560 - five ground surfaces stacked vertically, 42 MB of RGBA8 - and it is a tiling detail map whose finest features are fractions of a metre across on a 40 m simulation cell, sampled by `surfaceTexture()` as ground colour rather than as geometry. Its top octave lands on less than a screen pixel at any camera the app allows. `uploadSurfaceTextureMap()` halves it to 2048 x 1280 (10.5 MB) through a 2D canvas before the upload, with a plain `texImage2D` of the full image if there is no 2D context to do it with.

Four things are deliberately *not* shrunk, because each of them is the look or the physics that was asked for: the simulation's own float formats (halving their precision changes cloud shading and the display's light), the bolt artwork's 2500 x 5000 texels (the channel's width and fork taper are measured against them), the HDR and bloom targets (already at 75% and 50% of the window), and the second tile that gives the storm two shapes to alternate through.

Intra-cloud light is attenuated by the cloud it is born in, and a cloud-to-ground stroke is not. The bolt's light goes into `emittedLight`, which the fragment carries on top of the scene, and it is divided by `1 + cloudDensity * 100` on the way: light born deep inside a cloud reaches the eye scattered and dim, while the part of the same channel below the cloud base is seen directly. That is what makes a flash inside a cloud read as a glow through it instead of a sheet of light painted over the sky.

**Sometimes the app failed to start, and this round closed that path.** Starting the simulation only works after every file it needs has crossed the network or the service worker's cache: thirty shaders, two include files, and a handful of textures. A single dropped request used to abort the whole start with an alert that named whichever file was unlucky, and an image that failed to load was worse - it rejected unseen, so the simulation started with zero-filled textures and no message at all. Everything on that path now gets three attempts with a growing pause before it gives up (shaders, include files and images), the simulation waits for the textures instead of letting them upload in the background, and the startup alert names the file it failed on. Two more holes on the same path are closed: the Start button is a single-flight entry point (two clicks used to run two `mainScript()` in parallel, doubling the graphics-memory request and letting both runs fight over the same globals), and, before committing to a start, the page asks the service worker which build it is serving - a tab open across a deploy was pairing this page's code with the new shaders, the one combination neither version was ever tested in, and it now offers a reload instead. The service worker, for its part, will not serve a cached `index.html` whose `?v=` buster does not match its own VERSION, so a precache poisoned by a half-finished deploy cannot paint a stale page under the new shell. The one regression that survived all of this once — the shader-retry constant declared inside `mainScript` below the hoisted function that reads it, aborting every start with a Temporal Dead Zone error — is why there is now a startup smoke test: `tests/check-startup.js` runs the real `app.js` in a sandboxed VM with a stubbed DOM, WebGL2 context, network and audio, clicks Start in effect, and drives the happy path, a flaky shader, a fatal shader and a fatal image; it fails on the build that shipped the bug and passes on the fix.

A **lightning rod** is drawn as an air terminal with a mast, tip corona and strike surge. Up to 12 normal or super rods can be placed and removed with the rod tools. Ground strikes may be captured within a gameplay-scale rolling-sphere reach based on the displayed mast height and the strike's intensity index, calculated in metres so widening the simulated world does not increase a rod's physical reach. Normal rods guarantee capture inside 35% of their reach; super rods are taller, multiply reach by 2.5 and guarantee capture inside 70%, with probabilistic capture farther out. The placement preview uses a representative intensity and is not a safety boundary. This is a game approximation, not a real-world lightning-protection calculation: the intensity index is not measured electrical current. Rods do not convert or capture IC or CC lightning, capture never crosses the world-tile seam, and captured CG channels terminate at the mast tip. External positive strikes still respect their existing distance constraints. Cloud-to-cloud targeting now searches cloud decks only when the probability roll calls for it; rod shading also skips horizontal work and slot reads outside the mast's vertical bounds. These changes reduce work but have not been benchmarked on physical devices.

**External positive CG ("bolt from the blue")** strikes originate from the upper levels of tall convective clouds (`y >= 0.18`, ~14–24% of qualifying triggers) and travel far laterally outside the storm core into clear air (5.5–34 km for ordinary external strikes or 9–37 km for superbolts, limited by the available same-tile space) before plunging to the ground (or onto a capturing lightning rod's copper tip). `lightningDataTextures` uses a second metadata row (`numLightningSlots x 2` RGBA32F) to keep `(originX, type, targetY)` alongside the slot strike `(groundOrTargetX, originY, startIterNum, intensity)`, while `lightningLocationShader.frag` probes `waterTex` on both sides to steer external strikes out of wide anvils and neighboring storm cells into clear sky (still allowing distant lightning rods to capture them). In `realisticDisplayShader.frag`, `displayExternalLightning()` curves the bolt within the same world tile from `(originX, originY)` inside the storm out to `groundX` (stopping at `rodTipY` when captured) with the upstream channel colour at `extBoltBrightness = 60000.` and `2x` ground/origin `onLight` illumination, normalized onto normal CG's intensity scale (`extCurve` and contrast-shaped coverage) so it shares the same smooth HDR fade curve rather than snapping off harshly while keeping rare restrokes (0 restrikes ~85%, 1 rare restroke ~15%); thunder audio uses wrapped horizontal distance to pan and delay from the distant ground impact.

**Cloud-to-cloud (CC)** lightning bridges across separated convective storm cells and distant cloud decks (`selectCloudToCloudTarget()` probes `waterTex` across 8 lateral offsets and 4 vertical decks while skipping terrain walls, without being captured by ground rods). `displayCloudToCloudLightning()` draws a procedural slope-corrected tortuous plasma leader along an asymmetric cubic Bezier curve with forward-diverging dendritic branches (4 primary + 2 secondary sub-forks for `-CC` in violet-blue; 2 clean bold forks for `+CC` in white-peach) and three-lobe origin/midpoint/target cloud illumination (`onLight`). Positive cloud-to-cloud (`+CC`, `meta.y = 3.0`) fires predominantly as a single return stroke (`0` restrikes ~80% of the time) and shines **50% brighter (`1.5x`)** than negative CC (`-CC`, `meta.y = 2.0`). Both polarities play `cc*.mp3` thunder audio anchored at the same-tile cloud-to-cloud midpoint.

**Artificial lightning variants.** The selector maps ordinary CG, IC, +IC, -CC, +CC, +CG, superbolt and hyperbolt to shader indices 0–6 and 12. Artificial metadata retains the existing sentinel and +10 target-height encoding; removed saved selections fall back to ordinary CG. The opt-in **Fixed Strike Schedule (Demo)** controls start a six-event deterministic sequence; natural storm strikes continue alongside it, and stopping the schedule leaves natural behavior unchanged.

**Trees.** Vegetation 51–127 renders as trees, growing out of the ground into the two cells above the surface - up to 80 m of canopy, twice the previous single-cell pass, with the horizontal sprite pinned to the original one-cell footprint, so a tree is as wide as before and only taller. The crown leans with the horizontal wind (twice the arc per unit height). Tree height scales with vegetation: the base of every tree samples the sprite's opaque root strip and the crown rises toward the silhouette top only at full vegetation (127), so mid-tier vegetation (51–80) also renders as a proportionally shorter tree. The crown stretch is pinned to the sprite's measured silhouette boundary (sub-texture pos.y ≈ 0.31, where the FOREST band's transparent sky rows end), so at no vegetation level does the crown sample sky rows — the previous factor sampled rows with effectively zero alpha at high vegetation and the crown faded out at the top. The vegetation channel is kept inside the signed 8-bit wall-texture range at generation, growth and advection time — the old unclamped value could write out of range and render bare ground on drivers that wrap the low byte. A cloud-to-ground stroke whose channel lands in a tree's column sets its crown alight (the ordinary fire model then carries the spread), while superbolts and hyperbolts - the intense, sudden bursts - blow the crown apart instead, leaving bare, burned ground. Intra-cloud flashes, cloud-to-cloud arcs, charge-particle discharges and the lightning generator are excluded; only strokes that reach the ground can ignite anything. The canopy composites as coverage rather than behind a hard alpha threshold, and the surface map uploads with a mip chain, so a minified, sub-pixel treeline keeps a stable fraction of coverage instead of dithering between visible and invisible — at the default zoomed-out view the forest is necessarily only a couple of screen pixels tall (80 m against a 12 km sky), so it reads as a dark green fringe along the ridge; zoom toward the terrain to see the full silhouette. Whether a given column draws a tree at all still depends on the generated world: vegetation falls off with altitude in the generator, so snowline and mountain tops are bare by design, and a lowland (or coastal) world shows the densest forest.

**Tornadoes.** The in-game funnels are imposed Rankine-vortex circulations, and how tornado-prone the world is now rides the **Vorticity** slider (Fluid folder, 0.0–0.010, factory 0.005): the formation bars (shear 0.052 / rotation 0.0019) and the global genesis cooldown (3000 iterations) all scale with it — at the factory setting geneses behave exactly as before, at 0 no mesocyclone can form at all, and at 0.010 both bars and the cooldown halve, so funnels spin up more often. The accepted, expected side effect: the slider also spins the world harder, which changes how the funnels look and move. The slider was renamed to **Vorticity (Tornado Rate)** and documents the scale in its tooltip. Coherence, stretch, feed and deep-convection gates are unchanged — this loosens the rotation/genesis bars, not the quality bar.

The dat.GUI **Performance** folder sets the display side of the frame with individual controls and nothing else: **HDR Render Scale** (25%–200%, factory 100%), **Bloom Quality** (25%–100%, factory 100%), **Bloom Effects** (on by default) and **Spatial Upscaling (67%)** (off by default), so a weaker GPU is one slider away rather than one opaque bundle away, and no bundled profile can rewrite a control you set. There is no quality preset dropdown. Saving the HDR or bloom scale is all it takes; saved settings always win. Filmic ACES tone mapping, FXAA anti-aliasing, temporal anti-aliasing, and **Super Sharp Detail Mode** (which shows a warning prompt before enabling and increases the rendering pixel ratio by 2x across HDR, bloom, and post-processing) are **off by default** (temporal smoothing, when enabled, is clipped to current-frame neighbors and reset when the camera or display mode changes rather than motion-reprojected); each can be switched on individually. These post effects increase GPU load, especially at high window resolutions. Individual effect controls are also available. The folder additionally includes controls for precipitation-particle and weather-station overlays, simulation iterations per frame, and an Auto FPS Target that defaults to 60 FPS, with targets up to 240 FPS and an Unlocked option. Unlocked leaves the iteration count unchanged and lets `requestAnimationFrame` run at the maximum rate supported by the browser and display. Numeric targets adjust simulation iterations, which affects simulation-time throughput and may change how quickly simulated time advances. Before simulation starts, the app estimates the browser animation-frame ceiling and uses the lower of that ceiling and the selected target for Auto Adjust. This avoids collapsing to one step per frame when a 120 FPS target runs on a 60 Hz display; it does not change the saved target or manual iteration settings. The startup probe times out after 750 ms and falls back to the selected target when no usable cadence is available. Actual FPS and simulation throughput remain subject to the rendering and simulation workload. Lower display scales only soften the rendered image; hiding overlays or bloom only affects presentation, while station measurements and precipitation continue. Hover performance controls for descriptions and color-coded impact levels; actual FPS gains depend on the workload and hardware bottleneck. The **Current Performance** section reports frame rate, frame time, simulation steps per second, render quality, **Slow Frames** and a face-icon score based on measured FPS. Slow Frames covers the last 60 rendered frames and reads "*n* slow / *x* ms worst": *n* is how many of those frames took more than twice the window's median, *x* is the worst single frame in it (gaps over 2 s are tab switches and are ignored). It is always on, so a lag report no longer needs `?gpuProfile=1` to say whether the problem is a constant rate, a periodic stall or one-off hitches: a steady *n* means the frame cost is too high, an *n* that climbs and resets points at periodic work, and 0 with a high *x* is a single hitch. The row is colour-coded (green / amber / red) by the same rule. The interface itself is kept out of the frame's critical path: panels and labels over the canvas use flat translucent fills rather than live backdrop blurs (a blur behind a canvas that changes every frame must be re-blurred every frame), the HUD's neon accents are static rather than animated shadows, the page-backdrop drift stops once the simulation opens, and the left-hand control panel only redraws a value when that value changes. The post-processing pass is a single program for the whole session — lightning coverage, bloom, zoom supersampling, spatial upscaling, FXAA, TAA and motion blur are runtime uniforms rather than shader variants — so a lightning strike, or a graphics setting change, cannot compile a shader between two frames; the report's `lightningStrikes` block gives a strike's worst frame on its own. Lightning artwork streams into the GPU a band per frame instead of arriving as a single large upload. Frame submission is paced by an adaptive in-flight window rather than a fixed two frames: it widens one step each time the GPU has not finished a previous frame in time and narrows one step after each second in which it did not have to wait, so a slow GPU never builds a long command queue but a busy one is no longer made to skip display ticks it could have used.

The **Display** menu includes estimated reflectivity and surface-parcel CAPE views. Reflectivity is a radar-style visualization derived from cloud and precipitation fields, not calibrated dBZ or a radar product. CAPE is an approximate model-derived surface-parcel diagnostic; its column calculation refreshes periodically while the view is active, and hovering shows the latest CAPE, surface temperature/dew point, and LCL estimate for that column. Neither view replaces an operational weather analysis.

The **Wind Push** tool can push air left or right and optionally set the pushed band's air temperature and relative humidity, allowing users to create contrasting air masses and experiment with front-like boundaries. Temperature and humidity overrides are off by default; band width and height use the whole-width and brush-size controls.


### Hyperbolt positive lightning

A hyperbolt is the apex of the external positive CG path, and it is superbolt-class, so everything a superbolt can do, a hyperbolt does, harder. Nominal figures are 720,000 K, a notional 80 terrawatts and 120 gigaamps - the current and amps are fiction, are not modelled, and change nothing in the physics. What is modelled: the channel is red-orange and glows hardest of all the types; the stroke writes at 30x a superbolt (360x an ordinary stroke); the lifetime window collapses to 0.3 s (`lightningTime` is accelerated past the tail exactly as the superbolt's 0.1 s shortcut accelerates it, just much further - `2.924 - 2.624`); and a captured-rod surge honours the same 0.3 s window and 30x gain. Hyperbolts spawn nested under the superbolt roll: the same 7.2% of external positive CG strikes, halved again by a second independent roll, so about 3.6% of external positive CG events are hyperbolts ("half as rare as an ordinary superbolt") with at least 9 km of same-tile room. Camera shake is intensity 450 over 31.25 s (2.5x the previous 12.5 s, itself 5x the original 2.5 s; 11 Hz, random axis per cycle, inverse-scaled exponential decay so the envelope shape is preserved; hyperbolt alone fires it, stacked on top of nothing); the readback lives in the same 20 Hz lightning-sound tick but is independent of the sound system, so it fires even with sound off. Thunder for a hyperbolt plays at 2.5x the gain of an ordinary strike (1.5x for a superbolt). Rod capture follows the superbolt rules (9-37 km). Hyperbolts are also selectable directly in **Artificial Lightning Variant** as `Hyperbolt` (variant index 12) for a repeatable demo. `meta.w` encodes the class in its integer part (1 = superbolt, 2 = hyperbolt), which is why every existing `>= 0.5` superbolt consumer treats a hyperbolt as a superbolt; optical-effect fractional bits are added on top as usual.

### The super lake

Choose **Super Lake** from the Tool menu (listed right below Lake / Sea) and paint water with the same rules as the lake brush - the y position is locked while painting. A super lake is its own wall type (`WALLTYPE_SUPER_LAKE = 7`), because making it one was the only honest way to give it lake behaviour everywhere lakes already get it: dykes and land-fill rules next to water, the "no IR bonus above water" rule, IR surface emission, light absorbed by the water body, the humidity and CAPE/reflectivity displays (water body, and a deeper shade there than a lake), weather-station detection (the 1002 marker), and the lake pin in the NaN backstop. What it is not is a *look-alike* with different numbers bolted on: it is rendered with its own much deeper water colour (`vec3(0.0, 0.13, 0.34)` in the realistic display, `vec4(0.01, 0.09, 0.22, 1.0)` in the CAPE and reflectivity displays). Physics is 10x an ordinary lake where the lake touches the world: the air directly above it heats or cools from the water at 10x `waterHeatExchangeRate`, and the same air takes up water vapour at 10x `waterEvaporation`; the body itself runs its whole heat budget at 10x too - air exchange, evaporative cooling, sun heating and IR. Net effect: a super lake warms and moistens its boundary layer faster than anything else in the simulation and the storm initiates around it first. World-generated lakes stay ordinary lakes; only painted super lakes get the new type, and save files remain fully compatible (the wall texture is an Int8 and only type 7 is new).

### The super land

Choose **Super Land** from the Tool menu (listed right below Super Lake) and paint it like land. It is a brown wall type (`WALLTYPE_SUPER_LAND = 8`) that behaves as land everywhere land logic lives (vegetation, soil moisture, albedo, drag, painting, the neighbour rules), with four multipliers on top: it absorbs **10x the sunlight**, so it heats faster; it emits half the longwave of ordinary land, so the heat it gains stays in the surface (the model has no explicit heat capacity, so "stores more heat" is this longwave term); it soaks in **3x the rain and melt** into its soil; and it **evaporates 3x** as much as land, in the air layer and at the surface. It is drawn in a dry brown earth colour, even where it is vegetated. Super land never burns: fire, lightning-strike ignition and power-line ignition accept ordinary land only.

### Uploaded sky media and Camera controls

The **Background** folder can upload one image or video and replace the procedural simulation sky. The source is fitted with **contain**: its complete aspect ratio stays visible, and the procedural sky fills any letterbox area. Selecting another file replaces the current upload rather than creating a playlist. Videos play inline, loop, and are always muted with zero volume; their audio is never connected to the simulation's sound system. Uploaded media is session-local and is not embedded in save files. **Use Procedural Sky** restores the original sky; starting a new simulation or resetting all settings also does so.

The **Camera** folder groups **Camera Shake** and **Motion Blur**. Motion Blur's **Multiplier** control runs from 0× to 12× (factory 1×); the old 100% setting is 1× and the old 350% setting is 3.5×. The opt-in shutter uses eight bounded taps with a 2× visual boost and does not feed previous frames back into the effect. Above 5×, the app displays: “excessive blur can cause heavy frame drops.”

### Real Time Cycle and Motion Blur

The Radiation folder has a **Real Time Cycle** toggle next to Day/Night Cycle. With it on, the simulation clock is synchronized to your real wall clock — date and time — so the sun tracks the actual sun for the chosen latitude year-round, including the seasonal declination, instead of being coupled to simulation iterations; **Accelerate Night** is ignored while it is on (a real night is a real night), and the clock display follows the real time. Turn it off to go back to the simulated cycle, which resumes from its own time base. The setting round-trips through save files (older saves get it off).

The Camera folder has **Motion Blur** (default off) and **Motion Blur Multiplier** (0–12×). It uses a velocity-based shutter for camera and fluid motion, gathering eight samples from the current frame along the measured flow. Camera and fluid motion are reprojected to the previous frame's world position, so zooming out or panning past the edge no longer drags stale pixels across the view; panning past the world border skips the shutter blend entirely. Previous-frame color is never fed back into the effect, so there is no recursive trail or extra motion-blur history texture. This is an approximation, not full per-object motion vectors or optical-flow reconstruction: lightning and other changes may ghost, and precipitation drawn after the post pass is not included. Still images are not blurred. Enabling it increases post-pass sampling cost and may reduce FPS. Existing percentage settings are migrated to the equivalent multiplier when an older save is loaded.

**Maximum frame rate** (default 60) is a pacing cap, not a resolution cap: the loop advances its deadline by whole intervals, so the requested rate is the rate you get on any display, including 75, 90, 100, 144 and 165 Hz panels (it previously rounded down to the nearest whole divisor of the refresh rate, e.g. 48 FPS on a 144 Hz screen). A hitch restarts the deadline instead of replaying missed frames, so there is no catch-up burst.

**Spatial Upscaling (67%)** is an opt-in Performance toggle: it renders the HDR scene at two thirds of the selected HDR scale in each dimension and reconstructs the full canvas with a bounded, contrast-adaptive sharpen — flat neighbourhoods (smooth gradients, clear sky) receive no sharpening at all, and only genuinely detailed neighbourhoods (lightning edges, cloud tops) are pushed, never past the local min/max so HDR cores cannot ring. It does not change the saved HDR scale. Fine detail may be lost, and it is not AI upscaling; zoomed-out lightning supersampling (opt-in **Zoomed-Out 2x HDR** toggle) takes priority when active. Actual performance depends on the device and scene.

## Clouds and precipitation
Simulating clouds and precipitation are the main objectives of this project.
All the equations relating to water phase change are simplified versions of the real ones, to improve performance and ease programming.
Precipitation is simulated using discrete particles but can be viualized as both partiles and smooth realistic looking curtains.

Weather stations estimate cloud cover from a batched sample of the liquid cloud-water column above each station, using a 21-cell-wide viewing cone (10 cells to either side). Cloud fraction uses the same optical-density relationship as the renderer, and solid terrain/building cells are excluded from the sky scan. Station cards have separate Weather and Rain pages; scroll up or down over a station to switch between them. Their cards stay a fixed screen size while zooming, but remain anchored to their simulation locations. The current temperature and rain rate are shown prominently without labels in adaptive high-contrast text. The station icon and regular weather readings are on the Weather page, while precipitation totals, duration, peak rate, and sky conditions are on the Rain page. A hover hint indicates the scroll interaction, and card text is clipped at the edges. Station labels sample the scene periodically and switch between light and dark text for contrast. The icon assets and license notice are in `resources/icons/weather`. Rain totals use liquid precipitation deposited at the surface within the station's existing 2.5 km sampling radius. A GPU-side accumulator retains deposition between station samples; the 0.2 mm tipping bucket reports rate over a simulation-time-based rolling window. Rain duration tracks intervals with at least 0.01 mm of deposited rain, while the rain icon requires a bucket tip. Totals retain sampled deposition. Deposition mass is model-calibrated rather than expressed in kilograms, so millimeter conversion uses the same calibration as soil-water accumulation.

## Lightning and tornadoes

Natural lightning uses the cloud-density precipitation trigger; the optional charge-separation and charge-particle systems have been removed. Artificial lightning and lightning rods remain available. Lightning feedback is sampled less often to reduce driver stalls; thunder, rod counts and camera shake may be delayed or may miss short-lived strikes at high simulation speeds.

The realistic channel is drawn from a fixed-resolution bolt tile, so zooming in magnifies it: the close-up path in the display shader restores the artwork's own edge and adds filament structure at a constant on-screen scale, which keeps the channel's silhouette identical at every zoom instead of letting it soften into a ribbon as it grows.

Tornado updraft forcing is bounded and vortices respect the horizontal-wrap setting at domain edges. Tornadoes remain an approximate 2D model, not a full 3D simulation.

Forming Cell:
![Screenshot (7)](https://user-images.githubusercontent.com/42830240/232745061-25c860c3-8c52-4704-86af-bcba13f74cd6.png)

Mature Cell 1:
![Screenshot (23)](https://user-images.githubusercontent.com/42830240/232744315-5207396b-57e4-4aaa-968a-e85cd9283f3d.png)
Mature Cell 1 with Precipitation Particles:
![Screenshot (26)](https://user-images.githubusercontent.com/42830240/232744406-ba1c7230-a8b2-492a-85bb-c1c57c1c8a81.png)


Mature Cell 2:
![Screenshot (10)](https://user-images.githubusercontent.com/42830240/232746561-341b867e-9fcd-4d34-b200-61c403695d5a.png)


Mature Cell 3 zoomed out:
![Screenshot (17)](https://user-images.githubusercontent.com/42830240/232746022-dcb4755a-219c-474e-8ae6-8a6ebfadbd0e.png)


Sunlight with realistic colors makes clouds and precipitation look real
![Screenshot (31)](https://user-images.githubusercontent.com/42830240/232749322-d4602f66-015e-4405-9da7-2e4969473c55.png)
![Screenshot (32)](https://user-images.githubusercontent.com/42830240/232749511-1e5c2010-e65a-44eb-bbfe-f9e9b87f5c10.png)



![Bui5](https://user-images.githubusercontent.com/42830240/160260713-32ffee8a-18a2-45bc-98be-b4396793b466.PNG)


## Limitations
Due to the two-dimensional nature of the simulation, it cannot simulate 3D vortices such as tornadoes, dust devils or hurricanes. It can only simulate linear storm systems.


# Example: low intensity cell analysis
Warm moist air is rising into the cloud on the right condensing water and releasing heat until it eventually rises well above the freezing level and forming ice (snow), realeasing even more heat. The snow grows until it descents down under the freezing level and melts into rain, absorbing heat and creating a downdraft. Below the cloud level some of the rain evaporates, absorbing even more heat and strengtening the downward motion. Near the surface the air spreads out sideways and in this case mostly to the right, creating a small low level cold front. This cold front pushes even more warm air up.
![Schermopname (92)_LI](https://user-images.githubusercontent.com/42830240/173361271-23383858-f0d3-485d-91b9-21e0d3c75211.jpg)
The dew points and cape are very low in this example, but it's just enough to form a nice stable cell.
![Naamloos](https://user-images.githubusercontent.com/42830240/173365013-cdea3b40-f470-4390-a8fa-b8d93025d893.png)

# The Code
The simulation is based on a simple fluid simulation topology.
All code was written by me (Niels Daemen) except for the libraries included

## Fluid Model
The fluid model consists of a 2 dimensional grid of cells. 
Each cell has the following properties:

<img width="1095" alt="image" src="https://github.com/niels747/2D-Weather-Sandbox/assets/42830240/f08e08e9-4d96-4d80-b890-1f213085668f">


These properties are not simply defined at the center of each cell, but using a so called staggered grid. the velocities are defined exactly on the border between cells. They are therefore exactly in between the centers of the cells, which is where the pressures are defined. In this way the velocities define the exact flow rate from one cell to its neighbor. This makes calculating new velocities and pressures very simple.

![image](https://github.com/niels747/2D-Weather-Sandbox/assets/42830240/107d58f9-359c-4507-b7a9-bb1019a60934)


### Iteration
One iteration or timestep consists of the following steps:
1.	Calculating pressure 
2.	Calculating velocities
3.	Advection
Every step is completed for each cell in the grid, before the next step is executed.



### Calculating pressure
Pressure can be imagined as being the amount of fluid that is in a cell.
The velocities can be imagined as a flow of fluid from a cell to a neighbouring cell. Therefore the change in pressure is equal to the net inflow to the cell this is also known as the divergence (or convergence) in the velocity vector field. To calculate the net inflow to the cell, the total outflow is simply subtracted from the total inflow. This is done for both x and y directions. 

<img width="460" alt="image" src="https://github.com/niels747/2D-Weather-Sandbox/assets/42830240/b2500548-5145-451f-b67b-84d2d8673811">

![image](https://github.com/niels747/2D-Weather-Sandbox/assets/42830240/83ea332f-c5c9-46de-8afb-5a0bf28c7b31)



### Calculating velocities

The change in the velocity trough a point is proportional to the pressure across it. This is basically just Newton's 2nd law (F = m * a) Pressure is force / area, and since the area of the cell is constant, the force (F) is simply the pressure gradient across the point. The mass (M) is also assumed to be constant as if the fluid has a constant density, this is not physically accurate. The acceleration (a) is then simply a function of the pressure gradient. Acceleration is simply the change in velocity / time, and because the timestep is constant all that remains is simply adding the pressure gradients to the velocities for both x and y axis:


<img width="566" alt="image" src="https://github.com/niels747/2D-Weather-Sandbox/assets/42830240/3c8714fc-8b32-4fa8-8591-3a07509001a7">




## Libraries

The simulation and visualization itself is entirely custom js and glsl written by me (Niels Daemen). The sounding graph, keyboard and mouse controls are also custom code. The simulation can run and be partly controlled without any libraries. I do however use the following libraries for part of the user interface and file compression:

DatGui: Used for the user interface because it's very easy to add more controllable variables. It is however getting a bit cluttered and other options should be evaluated. Building a custom interface is also an option.

Pako: Only used for data compression to reduce save file sizes. Size reduction can be 2-4 times depending on the state of the simulation. Not essential. Downside is that it takes longer to save and load files.
  
# How to run it locally and modify code
  1. Install VS code: https://code.visualstudio.com/
  2. Install VS Code extensions:
   * Live Server (required)
   * GLSL lint (recommended)
   * Clang-Format, requires installing CLANG/LLVM: https://github.com/llvm/llvm-project/releases/tag/llvmorg-16.0.0 (recommended)
  
  3. Clone project using GIT, or just download ZIP
  4. Open project folder in VS Code
  5. Open index.html
  6. Start live server (Go Live), automatically opens page in browser

## Installing as an app (PWA)
The sandbox is installable: open it from `http://` or `https://` (not `file://`) and use the browser's install action, or the **Install app** button that appears next to *Create new simulation* / *Load existing save* once the browser offers the prompt. Installed copies open in their own window at the shell's size and start without a network.

* `manifest.webmanifest` declares the name, standalone display, theme colours and the 192/512 icons (`any` and `maskable`). Icon sources live in `resources/icons/app`.
* `sw.js` precaches the app shell on install — HTML, JS, shader sources, fonts, weather icons and the small sprites — about 1.5 MB. The background image, ground texture and noise texture are fetched right after the worker activates, and the 17 MB of mp3 ambience plus thunder fills a separate media cache as it is played, so neither blocks the install or the first offline start.
* `pwa.js` registers the worker, checks for updates on load/tab focus/every 20 minutes and reloads once when a fresh shell takes control, and drives the install button. Everything is guarded, so browsers without service workers, and `file://` copies, behave exactly as before.

Cache keys are stored without their query strings, so freshness comes from `VERSION` in `sw.js`, not from the HTTP layer. **Bump `VERSION` together with the `?v=` cache busters in `index.html` and `app.js` and the `<meta name="app-version">` marker in `index.html` whenever a precached file changes** — `tests/check-pwa.js` fails if the busters drift, and a stale worker would otherwise keep serving the old shell.

The update flow is four pieces, all required — together they mean a redeployed build shows up within minutes instead of whenever the browser's navigation heuristics fire:

1. `pwa.js` calls `registration.update()` on load, whenever the tab becomes visible again, and every 20 minutes, so a new shell is detected promptly.
2. `sw.js` precaches the new shell at install time, skips waiting, purges the previous shell cache and claims open clients.
3. `pwa.js` reloads the page once a new worker takes control (`controllerchange`) — unless a simulation is running, in which case the fresh shell is picked up on the next launch and app.js's build check still guards the start path.
4. Navigations are served from the cache only when the cached document's `<meta name="app-version">` matches the worker's `VERSION`, so a stale document never pairs with a new worker (the first `?v=` buster is only a fallback for documents cached before the marker existed).

Checks (all plain Node, no browser needed):

```text
node tests/check-pwa.js        # manifest, icons, tags, precache completeness + weight
node tests/check-sw-offline.js # runs sw.js against a fake cache and network
node tests/check-shaders.js    # glslangValidator on every shader
node tests/check-lightning-occlusion.js # no lightning light over solid terrain foregrounds; the rod glow stays
node tests/check-trees.js        # 2x taller trees, vegetation-scaled rooted sprite, Int8 vegetation channel, lightning ignite/explode contract, tree-side lightning scan gated to near-surface rows
node tests/check-lightning-rods.js
node tests/check-shared-bilerp.js # shared wall-aware sampling
node tests/gpu-shared-bilerp.js # old/new interpolation parity at wall edges and seams
node tests/check-auto-simulation-throughput.js # refresh-aware simulation iteration controller
node tests/check-precipitation-fastpaths.js # precipitation and old-strike work guards
node tests/gpu-precipitation-fastpaths.js # pre/post particle and feedback parity
node tests/gpu-lightning-expiry-fastpath.js # strike lifetime guard parity
node tests/gpu-cloud-curve.js # curved cloud channels and analytic texture gradients
node tests/check-rod-sorted-lookup.js # uncapped rod table and wrapped lookup
node tests/gpu-lightning-culling-parity.js # generated-artwork visual parity for lightning fast paths
node tests/check-lightning-bolt.js # the channel's shape, drawn and measured
node tests/check-lightning-strikes.js # how often lightning may strike, and when
node tests/check-lightning-closeup-detail.js # worker detail pass: jitter, spurs and slit fill keep the trunk whole
node tests/gpu-lightning-bloom-saturation.js # raw upstream strike bloom, including onset and no-coverage fallback
node tests/check-lightning-upstream-parity.js # strike parity, onset fallback, post composite and uniform wiring
node tests/check-external-cg.js # positive external CG far clear-air targeting, 200000 brightness, smooth fade, single-stroke timing, and arc geometry
node tests/gpu-external-arc-continuity.js # positive CG draws one unbroken channel at every origin offset
node tests/check-wheel-zoom.js # wheel zoom keeps every notch while frames are slow
node tests/check-cloud-to-cloud.js # reworked organic cubic/fractal CC targeting & polarity (-CC vs +CC)
node tests/check-positive-ic.js # positive intra-cloud (+IC) anvil flash triggering, brightness, and rod isolation
node tests/check-artificial-super-rod.js # rod/trigger integration for both masts, and the crawler/GC shader structure
node tests/check-super-rod-upward.js # upward GC initiation from a super rod and its lifetime/render integration
node tests/check-artificial-variant.js # artificial lightning variant picker: options, uniforms and slot-manager dispatch
node tests/check-precipitation-tool.js # Precipitation paint tool: rain/snow into air and the droplet spawn path
node tests/check-super-sharp-detail.js # 2x pixel ratio toggle, warning confirmation, and CSS/backing coordinate alignment
node tests/check-display-aspect.js # canvas_aspect / CSS box alignment, resize resync, and plant-system removal
node tests/check-memory.js     # the graphics-memory bill, recounted from the source
node tests/check-stock-controls.js # control panel revert: stock dat.gui, no fork redesign injection
node tests/check-hyperbolt.js  # hyperbolt positive CG: 720,000 K, half-rarity nested roll, 0.3 s lifetime, intensity-90 shake
node tests/check-super-lake.js # super lake tool, wall type, 10x evaporation/heat, deeper water colours
node tests/check-super-land.js # super land tool, wall type, 10x sun, IR/moisture/evaporation multipliers, fire rules
node tests/gpu-super-land.js # GPU: super land absorbs 10x land's sun on the real boundary shader
node tests/check-async-variants.js # lag fixes: non-blocking variant compiles, layout-safe fallback, load-time variants, fenced tornado and placement reads (one column-read poll timer, flushed fences)
node tests/check-realistic-variant-keys.js # realistic display keys: urban/runway/vector flags are not keys; 48 queued keys, 8 structural layouts built at load
node tests/check-tool-drag-and-strike-spikes.js # round 8: GPU downloads only on a drained queue (starvation-guarded), no native drag/selection on the canvas, pointer coalescing, no bloom pyramid for a merely selected tool
node tests/check-lightning-strike-hitches.js # round 9: one post-processing program (no strike-time compile), held lightning coverage state, loader drains display variants, per-strike frame accounting
node tests/check-frame-drops-and-zoom-detail.js # round 10: cap jitter allowance, no cap at or above the display rate, idle-time readout, close-up channel reconstruction that is fixed to the artwork
node tests/check-bloom-frame-state.js # round 12: the gated bright pass clears every frame and is never scissored; bloom is only composited from a blurred pyramid; bloomGate reporting
node tests/check-lightning-glow-latency.js # round 13: the two expensive-pass query answers are collected on a drained queue, and a finished bloom pyramid is reused for a bounded number of frames
node tests/check-bloom-follows-render-scale.js # round 14: the bloom pyramid follows the smaller of Bloom Quality and the HDR target in use
node tests/check-thunder-never-decodes-on-strike.js # round 14: a strike plays from the decoded pool and never starts an mp3 decode
node tests/check-gpu-frame-budget.js # rounds 15/18: whole-frame budget plus strike-only CPU/GPU timing, with active strikes prioritized
node tests/check-lightning-active-slot-budget.js # round 19: limit full-screen strike scans to the highest live slot
node tests/check-gpu-command-counters.js # round 15: opt-in per-frame draw / framebuffer-switch / program-switch / download counts
node tests/check-lightning-strike-tail.js # round 16: remove three redundant post-strike coverage frames without changing live-strike bloom cadence
node tests/check-lightning-narrow-artwork.js # round 19: retain Niels747's exact original 9 px lightning channel
node tests/check-lightning-active-slot-budget.js # round 19: stop per-pixel strike scans at the highest active slot
node tests/check-realtime-cycle-motion-blur.js # Real Time Cycle sun pacing and the post-pass motion blur shutter integral
node tests/check-lightning-scale.js   # lightning variant sizes: resolution / sim-height invariance
node tests/check-cc-jaggedness.js     # CC-family fractal jag on all lightning channels, amplitude bounds
node tests/check-lightning-variant-jaggedness.js # jaggedness by type and polarity: ends fixed, channel whole
node tests/check-lightning-variant-looks.js # colour and glow strength by type and polarity, and their path to bloom
node tests/check-lightning-physics.js # blackbody Kelvin arc colours, per-variant lifetimes, branch budgets, TLE rework, drag-based fall physics
node tests/check-frame-loop-waste.js # 0 DOM writes on a steady frame (labels/legend/tooltip), recycled camera-shake offsets, coalesced resize reallocation, allocation-free ambient-sound sums, snapshot-free variant pump, frame-drop accounting
```

`tests/check-lightning-strikes.js` runs the slot manager - the six slots a strike
can own, and the rule that a new strike may only start when one is idle - against
the real intensity curve. A slot is booked for exactly as long as its own strike
can be seen; booking it for the longest strike there can be instead (which is what
it used to do) meant every flash held a slot for three or four times its own
length, and a storm could only manage a strike every ~28 iterations.

Two things decide how long a lightning event takes to show up, and both are
pinned down there. The slot: a storm in a cold cloud asks for a strike on almost
every iteration, so the slots are the rate, and an attempt that finds all of them
busy is dropped - which is why a flash could arrive at a moment nothing in the
cloud asked for. Six slots instead of four shorten that wait. The curve: both IC
and CG strikes ignite immediately at peak brightness on the trigger iteration
(`T0 = Tin` with no 5-iteration fixed leader latency or `lightningTime > 1.0`
gate), and slot bookings drop the extra leader unit so slots recycle faster.
Measured with that suite's own model: the worst gap between strikes in a
saturated storm falls from 27 to 22 iterations.

`tests/check-lightning-bolt.js` is the one that does not just read source: it
loads `lightningGenerator.js` with a stubbed 2D canvas (`tests/ic-canvas-stub.js`)
and renders the real artwork, then measures what was drawn - the width of the
channel, where it starts and ends, how far it wanders, and that it forks. If you
touch the artwork, that is the suite to run.

`tests/check-sw-offline.js` executes the real worker in a scripted environment: it must precache every shell file, purge the previous version's cache, warm the large art, answer navigations and versioned asset requests from cache with the network switched off, and leave cross-origin, non-GET, range and `.zip` requests untouched.

## Deploying a GitHub Pages copy

This project is a static site and can be deployed directly from GitHub Pages. The workflow in `.github/workflows/pages.yml` publishes the repository root whenever code is pushed to `main` or `master`, and can also be started manually from the repository's Actions tab.

For `zaioiemeerkat-commits/2dweathersimoptimized`, push this project to that repository. The deployment workflow enables GitHub Pages and publishes the repository root. After the workflow succeeds, the site will be available at:

https://zaioiemeerkat-commits.github.io/2dweathersimoptimized/

The site name and simulation performance defaults are unchanged. GitHub Pages only hosts the files; it does not change the browser, GPU, or simulation workload.

### Search discovery

The GitHub Pages site has a canonical URL, indexable descriptive content and a sitemap at `https://seamless45-cpu.github.io/2dweathersandboxv3/sitemap.xml`. Search engines decide whether and when to index the site; the sitemap can be submitted in Google Search Console or Bing Webmaster Tools after verifying the site.

`robots.txt` is included for deployments at a domain root. On GitHub Pages project sites, crawlers look for `https://seamless45-cpu.github.io/robots.txt`, not the copy under `/2dweathersandboxv3/`. To advertise this sitemap via robots on GitHub Pages, the owner must place its `Sitemap:` line in the host-root robots file (typically published by the `seamless45-cpu.github.io` site); this project cannot publish that file at the host root. Submitting the sitemap directly does not require that change.

### Interface theme and sounds

The interface is the **niels747 upstream interface** this fork descends from —
the Windows-7/Aero chrome and the later flat layer are both gone. One scrolling
page: a fixed translucent dark nav with the original four icon links (GitHub,
Patreon, YouTube, Discord), a sounding picker at the top, resolution sliders
with their warnings, a **Create New Simulation** button, a **Load Save File**
row, example saves, tips, controls and support — Arial, translucent white
panels (`rgba(255, 255, 255, 0.1)`) with 12 px radii and real shadows, `fadeIn`
and 0.3 s transitions, and the upstream `#007bff` primary button. No Windows
chrome of any kind remains: no taskbar, no Start orb, no caption bars, no
reopen chip. The pre-simulation page is upstream's single-page layout (there is
no intermediate “choice → settings” step); the fork's extras are folded into
the same visual family: the GPU performance estimate panel, the Install App
button (hidden until the browser offers it), the extended tool notes, the
legend scales (reflectivity/CAPE — functional data graphics, kept) and the
weather-station overlay UI. The loading screen is now the **upstream
niels747 original** verbatim: a full-width gray strip pinned 400 px down the
page with a green fill that shows the percentage on the strip itself and a
black caption underneath carrying the current task — it dismisses the intro
page up front and paints the body black while it runs. No panel, blur, glow
or window chrome of any kind.

The simulation clock is styled as the upstream niels747 **fixed top nav** is —
the translucent dark bar (`rgba(0, 0, 0, 0.13)`) with a 10 px backdrop blur and a
soft dark shadow, white Arial text, `fadeIn` on entrance — not a HUD chip and no
radius, matching the nav itself. The remaining in-simulation chrome (legend, hover tooltips,
display-mode toast) stays translucent **dark** chips
(`rgba(0, 0, 0, 0.45)` + blur), dark enough to read against bright cloud tops.
The
control panel is **stock dat.gui** (the upstream original look, without any
re-skin) in the top-right corner; its built-in close button collapses the rows
as usual and the **H** key toggles the panel, both exactly as upstream behaves;
the panel's z-index is pinned above every in-sim overlay. The interface
intentionally ships **no UI sounds at all** (like upstream) — only the
simulation's own ambience, thunder, engine and Fireworks sounds (following the
**Sound** setting) remain audible. Fireworks launch and burst cues are synthesized
locally without fetching audio assets. The airplane's engine is a real recorded
rocket-engine loop (CC0), pitched and filtered by N1 and camera distance and
cached by the service worker on first play.

One honest trade-off, made deliberately on the niels747 brief: this interface
restores `backdrop-filter`, real shadows and small transitions that the flat
layer had removed for paint cost, so the pre-simulation page composites more
than the flat build did. The simulation canvas itself is unchanged; no
frame-rate claim is made without a device run — `?gpuProfile=1` remains the
arbiter.

### What the realistic pass spends, and what was removed

With default settings the per-frame workload is dominated by (1) the full-screen
realistic display pass at the selected HDR scale, (2) the simulation iterations
per frame (auto-adjusted toward the Auto FPS Target), (3) the full-pyramid
ambient-light blur, and (4) bloom at its selected scale. Two pure-waste fixes
removed cost without changing the picture: a quiet-sky guard means the display
pass no longer scans all six lightning slots per pixel when no strike is
animating (a 1x1 flag written by the tiny render-state pass gates both the
per-pixel slot scan and the lightning-rod glow loop), and the wall lookup for
the scene uses the same four taps the wall-aware bilinear already fetches
instead of a fifth tap. Neither change is visible; both scale with pixel count.
The 100% HDR/bloom default and the simulation
iteration count are intentional, adjustable settings rather than waste:
The HDR Render Scale and Bloom Quality controls exist for weaker GPUs.

### Expensive effects and heavy calculations — full inventory

`docs/expensive-effects.md` catalogs every render pass and heavy calculation in
the app (per-iteration simulation cost and its `IterPerFrame` multiplier, the
HDR scene pass, the bloom pyramid, FXAA/TAA/motion-blur's true tap counts, the
ambient-light pyramid, readbacks, the 2500×5000 bolt-artwork worker, CPU-side
canvases), with which knob reduces each and in what order of value.

### Frame-loop cleanup: layout, DOM writes and readbacks

The frame loop was audited for costs that do not belong in it (all fixed; no
rendering or physics behaviour changed):

- **Fullscreen sync ran every frame.** `syncFullscreenControl()` rewrote the
  dat.gui fullscreen checkbox every frame (`updateDisplay()`) and re-armed the
  resize pass, whose `syncCanvasAspect()` called `invalidateCanvasDisplayRectCache()`
  — throwing away the cached canvas display rectangle 60 times a second, so
  every subsequent rect read in the frame forced a browser layout flush. The
  check now returns immediately unless the fullscreen state actually flipped;
  `fullscreenchange` events already drive the real transitions.
- **Sounding graph (Show Sounding Graph) issued three synchronous `gl.readPixels`
  per frame** and allocated three typed arrays per frame. It now repaints at
  5 Hz and reuses its snapshot arrays (repaint is forced on toggle and resize).
- **Droplet follow (X key) could issue a blocking `gl.getBufferSubData` on the
  transform-feedback buffer while the simulation queue was busy.** Tracking now
  requests one vertex at 10 Hz, copies that vertex to a reusable staging buffer
  on the GPU, and downloads it after its fence through the existing deferred-download
  gate (including its bounded starvation fallback). If staging or synchronization is
  unavailable, the original synchronous read remains the fallback. The canvas and 2D
  context remain cached. The one-off X-key scan used to choose a droplet is still
  synchronous, but it is not a recurring frame cost.
- **Repeated uniform lookups and precipitation initialization allocated driver
  and JavaScript work unnecessarily.** Frame-loop and GUI uniform setters now
  use the existing per-program location cache, and both precipitation ping-pong
  buffers reuse one typed-array initialization instead of converting the input
  twice.
- **Weather-station markers rewrote `style.left`/`top` and the marker label
  colour every frame** even when nothing moved; they are written only when the
  values change (the contrast colour itself was already fence-polled and
  cached).
- **The CAPE hover tooltip rebuilt its `innerHTML` on every 150 ms refresh**
  regardless of whether the rounded values changed; it now rebuilds only on a
  value change (same for its left/top).

Unchanged on purpose: the clock HUD text is already cheap-key gated, the canvas
display-rect cache invalidates only on resize/scroll/fullscreen, station
readback and the ambient-audio wall readback are already fence-pooled, and
`chart.update()` runs only for the visible station chart. Shader-side cost is
unchanged — that is GPU work, not waste; use the profiling modes below to
investigate it on real hardware (software-rasterizer timings such as headless
SwiftShader are not representative).

### Investigating lag on a device

Before anything else, check whether the browser is drawing on the CPU. The app
detects software WebGL rasterisers (SwiftShader / llvmpipe) at startup: it logs
a console warning and shows a dismissible on-screen banner naming the renderer,
because CPU rendering lags identically on every device, flagships included, and
no graphics setting can fix it. If it fires, enable hardware acceleration in the
browser (Chrome/Edge: Settings → System → "Use graphics acceleration when
available", confirm under `chrome://gpu`; Firefox: about:preferences → Performance
→ hardware acceleration, confirm the Graphics section of `about:support`). The
detection is non-blocking — the app always starts — and never changes settings.

For an investigation of lightning-related lag specifically, open the same page
with `?gpuProfile=scene`. This mode samples the actual scene GPU pass every four
eligible frames instead of rotating through fifteen stages; it does not skip or
change rendering. In the same saved scene and orientation, capture one report
without active strikes, then reload that save and capture another while producing
continuous overlapping strikes. Run each long enough to obtain at least ten scene
samples if possible. Tap **Performance report** to copy each. The report records
actual HDR target size and quality effects, plus CPU durations for lightning
readback requests, polls, and sound. No data is uploaded automatically. Compare
scene GPU medians and frame intervals, but do not sum sparse maxima or infer GPU
work from CPU submission times. This can establish whether scene cost grows with
strikes; it cannot by itself isolate a particular operation inside that shader.

To measure the rest of an unpaused frame, `?gpuProfile=simulation` focuses the
GPU timer on the full simulation-iteration batch (all iterations, fluid,
precipitation and lightning slot draws). It can include GPU idle gaps caused by
CPU submission/readback inside the batch, so it is a batch elapsed time, not a
sum of individual kernel costs. CPU sections separately time precipitation
readback and lightning fence polling, completed-snapshot handling and buffer
download. The diagnostics do not alter the scene, simulation settings or the
readback behavior. The regular `?gpuProfile=1` mode still reports individual
GPU stages and can be used to narrow an expensive batch further.

For an opt-in diagnostic session, add `?gpuProfile=1` to the page URL, run a
representative scene for at least 30 seconds (longer at low FPS), then tap
**Performance report** and copy the displayed text. The same report is available
as `weatherPerformanceReport()` in the browser console. Profiling does not change
saved settings or upload the report. It samples at most one GPU timer query every
four frames and collects CPU
submission times without waiting for the GPU. A `null` result means that stage
was not sampled (for example, the simulation is paused or the option is off).
Some browsers disable WebGL timer queries; the report says whether they are
supported. GPU numbers are milliseconds per draw, except bloom and ambient blur,
which cover their full chains. Post includes the extra motion-blur capture pass
when enabled. The first seven simulation values and precipitation
are **per iteration**, so compare them with the reported iterations per frame.
The frame interval reports time between frame submissions (including scheduling);
the CPU frame value is JavaScript submission time, not GPU time or frame interval;
CPU section maxima can reveal occasional readback stalls. The opaque clock HUD
uses fixed light text and no longer samples the GPU for contrast. Weather-station
contrast still reports fence polling, layout, read enqueue and buffer download
separately, helping distinguish a GPU readback stall from a browser layout stall. Samples are a bounded,
sparse snapshot, not a complete trace, and cannot identify every possible cause.

Workloads to investigate include: multiple full-grid simulation passes per
iteration; transform-feedback precipitation; the realistic scene's cloud and
active-lightning shading; ambient-light and bloom blur chains; post-processing;
and optional soundings, stations, manual-lightning acknowledgements and other
readbacks. The formerly-automatic zoomed-out 2x HDR target (four times as many
scene pixels, retained for lightning detail) is now an opt-in Performance
toggle, off by default, after it was shown to cause severe zoomed-out lag;
wide-spaced weather stations can still require a large cloud-column readback.
Hardware, canvas size, simulation resolution, weather and settings affect which
one dominates; software-renderer timings do not establish device performance.
The profiler reports current dimensions and relevant options to aid comparison.

The velocity and pressure steps do not modify terrain. Their redundant wall
texture copies are omitted: boundary and advection alone ping-pong wall state,
and saves, measurements, audio and collision read the latest advection output.
This avoids two full-grid integer render-target writes per simulation iteration
without reducing resolution or changing simulation settings. Performance varies
by GPU and workload; this does not guarantee that rendering is no longer the
bottleneck.
The lighting pass also skips the fire-colour conversion when smoke produces
exactly zero fire light; smoky and burning cells retain the same calculation.

The tree-strike lightning scan in the boundary pass used to run for every grid cell on every simulation iteration — six slots times two texture reads each, roughly 7 million reads per iteration at the default 2000 × 300, almost all of them for cells that can never be struck. It now runs only for the three cell rows that can be affected (the ground row and the two foliage rows), the same numbers at a fraction of the reads. This does not change what ignites or explodes; it only stops paying for cells that cannot.

About the quality controls and heavy frames: HDR Render Scale and Bloom Quality scale only the HDR and bloom rendering — the display side of the frame. Whether the frame is actually simulation-bound or display-bound is machine-dependent. At the default 2000 × 300 the simulation can be the dominant cost: roughly seven full-grid passes per iteration, times however many iterations the frame runs. But the display side is full-canvas floating-point work independent of the simulation resolution — a sky pass, the realistic scene pass into an FP16 HDR target, a bloom pyramid (a bright pass plus ~20 half-resolution or larger FP16 draw calls at the full-quality setting) and a final post pass — and on weaker or shared-memory GPUs that canvas-side work can dominate, in which case lowering the simulation resolution barely moves the frame time. The reliable way to tell which case you are in is the built-in profiler: open the app with `?gpuProfile=1` (a “Performance report” button appears bottom-right) or run `weatherPerformanceReport()` in the console, and read the per-stage GPU timings it reports (sky / scene / bloom / post / simulation). If `bloom` + `scene` + `post` are large regardless of the resolution sliders, the honest lever on a weak machine is the HDR Render Scale / Bloom Quality sliders in the Performance folder (saved settings always win; the factory default remains full quality); if `simulation batch` dominates, the resolution sliders, Iterations Per Frame and the Auto FPS Target are the levers. None of these changes guarantees a particular frame rate, and real-device measurements remain unverified.

A measured example, from a real phone (portrait, 360×769 canvas, 400×300 simulation at the auto-throttled floor of 1 iteration per frame, factory Full Quality, no zoom supersample / upscaling / Super Sharp / FXAA / TAA / motion blur): frame interval median 18.0 ms (≈55 FPS) with 256 ms spikes, CPU frame median 3.3 ms, and GPU stage medians scene 30.4 ms, post 5.0 ms, ambient blur 2.8 ms, bloom 1.9 ms, sky 0.9 ms, simulation ≈ 10.3 ms. Display-bound, not simulation-bound — lowering the simulation resolution further would not help that frame. The actionable levers on that device, in order: HDR Render Scale 100% → 75% (scene pixels ×0.56) or 50% (×0.25), Bloom Quality lower (50% covers the pyramid) or Bloom Effects off, then optionally Auto FPS Target 60. Spatial Upscaling 67% shrinks the scene source to ×0.44 but multiplies the post pass's source-mapped taps by five per pixel — on a phone that may eat the saving, so judge it by an on-device A/B, not by assumption. The 74 ms worst-case `lightning buffer download` (fence already signalled, the stall is inside the driver call) tracked the 256 ms frame spikes. Since build 2026-12-20.50 it no longer lands on a busy frame: `gpuDownloadsDeferred()` samples the fence list at the top of `draw()` and every periodic readback defers its download until the GPU queue has drained (with a four-frame starvation guard, so a device that is permanently a frame behind keeps its thunder, shake and rod captures). The readback cadence is unchanged; `gpuDownloads` in the report shows whether the gate was deferring. Dragging a tool no longer starts a browser-native selection or drag on the canvas, and pointer moves are coalesced to one update per frame. Full per-stage numbers, honesty caveats and the exact lever math live in `docs/expensive-effects.md` (“Update 2026-12-13 — measured profile”). Since build 2026-12-20.52 the frame cap no longer declines frames it could render (its arrival allowance scales with the cap interval) and is bypassed entirely when the target is at or above the measured display rate — a 60 cap on a 60 Hz panel was only ever a second clock that dropped ticks — the 1 Hz performance readout runs in idle time instead of between two frames, and `frameCapGate` in the report separates cap skips from the GPU window's. The realistic lightning channel uses the original Niels747 artwork directly at every zoom; no magnification-only sharpening or filament reconstruction changes its channel profile.

Per-frame overhead outside the GPU passes has been cut as well: the wall clock
no longer forces layout or DOM writes when its visible text has not changed, the
per-second FPS log to the console is gone, mousemove handlers use a cached canvas
rect instead of `getBoundingClientRect()`, and weather-station cards repaint at
10 Hz rather than every frame (interactive changes repaint immediately). The
weather-station sampler no longer stalls the frame with synchronous
`gl.readPixels` calls: each sample is issued into pack buffers behind a fence and
harvested once the fence signals (see the comment in `app.js`), with an automatic
synchronous fallback if pack buffers cannot be allocated. A `station readback
poll` is included in the opt-in profile report. These changes remove CPU-side
jitter; the GPU workload is unchanged.

Lightning rendering computes each slot's lifetime, flicker, intensity and
variant-specific curves once in a small GPU state pass, rather than repeating
those calculations for every scene pixel. The simulation slot data, channel
artwork, coverage and bloom path are unchanged. Manual strike acknowledgements
use a fenced GPU snapshot, keeping clicks queued until the slot result arrives
instead of synchronously reading back at the instant of the strike.

# Since May 2022:
- [x] Add controls for global drying and heating/cooling
- [x] Prevent whole width brush without tool
- [x] Add fire
- [x] Add smoke
- [x] Add variable moisture dissipation/removal to options
- [x] Fix GUI digits
- [x] Make vegitation amount (greenness) fixed
- [x] Make land evaporation proportional to amount of vegitation
- [x] Improve surface visualization
- [x] Add tree / vegetation textures
- [x] Make dust blow up with wind in areas without vegetation
- [x] Make fire spread and burn out, only in areas with vegetation
- [x] Improve fire visualization
- [x] Fix slope(green triangle) being lit up by fire
- [x] Snowy trees
- [x] Fix sounding aspect ratio
- [x] Extend sounding scale to 50°C
- [X] Add wind tool: move air by dragging

# December 18, 2022 Release:
- [x] Improve Lake/Sea editing
- [x] Improve sky visuals
- [x] Improve lighting and surface visuals
- [x] Make vertical resolution configurable from 100 to 300 cells
- [x] Don't show grass underwater
- [x] Fix snow landing underwater bug
- [x] Fix fire buring on water bug
- [x] Improve fire spreading system
- [x] Fix snow albedo
- [x] Scale tree height with vertical resolution
- [x] Add vector field velocity indicator
- [x] Make trees wave with the wind
- [x] Make behaviour of IR radiation scale with vertical resolution to fix unrealistic behavior at resolutions lower than 300

# In Between changes:
- [x] Improve droplet display
- [x] Lock vertical brush position when drawing lake / sea
- [x] Add Touch Screen Input for using tools
- [x] Add wind speed gauge to sounding display
- [x] Add Touch Screen Input for changing view
- [x] Add different colors for droplet display
- [x] Add weather stations showing current conditions
- [x] Add hail formation
- [x] Apply wind tool only horizontally in whole width mode
- [X] Smooth Camera Controls

# Juli 21, 2023 (500 Subsriber Special) Release:
- [x] Add Option to quickly reload simulation from save file
- [x] Optional Smooth Camera Controls with adjustable speed
- [x] Optional Horizontal View wrapping
- [x] Make simulation height adjustable from 5000m to 15000m
- [x] Make vertical resolution adjustable from 100 to 500
- [x] Save Weather Stations to Save File
- [x] Add option to turn off precipitation
- [x] Improve longwave (IR) simulation
- [x] Add Clock

# Changes since Juli 21
- [x] Adjustable water temperature
- [x] Show water temperature in sounding graph
- [x] Improve fire
- [x] Add plane flying mode. Experience the turbulent clouds by flying a realistic plane trough the clouds at realistic scale and speed!
- [x] Add urban surface type with building textures
- [x] Improve precipitation spawning system
- [x] Add lightning effect
- [x] Make soil and vegetation color change with soil moisture
- [x] Add dynamic vegetation option. Vegetation will grow when soil is wet, and die if to dry
- [x] Make soil and vegetation color change with soil moisture
- [x] Make weather stations show history in plots
- [x] Improve realistic hail formation and improve precipitation in general
- [x] Add ambient lighting
- [x] Make heating of sloped surfaces accurate
- [x] Display Solar and IR power in weather stations

# November 19, 2026:
- [x] Black screen after a successful load: texImage2D beyond MAX_TEXTURE_SIZE fails silently, and the 150% default HDR target is over that limit on some GPUs (e.g. Intel iGPUs at 4096) - the composite then rendered nothing with no message anywhere. createHdrFBO/createBloomFBOs now verify framebuffer completeness: the HDR target steps down a scale ladder (150% -> 200% -> 100% -> 85% -> ...; the ladder includes 1.5x), the bloom pyramid keeps the previous one, bloom is turned off only when no pyramid ever worked, and an exception with a visible alert is thrown only when no HDR target can exist at all; a resize that cannot recreate the target keeps the previous one. The draw loop also re-queues its next frame before doing any work and traps per-frame exceptions, so an exception inside one frame can never stop the loop - 120 consecutive failures show a visible 'stopped rendering' overlay with a reload button instead of a black tab. New tests/check-render-resilience.js (11 checks) pins the guards; tests/check-startup.js gained phase E (oversized HDR demotes instead of blacking out) and the stub now models FRAMEBUFFER_COMPLETE correctly
- [x] Lightning ultra-resolution without lagging: HDR render scale can now exceed 100% - '150%' is the new default (Extreme preset included) and '200%' is selectable in the Performance folder next to the other render scales; thin sub-pixel channels get more than one render-target sample per pixel, bloom stays at its own scale, and the LINEAR downsample in the post pass is an exact 2x2 box at 200%. Post-pass taps (neighbourhood clamp, FXAA) step by the HDR source texel instead of the canvas pixel; the TAA/motion-blur history texture (canvas-sized RGB8) is now allocated lazily; the post pass no longer clears the canvas behind its fullscreen draw. Hyperbolt camera shake raised 5x in both intensity (0.090 -> 0.450 of view height) and duration (2.5 s -> 12.5 s, decay 2.2 -> 0.44 to keep the same envelope); new Display-folder **Camera Shake** checkbox (default on) suppresses superbolt/hyperbolt shake entirely and forgets any pending shake. New tests/check-hdr-supersample.js (11 checks) pins the scale map, default, preset, dropdown, output texel contract, lazy history and the cleared canvas
- [x] Lightning sub-pixel coverage made continuous: every procedural fork/branch core (ccEvalBranch, all ten call sites) and the cloud-to-cloud main-channel core now integrate coverage over the render-target pixel with a 0.75-pixel Gaussian (channelGlow idiom, energy-normalised) instead of a fixed world-space edge that snapped sub-pixel channels to empty-or-full. Footprints come from the captured screenTexDx/Dy, so the filtering follows HDR render scale and zoom exactly; no extra pass, no resolution increase - frame cost is unchanged. tests/check-lightning-antialias.js pins the shader formula, all ten call-site footprints, numeric energy conservation (integral == bw*sqrt(pi) at every zoom), a real transition band (no 0-to-full snap) and dash-free sub-pixel shading
- [x] v2026-11-16.52's shader-retry constant was declared inside mainScript, below the hoisted loadSourceFile() that reads it — every simulation start aborted with "Cannot access 'LOAD_RETRY_DELAYS_MS' before initialization". Moved to module scope, and added tests/check-startup.js, which executes the real app.js in a sandboxed VM (stubbed DOM, WebGL2 context, network serving this checkout, fake AudioContext) and drives loadData() through the happy path, a flaky shader (retried, startup completes), a fatally failing shader (alert naming the file), and a fatally failing image (alert naming the image). It reproduces the 16.52 bug on the old build and passes on the fixed one
- [x] "Sometimes crashes on load": shader, include and image loads now get three attempts with a growing pause (a flaky fetch or a service worker 504 used to abort the start with an alert naming whichever file was unlucky, and a failed image started the sim with zero-filled textures and no message); the sim now awaits the texture uploads instead of loading them in the background; loadData is a single-flight entry point (double Start clicks used to run two mainScript() in parallel and double the GPU request); and before starting, the page asks the service worker which build it serves - a tab open across a deploy was pairing old code with the new shaders, and it now offers a reload instead of a crash on load; the worker also refuses to serve a cached index.html whose buster does not match its own VERSION
- [x] Motion blur reworked again: velocity-aware (the fluid velocity field is sampled per pixel and subtracted from the camera path), 12 raised-cosine taps, five-tap neighbourhood-clamped history, edge coverage fade, no ghost drag
- [x] Every lightning variant now has a Kelvin temperature driving its arc colour (Planckian, Tanner Helland) and a per-variant lifetime (time-stretched train shared with the slot manager): ordinary CG / IC / +IC / CC / +CC / GC / crawler / external positive; superbolt and hyperbolt keep their fictional hues
- [x] Branch counts are seeded per strike and differ by variant (CG 1-3, external positives by class, IC/+IC 0-2, -CC vs +CC, GC 3-5)
- [x] Red sprites (carrot head + 5-8 seeded tendrils + NT+ cap, stepped onset), blue jets (climbing V-fan + starter flash, ~40 km cap) and elves (thin expanding 1/r-dimmed ring) reworked on the physical picture
- [x] Precipitation falls at drag-limited terminal velocity (Clift-Gauvin sphere, exponential atmosphere, 65 mg mass unit); Fall Speed slider is now a 0.4-2.0 multiplier
- [x] All lightning channels (CG bolt, external positive CG incl. superbolt / hyperbolt, IC / +IC networks, GC leader, anvil crawler) now bend with the CC channel's fractal triangular-wave family; bounded amplitudes so no channel breaks into noise; bolt and network artwork untouched - the bend lives in how they are sampled
- [x] Reworked motion blur: shutter integral along the reprojected camera motion vector (8 taps, zoom- and shake-aware reprojection, static camera untouched); no longer a static cross-blur, no longer killed by camera moves
- [x] Fixed lightning variant scale-invariance: every world-unit constant re-expressed via lightningHeightScale() so IC/+IC networks, external CG jags, CC branches and strike lobes keep their kilometre size when horizontal/vertical resolution or simulation height change
- [x] Hyperbolt positive lightning: superbolt-class (meta.w integer 2), 720,000 K deeper blue, 30x superbolt brightness, 0.3 s lifetime, camera shake intensity 90 for 2.5 s, nested halved roll under the 7.2% external positive CG superbolt gate (~3.6%), 2.5x thunder, selectable as Artificial Lightning variant index 12; 80 TW / 120 GA nominal figures are fiction and not modelled
- [x] Super lake brush tool (WALLTYPE_SUPER_LAKE = 7, inputType 24): lake behaviour everywhere with a 10x waterEvaporation and 10x waterHeatExchangeRate for the air above, 10x entire heat budget for the body (air exchange, evaporative cooling, sun, IR), deeper rendered water colour; generated lakes unchanged; stations and save files compatible
- [x] Real Time Cycle toggle in the Radiation folder: sun advances at wall-clock speed, Accelerate Night ignored, old saves default off
- [x] Motion Blur toggle + 0-350 % strength slider in the Performance folder: post-pass long-exposure feedback (5-tap cross-blurred previous frame mixed back in after TAA and FXAA), history invalidated on view/display change and in setup mode, shares the canvas-history copy with TAA
- [x] Lightning no longer shows through opaque terrain foregrounds - wall faces and below-simulation pixels never accumulate the flash; the 45° slope triangles, urban and industrial silhouettes, and the tree/snow canopy clear what the air behind them accumulated; the rod's own corona and strike surge kept as the deliberate exception; the air band above a lake's waterline still renders the flash
- [x] Reverted the same-day GC/crawler CG-channel rewrite and the CC/IC halo smoothing after the visual regression report - the channel look is the previous one again (procedural GC spine and forks, connected crawler tendrils, slope-corrected halos)
- [x] Precise per-pixel collision detection for the flash: it is multiplied by the fragment's terrain coverage at the composite (the building/foliage texture alpha across silhouette edges, hard 1 for slope triangles and solid cells, 0 in open air), feathering the channel exactly at the silhouette instead of only clipping whole cells; the rod's light is not attenuated (separate accumulator)

# November 16, 2026:
- [x] Precipitation tool: paint rain or snow straight into the air, in any air, with droplets that wet the ground (Ctrl erases the painted precipitation field)
- [x] Artificial Lightning variant picker (12 events: ordinary CG, IC, +IC, -CC, +CC, +CG, superbolt, ground-to-cloud, anvil crawler, blue jet, red sprite, elve) via in-page option list
- [x] Rebuilt the ground-to-cloud (GC) leader as a stop-start stepped positive upward leader with advancing tip flare, conical two-generation forks and a descending hot return stroke
- [x] Rebuilt the anvil crawler as a rooted parent-IC-to-anvil-front: connected feeder tendrils, four left/right stop-start leader chains with upper/lower dendrites, parent restrike flicker, upstream cloud-gap severing and a ~1-2 km edge fringe

- [x] Still-black-screen-after-load, the sequel: the HDR/bloom completeness work in .56 was necessary but not sufficient - the fullscreen draw to the canvas never happened at all. GL draw-time sampler validation checks every statically used sampler, not just the ones the frame taps; with temporal anti-aliasing and motion blur off (the defaults) the lazy history texture does not exist, nothing re-bound unit 2, and the post pass kept pointing at the signed-integer wall texture (RGBA8I) that the HDR pass binds there for the display shader's isampler2D. The draw died with GL_INVALID_OPERATION (sampler/format mismatch), the canvas - already cleared opaque black - got nothing, every frame. Same hazard on unit 1 when every bloom target is unallocatable. The post pass now binds hdrFBO's float texture as the fallback on both units (verified end-to-end with an instrumented SwiftShader run: zero GL errors, the sky/terrain composite reaches the canvas), and tests/check-post-pass-textures.js (9 checks) pins the hazard and the fallbacks. Bonus culprit in the same path: #dropletInfoCanvas was an always-displayed 90x50 transparent box dead centre over the canvas with pointer events armed - it silently swallowed the click that starts the simulation; it now starts hidden with pointer-events:none and is shown only while following a droplet

- [x] Motion blur is now always on: the Performance-folder toggle is gone (strength 0 flattens the taps if anyone wants the bare frame), saved-off values from older settings are ignored on load, and the canvas-sized RGB8 history texture the effect shares with TAA is always allocated. Every ordinary arc (CG, IC, +IC, both CC polarities, external positive CG) and both leader types now run the same ~30,000 K blackbody (the corridor jitter survives); superbolt (52,000 K) and hyperbolt (720,000 K nominal) keep their pinned fictional hues. The five special variants were rebuilt from the observational literature: GC leaders fire in seeded step bursts with a streamer fan dragging ahead of the advancing tip, a ground-strike shock ring tears out along the surface at return and the channel re-brightens in two M-component waves after the stroke (forks are 4-6 now); red sprites render as seeded clusters of column/carrot bodies (up to two secondaries) with column cores, stalled-leader beads and forked tendril tips; elves add a brief inner NT 1P disk and a thin central EMP shaft inside the expanding 1/r rim; blue jets grow a stepped central bolt, a hot inner cone inside the outer V, and a lingering afterglow instead of an instant cutoff; anvil crawlers restrike along their established lanes root-to-tip (a hot dart that snaps the whole tree bright), sprout backward-drooping root stubble on the two parent-side nodes, and run 23,500 K at the deck junctioning to 30,000 K. tests/check-lightning-physics.js and the realtime-cycle-motion-blur suite pin the new contracts

- [x] Motion-blur strength was effectively capped: a hard inverted guard (`flowLength <= 0.05`) only let the shutter gather on near-static frames, so any real pan, zoom or superbolt shake fell straight through with zero blur, and the gather span was fixed at one frame no matter where the slider sat. The guard is gone (the horizontal seam jump is folded back into [-0.5, 0.5) uv, and only an absurd view jump is skipped), the strength slider now opens the shutter (one frame of motion at 0 %, ~2.1 at 100 %, five at 350 %), the integral runs sixteen cosine-weighted taps, and radial zoom and panning both engage at full strength

- [x] Motion blur has its Performance-folder toggle again (default on); saved-off values from older settings are respected again. The strength slider is unchanged (0 flattens the taps, 100 is a soft veil, 350 opens the shutter to five frames of gather)

- [x] Default HDR to 100% and motion blur off for fresh settings; preserve saved choices. Restore distinct discharge tints, temper bright channels and special optical effects, confine the blue-jet front, and reduce crawler/sprite rendering work during strikes. Appearance and performance still require real-GPU validation across zoom levels and overlapping events.

- [x] Preserve lightning hue before non-filmic RGB clipping, render upper-atmospheric transients inside tall domains as well as above them, retain saved and queued artificial-variant choices, and animate descending sprite tendrils. Real-GPU visual validation remains necessary.

- [x] Reproject motion blur through the previous camera, backtrace actual simulated fluid steps, and keep terrain and off-world pixels stationary in world space. Animate stepped ground leaders with upward return fronts, growing branches on CG/IC/CC channels, and independently growing blue-jet streamers. Real-GPU visual and performance validation remains necessary.

- [x] Restore lightning HDR energy before bloom, retain channel tint in the post-process highlight mapping, and rework motion-blur sampling with 24 midpoint taps and per-tap history bounds. Validate the artistic result on a real GPU; the post-process highlight mapping also changes other bright scene highlights.

- [x] Increase lightning-only emission before the bloom pyramid, including faint optical variants, without changing bloom or exposure settings. The stronger glow still needs real-GPU visual validation.

# In Progress


# Future:
- [ ] Improve Lake/Sea depth visualization, show the water depth under sim area and add 45 deg slopes underwater
- [ ] Add realistic albedo's for different surface types
- [ ] Make behaviour of precipitation scale with the vertical resolution to fix unrealistic behavior at resolution lower than 300
- [ ] Add Option to reset atmosphere while keeping terain
- [ ] Improve terain generation
- [ ] Allow editing while simulation paused
- [ ] Make precipitation work on all mobile devices
- [ ] Simulate realistic atmospheric pressure
- [ ] Add forces to simulate coriolis effect and pressure systems to make weather more dynamic
- [ ] Add sounds
- [ ] Add weather balloons
- [x] Raise pre-return CG and pre-illumination IC/CC leader emission at the stage source, rather than changing global bloom or exposure. SwiftShader buffer captures show increased leader bloom; real-GPU visual validation is still needed.

- [x] Avoid uniformly blue lightning channels by applying a stable per-strike apparent-colour variation before HDR bloom; leave upper-atmosphere emission colours separate. Validate the appearance on a real GPU.

- [x] Give discharge classes distinct apparent channel and illumination tints with stable strike variation, retaining the separate optical-event colours. Increase lightning-only HDR energy feeding bloom without changing user settings; real-GPU appearance remains unverified.

- [x] Remove upward GC, crawler, sprite, jet and elve generation, selection and rendering; preserve super-rod attraction and safely ignore legacy upward slots. Increase IC artwork resolution, retain fine coverage for remaining channels, and remove detached IC forks and the extra network warp. Correct CC distance slopes and reduce fine jaggedness. Real-GPU visual and performance validation remains needed.

- [x] Add explicit GPU attribute locations and a blendable half-float precipitation fallback when 32-bit float blending is unavailable; preserve particle counting and lightning feedback in the fallback. Reduce startup image and mobile artwork peak allocations. SwiftShader fallback smoke-tested; validate on actual Mali and Apple hardware, including long-running rain-gauge precision and memory limits.

# November 28, 2026 (Complex charge separation and frame pacing):
- [x] Add a Physics folder to the options menu, separate from Performance, with a **Complex Charge Separation** toggle that is off by default. When off, the legacy cloud-density lightning trigger is in charge; lightning behaviour is unchanged. When on, a reduced non-inductive graupel–ice electrification model (Takahashi reversal temperature, ice-crystal and graupel carrier separation, semi-Lagrangian carrier advection, per-cell breakdown reservoir and cooldown) initiates lightning in the charged cell. Flash intensity scales with collision power at breakdown, so strong storms fire harder and more often, with cloud-to-ground strokes above a collision-power threshold and intra-cloud flashes below it. Implemented in `physics/chargeSeparationShader.frag` and `physics/chargeSeparation.js`; the toggle fails soft (kept off, legacy trigger in charge) if the module or shader cannot be created. See `physics/README.md`.
- [x] Fix the laggy simulation: weather-station sampling no longer stalls the frame with synchronous `gl.readPixels` — each sample is issued into pack buffers behind a fence and harvested by a per-frame poll (automatic synchronous fallback, one sample at a time). Remove the per-second `console.log` FPS line, stop rewriting the DOM clock when its visible text has not changed, reuse a cached canvas rect in the mousemove path instead of `getBoundingClientRect()`, and repaint weather-station cards at 10 Hz instead of every frame. GPU workload unchanged; CPU-side jitter is much lower.

# November 28, 2026 (zoomed-out lag fix):
- [x] Zoomed-out views rendered the whole realistic scene into a 2x-per-axis RGBA16F target (4x the scene pixels plus a 2x lightning-coverage re-render), engaged automatically below 0.75 zoom with hysteresis to 0.85 — this was the main cause of zoomed-out lag, invisible when zoomed in. The zoom supersample is now an opt-in Performance-folder toggle, **Zoomed-Out 2x HDR (Lightning Detail)**, off by default; zoomed-out rendering costs the same as zoomed-in unless it is switched on. tests/check-zoom-lightning-supersampling.js pins the gated lifecycle and the opt-in default.
# December 6, 2026 (volumetric removal, service-worker freshness, Aero accuracy):
- [x] Removed the Volumetric Cloud Lighting toggle end-to-end: the 6-step ray-marched cloud self-shadowing (six extra waterTex taps, exp() depth, four neighbour opacity taps, rim light) is gone from realisticDisplayShader.frag, and the extra twilight atmosphere gradient it fed is gone from skyBackgroundDisplayShader.frag (and its 'extremeAtmosphere' uniform plumbing with it). The toggle, its defaults, the Quality/Balanced/Performance/Extreme presets, the Volume Lighting help entry, the performance readout suffix, the performance-report 'volumetric' field, the normalize/save arrays and the tooltip are removed; saved user settings that still carry the stale key are ignored. The gpu-*.js parity harnesses no longer set the removed uniform.
- [x] Fixed the service worker pretending the site never updates. Root causes: pwa.js never called registration.update() (the browser only re-checks sw.js on its own navigation heuristics, up to 24h late for installed PWAs) and never reloaded the page when a new worker activated; the open tab therefore ran old code indefinitely. pwa.js now checks for updates on load, when the tab becomes visible again, and every 20 minutes, nudges a waiting worker with SKIP_WAITING, reloads once on controllerchange (skipped while a simulation is running, so no session is lost), and index.html now carries an explicit <meta name="app-version"> marker that sw.js verifies before serving a cached document (the ?v= buster is only a fallback now). sw.js header documents the four-piece contract; README's PWA section spells it out. VERSION bumped to 2026-12-11.4 with all ?v= busters.
- [x] Windows 7 Aero accuracy pass: dark glass caption bars with a glowing white title (the signature look), light caption buttons with Win7 metrics (19px, hover blue glow, close hover red glow, pressed state), a near-black outer rim plus a faint blue ambient glow around active windows, an Aero blue ::selection wash, Aero glass scrollbars on the scrollable menu windows, and caption icons with drop shadows. Segoe UI/Tahoma, dotted focus rings, cream tooltips and the green progress bar from before remain. No animations added (aero-ui.css stays keyframes-free, enforced by tests).
- [x] Cataloged every expensive effect and heavy calculation with cost drivers and knobs (simulation core x IterPerFrame, HDR scene pass, bloom pyramid, FXAA/TAA/motion-blur tap counts, zoom supersample, Super Sharp Detail, ambient-light pyramid, CAPE columns, fenced readbacks, the 2500x5000 bolt-artwork worker, CPU canvases): docs/expensive-effects.md.
- [x] Zoomed-in lag investigation ("even with Zoomed-Out 2x HDR off"): zoomed view costs exactly a normal frame — zoom only changes uniforms and cached-rect CPU math, there is no zoom-specific pass, and nothing is cached to reuse mid-motion. The lag is the always-on baseline on a saturated GPU; the levers are the Performance preset, Auto FPS Target 60, HDR Render Scale, bloom off. One free no-quality-loss cut shipped: the ambient (emitted-light) blur pyramid now refreshes every second frame (previously every frame) — it feeds ambient sky/lightning/fire glow with hundreds-of-ms time constants, and the flag still clears every frame so cost never queues. tests/check-superbolt-fullscreen-perf.js pins the cadence. Docs note the finding: docs/expensive-effects.md.
- [x] Cache-bust bumped 2026-12-11.4 -> 2026-12-11.5 (VERSION, ?v= busters, app-version meta).
- [x] Full tests/check-*.js suite green; shaders validated with glslangValidator; cache-bust 2026-12-11.4 -> 2026-12-11.5.
# November 28, 2026 (expensive-effects performance hunt):
- [x] Hunted the remaining per-frame GPU costs with defaults on. Two waste fixes shipped, both without changing the picture: the full-screen realistic pass no longer scans all six LIGHTNING_SLOTS per pixel when the sky is quiet (a 1x1 flag texture written by the tiny lightning render-state pass summarizes whether any strike is animating; the scene pass and the lightning-rod glow loop sample it with one texelFetch and skip the scan entirely — the ~6 extra taps per pixel vanish from every clear-air frame). And `bilerpWallVisPair` now also returns the wall cell a NEAREST fetch would pick, so the scene pass dropped its own `wallTex` fetch per pixel (identical output, verified by reuse analysis against the four bilerp taps under the wrap modes in use).
- [x] Documented what is NOT wasteful and was left alone: simulation iterations per frame (auto-adjusted toward the Auto FPS Target, default 120), the 100% HDR + 100% bloom default (a documented product decision — the Balanced preset is 75%/50%), the full-pyramid ambient-light blur (every frame then; every second frame since 2026-12-06), weather-station readbacks (fenced, every ~60 sim-seconds) and the sounding-graph/CAPE readbacks (user-triggered or throttled).
- [x] How to measure on real hardware: append `?gpuProfile=1` to the URL to enable EXT_disjoint_timer_query_webgl2 stage queries (velocity/curl/vorticity/boundary/advection/pressure/lighting/precipitation/charge separation/lightning slots/lightning render state/ambient blur/sky/scene/bloom/post) rotated across frames, plus `?gpuProfile=scene` or `?gpuProfile=simulation` to focus; then evaluate `window.weatherPerformanceReport()` in the console. The Performance folder reports FPS/frame time/render quality/Current Performance at the bottom.
- [x] Real-GPU validation was not possible in this environment (no browser); all checks are validator- and source-level. Shader compile verified via glslangValidator through tests/check-shaders.js; full suite passes.
# December 7, 2026 (deploy freshness + tornado/vapor caveats):
- [x] Site never updated after the tornados/vapor merge: the service worker's VERSION stayed at 2026-12-11.5, so the browser never detected a new worker (the ?v= buster only affects the HTTP cache; the SW cache is query-stripped and freshness comes from VERSION alone). Cache-bust bumped 2026-12-11.5 -> 2026-12-11.6 everywhere (sw.js VERSION, every ?v= buster in index.html/app.js/lightningGenerator.js/manifest.webmanifest, <meta name="app-version">, worker importScripts). Installed PWAs pick this up on load/tab-focus/20-minute update checks; the worker skipWaits and the page reloads once on the intro screen.
- [x] Tornado funnels multiply to black at night (finalLight ~ 0): the funnel loop now accumulates per-pixel funnel coverage and adds a cool sky-dome ambient floor (moonlit airglow, vec3(0.085, 0.095, 0.115)) into onLight, so the column reads against a dark scene.
- [x] Vapor vent self-lit halo: the steam shimmer at the mouth is attenuated by (lightIntensity * 2 + shadowLight) with a 0.15 floor, so the vent is not self-lit in the dark.
- [x] Menu chrome can translate into place and stick: the main-menu panel entrance (panelEntrance, 10px + scale) and the staggered row entrance (staggerChildren) are now fade-only, matching the deck show/hide fix; tests/check-aero-window.js asserts no translate[XYZ] in hideDeck/showDeck/panelEntrance/staggerChildren (14 checks).
- [x] Full suite green: shaders validated with glslangValidator, check-pwa 159/0 (busters match VERSION), check-tornado 33/0, check-vapor-generator 24/0, check-aero-window 14/0, check-shaders 36/0.
- [x] "Still getting the old site" after the version bump: the service worker served the cached document and cached assets first (cache-first everywhere, query-stripped keys, and five page scripts carried no ?v= buster at all), so an online visitor could be shown stale bytes indefinitely; the update chain does work but only after the new worker claims the page. sw.js redesigned: navigations are network-first with no-cache (GitHub Pages ETag makes it a cheap 304) and every ?v=-versioned asset is stale-while-revalidate in the background — a stale copy self-heals on the next load. index.html now versions every script tag (dat.gui, pako, chart.js, chartjs-adapter, pwa.js included). index.html/meta/manifest/worker busters bumped 2026-12-11.6 -> 2026-12-11.7; sw.js header documents the convergence path for tabs already under an old worker (one fresh load, or hard refresh / PWA reinstall to force). tests/check-pwa.js now pins the network-first navigation contract and the SWR revalidation (161 checks).
# December 7, 2026 (tornado: vapor-driven funnel, real swirl, no sensitivity knob):
- [x] The cosmetic animated funnel is gone (no helix tube, no wall-cloud shelf, no debris bowl painting, no tornado uniforms in the display pass). The funnel is now VISIBILITY OF PHYSICS: the boundary shader condenses the local water vapor inside the vortex core each iteration (pressure-deficit condensation: condense = min(strength * core * dryness * 0.030, uncondensed), so dry cells form nothing and the Vapor Generator's plume genuinely feeds the funnel); the ordinary cloud renderer draws the tube, fogged, lit and rain-out-able. When the parent storm or vent feed is cut, the condensed cloud rains out and the funnel vanishes on its own.
- [x] The funnel actually swirls: the boundary shader now imposes a localized screen-plane vortex rooted at the base of the column (tangential velocity perpendicular to the radius vector, CCW/cyclonic, Rankine magnitude, fading with height) so the dust and debris orbit the base — the dust dance — instead of rising dead straight; the tangential wind also seeds out-of-plane curl, feeding the sim's vorticity confinement. (A vertical-axis tornado's true tangential swirl is out-of-plane in this 2D view; this is the honest in-plane analog.)
- [x] Debris too small: injection rate 0.050 -> 0.120 per iteration, spread over the lowest ~22% of the column (was 16%), minimum height 2 -> 3 cells, cap 6.0 -> 8.0, and the swirl adds to the loft so the dust visibly whirls.
- [x] Formation Sensitivity slider removed end-to-end (GUI row, guiControls default, genesis math; the scan uses a fixed supercell-grade bar: shear >= 0.0295, rotation >= 0.00105). Formation still gated by the Tornado Formation toggle. Help text updated; tests pin the removal.
- [x] Suite green (check-tornado 33/0 rewritten for the new contract, others unchanged); busters bumped 2026-12-11.7 -> 2026-12-11.9 per the service-worker freshness contract; shaders validated with glslangValidator. GPU harness (tests/gpu-tornado.js) could not be re-run in this environment — its physics expectations (stretching/suction/inflow/debris) are unchanged or strengthened, but re-running it on a real machine is advised.

### 2026-12-07 — Fire must never appear on the lake/sea/super lake; tornadoes now move with the wind

- [x] Fire on water root-caused and fixed end-to-end. The spontaneous-ignition paths are the land-family surface switch (boundaryShader.frag) and the fire brush / plane crash (advectionShader.frag). The sim could never set WALLTYPE_FIRE on a water wall itself, but three "land can't be over water"-class hole let fire-capable LAND cells exist at or under the waterline, exactly where the fire "appeared on the lake": (1) the shoreline dyke converters and the narrow-gap fill minted LAND walls inheriting the air cell's VEGETATION (air above a lake copies VEGETATION = 20 from the water wall below — which is also the nutrition channel that keeps lake evaporation climate intact, so that copy stays); (2) the "fill in land below an overhang" path minted VERT = 0 surface LAND at the waterline with VEGETATION = 20 >= minimalFireVegetation and near-zero soil moisture, i.e. igniting sooner than real shore forest; (3) below-surface cells under water copied VEGETATION = 20 from the water wall above and kept stale FIRE tags forever (seed: old saves or painted-over burns). All three mints now strip VEGETATION / SOIL_MOISTURE / SNOW, lake-floor cells under a water wall are fire-inert and stale FIRE normalizes to LAND, the fire-spread condition refuses a cell buried under a water wall, and the fire brush and plane crash both refuse to set fire on land buried under a water wall. The minimalFireVegetation gate is untouched.
- [x] Tornadoes move with the wind. updateTornadoes() now refreshes a steering-level estimate (the horizontal wind in the cell just under the parent cloud base, read from the base texture every 12 iterations - raw units are cells per iteration, matching the grid's native velocity storage) and drifts each active funnel horizontally with it. It wraps at the world edges when horizontal wrap is on and clamps otherwise. The column re-roots itself onto the terrain under the new x (baseY re-pinned, topY shifted by the same delta, depth preserved), so a funnel that drifts across hills stays anchored to the ground. Between readbacks the funnel keeps drifting with the last estimate. Upload path unchanged - the boundary pass re-uploads the drifting x every frame.
- [x] Verification: new tests/check-fire-water-tornado-wind.js (24 checks) pins the fire-inert mints, the inert lake floor, the buried-land backstop in the spread condition, the brush and plane-crash guards, and the whole funnel-drift contract (cadence, reader with framebuffer save/restore, clamped wind, wrap/clamp step, baseY/topY re-root, upload path). check-sw-offline updated to the stale-while-revalidate contract shipped in #182 (versioned assets: cached copy served instantly + one allowed background revalidation) and check-lightning-occlusion updated to the current rod-corona implementation (2+ rodGlow accumulation sites, rodGlow never multiplied by (1 - terrainOcclusion)) — both were already red on the previous release and were red at the base commit (a7544ac), not regressions introduced here. Full suite: all 82 test scripts green (check-shaders 36/0 via local glslangValidator reinstall, check-pwa 161/0, check-tornado 33/0, all others green). Busters bumped 2026-12-11.8 -> 2026-12-11.9 per the service-worker freshness contract. GPU/browser sign-off still outstanding: the shaders were validated statically (glslangValidator) and app.js syntax-checked; the tornado drift and fire-inert paths have not run on a real GPU, and real-browser verification of both fixes is advised.
# December 7, 2026 (CG meander, panel footer, fenced tornado scan, charge-particle electrification):
- [x] The negative cloud-to-ground channel is no longer a jittered walk aimed at straight down. The trunk now chases a meandering spine — a sine of ~1–2 full turns down the column, randomized per bolt (phase, amplitude CG_SHAPE.sweepAmp 0.55 rad ± per-bolt factor, CG_SHAPE.sweepFreq 1.35 turns/column) with a quadratic restoring bias (CG_SHAPE.edgePull 1.4) that tugs it back to centre past the mid-third, so a bolt winds across the artwork without ever clipping its edge. The original 1.4 rad step kick and the 8% per-pixel pull (now toward the spine) are unchanged; forks leave along the local spine tangent. Positive CGs (straight, continuous) remain the procedural external-positive path. tests/check-lightning-bolt.js re-pinned (45 checks): model numbers, the meander (median bow off the chord > 300 artwork px, >= 1.5x the same walk with the sweep zeroed), the retained buzz/reversals, and the width. README's channel-shape paragraph rewritten to match.
- [x] Close Controls is a real panel footer, not a sticky overlay. The Aero control panel is a flex column capped to the viewport; the row list is the only scrolling region (flex:1, min-height:0, styled scrollbars) and the Close Controls bar sits in normal flow below it with rounded bottom corners and a top separator — it can never be clipped by the scrollport, the rounded corners, or a sticky-positioning quirk. Wheel over UI chrome no longer zooms the world (target check in the wheel handler). tests/check-aero-window.js re-pinned (15 checks).
- [x] Tornado formation scan no longer stalls the frame. The formation scan and the steering-wind readback are fenced: a PIXEL_PACK_BUFFER batch + one fenceSync, harvested by pollTornadoScan()/pollTornadoSteering() on later frames, with a synchronous fallback when synchronization is unsupported. The analysis is pure (analyzeTornadoScan()) and gated by TORNADO_COHERENCE_MIN = 0.3 (the lowest ~10 cells) and a vortex-stretch check; steering wind is clamped to ±2.0 cells/iter and re-reads every 12 iterations per funnel (max 4 funnels). tests/check-tornado.js rewritten (37 checks) and tests/check-fire-water-tornado-wind.js re-pinned (26 checks).
- [x] Charge-particle electrification reworked with the physics the grid model omits. Riming growth: graupel sweeps supercooled droplets and grows rime (RIME_GROWTH_PER_SECOND 0.35) with a size^2 cross-section charging weight until a fully rimed graupel hails out of the storm (the intended mechanism for supercells under-lighting for their depth); crystals grow by deposition only (0.025). Collision efficiency E(T) follows Takahashi: a bell peaking near -13 C (negligible above ~-6 C, tailing toward -37 C) replaces the uniform rate. Hallett-Mossop secondary production amplifies crystal germination at -3..-8 C (up to 3.5x). The pool is now 7 floats per particle (added the 0..1 rime size); the transform-feedbackVaryings set ends ... 'seed_out','size_out'. Glints scale with rime and charge^2 (energy 0.22 + 0.78*(|q|/2)^2), with a size-scaled corona aura. tests/check-charge-particles.js re-pinned (25 checks). Shaders validated with glslangValidator; full suite green (82 scripts).
- [x] Cache-bust bumped 2026-12-11.9 -> 2026-12-11.10 (sw.js VERSION, every ?v= buster, app-version meta, worker importScripts). GPU/browser sign-off still outstanding: shaders were validated statically and app.js syntax-checked only.
# December 8, 2026 (Codex review follow-up; expensive-effects refresh):
- [x] PR #185 Codex P2 finding addressed: pollTornadoScan() used to analyze and spawn from a formation snapshot even when the user had turned the Formation toggle off while the scan was in flight. The harvest now discards the result entirely when tornadoFormation is off (no genesis, no feed refresh) — the same behavior as the request path's early return. tests/check-tornado.js gained a pin (38 checks).
- [x] docs/expensive-effects.md refreshed: the audit now documents the fenced tornado formation scan (4 PBOs + fenceSync, TORNADO_SCAN_INTERVAL = 240) and the steering-wind readback (TORNADO_WIND_INTERVAL = 12, max 4 funnels), the charge-particle rework (7-float pool, riming growth, Takahashi E(T), Hallett-Mossop — same transform-feedback pass, 28 B per particle), the CG meander artwork walk, and an audit-note pinning the 7-float layout contract across init/VAOs/transform-feedback varyings/display shaders. Busters bumped 2026-12-11.10 -> 2026-12-11.11. Full check suite green (82 scripts); glslangValidator clean.
# December 11, 2026 (tornado frequency + lifespan, firenado fix, Show Controls re-dock):
- [x] Tornadoes formed too commonly. The genesis bar was silently halved (shear 0.0295 / rotation 0.00105, disguised as "0.045 - 0.031 * 0.5" leftovers from a sensitivity knob that is gone), the scan ran every 240 iterations, and there was no cooldown between geneses. The fixed strong-supercell bar is restored (shear 0.045, rotation 0.0016), the scan now runs every 360 iterations (~104 in-game seconds), and a global TORNADO_GENESIS_COOLDOWN of 900 iterations (~4.3 in-game minutes) rate-limits automatic genesis (manual Tornado-tool placements are exempt). The parent-storm contact window for feed refresh was widened from ±2 to ±5 cells and the feed now starves over a couple of scans (fed *= 0.5 - 0.02 per scan) instead of slamming to zero in one harvest, so funnels no longer die seconds after their parent drifts a few cells off-axis. tests/check-tornado.js re-pinned and extended (40 checks).
- [x] Tornadoes are short lived. Every funnel now rolls a lifespan at spawn (TORNADO_BASE_LIFESPAN = 2000 iterations ≈ 9.6 in-game minutes, ±35% spread via TORNADO_LIFESPAN_SPREAD). Over the last 28% of life the target strength is progressively strangled (ropeOut 0→1, target *= 1 - ropeOut, rope-out spin-down rate 0.014) so the funnel weakens and dissipates the way real tornadoes rope out instead of plateauing forever or vanishing abruptly. The existing strength >= 0.02 || age < 60 sweep still removes it. Manual placements age the same way.
- [x] Tornadoes turned into firenadoes. The debris whirl injected into the shared SMOKE field with an 8.0 ceiling; above ~4.0 the display shader converts smoke into fire (fireIntensity = (smokeOpacity - 0.8) * 25, plus 2.5 shadow-light boost and the fire color ramp), so a long-lived dust column literally rendered as a flame column. The debris path is capped at the same 2.4 the wind-blown-dust path uses, applied only to what the debris pass adds (debrisHeadroom = max(2.4 - water[SMOKE], 0)); smoke a cell already holds is never reduced (a real fire under the funnel is neither smothered nor amplified) and a funnel can never push a cell into fire territory. Shaders validated with glslangValidator.
- [x] Show Controls moved to the simulation panel's slot. The reopen chip (#deckReopenBtn) no longer floats bottom-right; it docks in the top-right corner just below the in-sim icon strip (top: 74px, right: 16px — the panel's own corner) and is restyled as a flattened Aero tab: 24px tall (was 34px), 3px radius, two-stop fill, hairline border, no elevation shadow. README and tests/check-aero-window.js re-pinned; the check-aero-ui opaque-chrome contract (no backdrop-filter) still holds.
- [x] Busters bumped 2026-12-11.11 -> 2026-12-11.12 (sw.js VERSION, every ?v= buster, app-version meta, worker importScripts). Full check suite green (82 scripts); glslangValidator clean (36/0); app.js syntax-checked. GPU/browser sign-off still outstanding — shaders were validated statically only and the tornado paths have not run on a real GPU; real-browser verification is advised.
# December 11, 2026 (charge particles: stale-cache boot failure, fail-soft):
- [x] "error: transform feedback varying size_out does not exist in vertex shader" aborted the boot. Root cause: the service worker's stale-while-revalidate path can hand out one cached copy before revalidation lands, so a page can run a fresh app.js (which requests the size_out transform-feedback varying) against a stale cached chargeParticleShader.vert that predates it (the varying entered app.js and the vertex shader in the same commit, 15206b2 — the repo has been self-consistent since; the mismatch is only ever the one-stale-load window or a long-lived tab/PWA). createProgram then threw synchronously inside mainScript and the whole simulation failed to start. The two charge-particle programs are now created fail-soft, mirroring Complex Charge Separation: on failure the programs stay null, every use (uniform setup, the transform-feedback pass, the glint display draw, the lightning slot gate) is skipped, and the Physics toggles (Charge Particle Discharge / Render Charge Particles) refuse to engage instead of snapping on to a path the GPU cannot run. Busters bumped 2026-12-11.12 -> 2026-12-11.13; tests/check-charge-particles.js re-pinned and extended (26 checks, incl. the fail-soft contract); full suite green (82 scripts); glslangValidator 36/0. Note for already-stuck installs: one hard refresh (or PWA reinstall) converges the worker to 2026-12-11.13.
# December 11, 2026 (Balanced is the factory render default):
- [x] "The simulation is very laggy regardless of what device im using." Root cause: the out-of-the-box render path was the heaviest one this app ships — Custom preset with 100% HDR + 100% bloom at full canvas size (plus 2000x300 default grid and a 120 FPS Auto target the 60 Hz display can never reach, though the startup ceiling probe already clamps that). Every device therefore did maximum work for the same image. The factory default now ships Balanced (75% HDR / 50% bloom) — the sanctioned weaker-GPU path the audit documented, and exactly what README already claimed the targets ran at. Saved settings are never overridden (defaults only fill missing keys); Quality and Extreme remain one click away; auto_IterPerFrame still steers iterations to the FPS target. tests/check-hdr-supersample.js / check-lightning-appearance-performance.js / check-simulation-fastpaths.js re-pinned (Balanced). NOTE for this user: if lag persists on every device even after Balanced + a hard refresh, the likely cause is WebGL running in software (SwiftShader/llvmpipe) — GPU acceleration disabled, or a driver blocked by the browser; check the built-in FPS readout and chrome://gpu (or about:support). Busters bumped 2026-12-11.13 -> 2026-12-11.14. Full suite green (82 scripts).
- [x] Brutal bug/glitch/NaN sweep round (v2026-12-11.15): fixed four verified defects — (1) GUI sun-angle `Math.asin(...)` at the per-frame solar-position calculation was called with an unclamped argument (the adjacent `hourAngleSin` calculation in `getNextSolarEvent()` was already guarded with `Number.isFinite` + range check); floating-point rounding can push the sum past ±1, producing NaN sunAngle → NaN sunIntensity uniform → and, if saved, an unloadable save file (raw `NaN` token in the JSON). Clamped the argument to [-1, 1]. (2) The precipitation droplet-count readback (`applyPrecipitationCount`) wrote `result.count` straight into `guiControls.inactiveDroplets` and the spawn-rate uniform with no validation; one bad readback would break the dat.GUI slider, collapse droplet spawning (NaN comparisons are false) and poison any save exported afterwards. Now non-finite counts are dropped with a warning and finite counts are clamped to [0, NUM_DROPLETS]. (3) Save export (`createSaveFileBlob`) serialized `guiControls` with bare `JSON.stringify`, which emits raw `NaN`/`Infinity` tokens for non-finite numbers — JSON.parse on load then throws and crashes startup. The stringifier now substitutes non-finite numbers with the matching `guiControls_default` value (fallback 0). (4) `setupDatGui` called `JSON.parse(strGuiControls)` unguarded, so a corrupt/legacy settings blob aborted the entire app startup; it now falls back to defaults with a console error. Evaluated and rejected as non-defects: the two `pow(water[CLOUD] * 10.0, 2.0)` spawn-roll sites (bases provably ≥ threshold ≥ 0: chargeParticleShader CLOUD_SPAWN_THRESHOLD = 0.28; precipitationShader thresholds are GUI-clamped ≥ 0), all `pow` sites in realisticDisplayShader/precipitationShader/lightningRenderStateShader (bases verified non-negative), the tornado solid-body vortex branch (divisions guarded with max()), the cape-column dewpoint pow (surfaceWater already max()-clamped), the lighting-pass pow (sum provably ≥ 0), `dT_saturated` in common.glsl (no live callers; downstream stabilize clamps any Inf to 280 K), and "unused displayFBOs" (all FBO pyramids and raw framebuffers are bound at least once; nothing to delete). The literal names "PCT body-branch", "saveGameFile" and "undo timing" do not exist anywhere in this codebase (whole-tree grep); no speculative fixes were added for them. NOTE: "rain draw-count NaN→negative" as literally described does not exist — all rain draw calls use validated integer droplet counts; the droplet-count readback path is what was hardened instead. Busters bumped 2026-12-11.14 -> 2026-12-11.15. Full suite green (82 scripts).
- [x] User ordered the factory quality default back to full: Custom preset, 100% HDR + 100% bloom, Bloom Effects on (fresh installs). This reverts the 2026-12-11.14 "Balanced factory default" change by explicit product decision; saved user settings remain untouched (defaults only fill missing keys); the Balanced/Quality/Performance presets remain one click away for weaker GPUs. "Fix the god dawg lags" — audited the per-frame JS/GL hot path on this branch: no free CPU-side wins remain (clock/DOM text is change-gated, weather-station cards repaint at 10 Hz with cached style writes, contrast sampling and all readbacks are fenced/async, rod/tornado uniforms are version-gated, uniform locations are WeakMap-cached, getUniformLocation is not called per frame). The frame is GPU-fill-bound at 100% HDR/100% bloom; an honest fix cannot change that fill cost without lowering the resolution or dropping bloom, which is exactly what the user rejected. What ships in-repo: the restored full-quality default, re-pinned tests, README/docs reconciled. What does NOT exist here: a GPU in this environment — no frame-rate measurement or visual verification was taken; remaining lag on any given device is a hardware/fill-rate question. Measure it with `?gpuProfile=1` and `window.weatherPerformanceReport()`; the one-click weaker-GPU levers are Balanced (75/50), Quality (100/75), and Performance (50/25, bloom off). NOTE: the out-of-the-box 100%/100% path will do maximum display work on every device; that is now the deliberate product decision, not an accident. Busters bumped 2026-12-11.15 -> 2026-12-11.16.
- [x] Leak sweep (v2026-12-11.17): fixed the one repeatable GL-resource leak class found — createAmbientLightFBOs() dropped the whole ambient mip pyramid and overwrote emittedLightFBO without disposing framebuffers/textures (now deletes first; invariant matches createHdrFBO/createBloomFBOs), and createMotionBlurCaptureTexture() now deletes any existing capture texture before re-creating (same invariant as createTemporalHistoryTexture). Audited and verified clean: bloom/HDR/zoom FBO pyramids dispose on re-create, TAA history + motion-blur textures delete on re-create and are driven by resize, weather-station charts are created once/destroyed on removal, chart data is 24 h-capped, contrast-sampling and readbacks are fenced with sync/buffer deletes on every path (WAIT_FAILED permanently degrades to cached colour instead of stalling), lightning-bolt workers terminate on message/error/messageerror, the service worker deletes superseded shell caches at activation and prunes the media cache at 200 entries, uniform locations are WeakMap-cached, and updateDiagnosticOverlays/clock/station UI writes are all change-gated or throttled — no per-frame or progressive JS/DOM/GL leak found elsewhere. No webglcontextrestored auto-recovery exists (context loss shows the overlay; user reloads) — flagged, not changed. NOTE: this entry also covers the file-corruption incident from the previous session — the NUL-filled app.js never reached git; origin/main:app.js verified byte-clean (no NULs, Custom/100/100/.16 shipped by #191). Busters bumped 2026-12-11.16 -> 2026-12-11.17.
- [x] Lag + "Show Controls doesn't fully sit on top" round (v2026-12-11.18): (1) Control panel — `.dg.ac` raised from z-index 1000 to 10010 (!important, the stock wrapper): it now sits above every in-simulation overlay layer (display-mode toast 9998, diagnostic legend 9000, loading screen 10000, performance tooltip 10000, cape hover tooltip 10001). The panel remains the transient-alert layer's host of last resort that must never be covered: the software-renderer warning and the offline banner stay above it on purpose. Pinned by tests/check-aero-window.js (new check). The docked Aero design, viewport-safe flex/max-height construction and the 74px reopen-chip slot are unchanged. (2) Lag — verified the governor/FPS loop and fenced readbacks are sound, then cut the two remaining stack-order-free waste sources and the one universal condition: (a) `uploadTornadoUniforms` ran `tornadoDataBuffer.fill(0)` + `texSubImage2D` every simulation iteration even with zero funnels (the common case) — each program now records in a WeakSet that its slot texture already carries all-zeroes and the fill+upload are skipped until a funnel actually exists or spawns; tests/check-tornado.js re-pinned (new check). No behaviour change when funnels exist (upload still runs every iteration) and none when none exist (zero-strength slots inject nothing). (b) A **software-WebGL detection banner**: the app reads `WEBGL_debug_renderer_info` at startup; if the renderer is SwiftShader/llvmpipe/softpipe or otherwise flagged as software, it logs a console warning and shows a dismissible on-screen banner naming the renderer and the exact browser setting to enable (Chrome/Edge: Settings → System → graphics acceleration; Firefox: about:preferences → Performance + about:support Graphics section). This is the only cause that makes the sim lag identically on every device, flagships included, and no quality/resolution/HDR/bloom/FPS/iteration change can fix it. Detection is non-blocking (the app always starts), adds no per-frame cost, and changes no settings. Pinned by tests/check-software-renderer.js. README's "Investigating lag on a device" documents the banner and browser checks. Intro defaults UNCHANGED (Custom preset, 100% HDR + 100% bloom, 2000×300 grid, Auto FPS 120). No GPU/browser in this environment — no frame-rate measurement was taken; the fix removes waste and adds a diagnosis path instead of claiming timings. Busters bumped 2026-12-11.17 -> 2026-12-11.18; suite 83 scripts green; app.js syntax-checked; tests re-pinned as noted.
- [x] Flagship-lag hunt (v2026-12-11.19): a full-stack perf audit after the user's "even on flagships" report; everything that ships changes no defaults and no visual output. (1) Default framebuffer created with antialias:false (everything drawn into the canvas is a fullscreen triangle; AA is the post pass's job — MSAA on the default target was pure fill cost plus a tile-GPU store/resolve) and desynchronized:true (compositor may sample the canvas without the vsync fence; Windows Chrome/Edge, ignored elsewhere). (2) Four fullscreen pre-clears eliminated: the canvas clear at the top of the frame (every canvas path overwrites every fragment via fullscreen triangles), the scene HDR FBO attachment-0 clear (the sky pass covers every pixel) and attachment-2 clear (lightning background is written unblended by the sky on every fragment; attachment 3 is NOT cleared because the realistic pass writes it with alpha exactly 0.0 under ONE, ONE_MINUS_SRC_ALPHA — an additive accumulation that requires a zeroed destination), and the bloom bright-pass base clear (`isolateBrightPartsShader` covers every pixel). ~4 canvas/HDR-sized FP16/RGB8 passes saved per frame. (3) The CAPE hover tooltip's 150 ms refresh was a synchronous `gl.readPixels` of the cape column — a full pipeline drain per refresh, a recurring mid-frame stall in CAPE mode on every device. It now issues into one PIXEL_PACK_BUFFER behind a fenceSync and polls never-wait (`pollCapeHoverReadback`); the tooltip rebuilds from the previous column until the new sample lands (indistinguishable at the CAPE drift timescale), falls back to the old synchronous read only when pack buffers/fences cannot allocate, and stays hidden until the first sample lands instead of showing placeholder zeros. (4) `#mainCanvas`/`#graphCanvas` get `touch-action:none` — touch gesture arbitration otherwise runs on the main thread behind the simulation frame, so every drag/pinch janked on touch devices. (5) Audited and deliberately left: the 10-iteration 2000×300 simulation batch + 600k-point transform-feedback precipitation (the user-sanctioned defaults), the 100% HDR/100% bloom pyramid, the ambient-pyramid half-rate cadence, the fenced/poll-only readbacks (stations, ambient audio, precipitation count, manual strikes, tornado scan/steering), dat.gui's listen loop (second rAF, ~38 controllers of property writes per frame, DOM writes key-gated by stock control behavior), the lightning worker's one-tile-per-second throttled uploads, all CSS (no fullscreen backdrop-filter/blur in sim), no per-frame allocations in the draw path. gl.clearBufferfv on the 1×1 feedback targets and the ambient pyramid base stay; the two clears that cannot be removed are documented in docs/expensive-effects.md. New tests/check-frame-waste.js (antialias off, no clears ahead of fullscreen passes, coverage-mask clear kept, CAPE fenced); docs/expensive-effects.md gained the 2026-12-11 audit round; busters 2026-12-11.18 -> 2026-12-11.19; suite 84 scripts green (check-shaders 36/0 after the glslang PATH reinstall under /home/user); no GPU/browser in this environment — no frame-rate measurement was taken and none is claimed.
# December 9, 2026 (true Windows 7 Aero + sounds, tornado excess lift and genesis rarity):
- [x] The UI is now faithful-to-the-letter Windows 7 Aero, not "glassy generic": .aero-window is a genuine glass sheet — a blurred, saturated translucent border all round (backdrop blur 22px, saturate 1.45) with an almost-opaque frosted client area inside (glass is the frame's job, not the page's), 8px rounded corners, a 1px dark outer border with white edge highlights and a roomy drop shadow; the caption is translucent dark glass with a soft diagonal light streak, glowing white Segoe UI Semibold title text, and true Win7 caption wells — dark translucent buttons with near-white glyphs that glow **blue** on hover (minimize/maximize) and **molten red-orange** for close, the close button wider (43px) like the real shell; the loading bar is the chunky Win7 green; infinite CSS animations remain banned (finite JS only). Intro defaults untouched; no Microsoft assets anywhere (all artwork is CSS/SVG drawn in-repo; Segoe UI is referenced as a system font, nothing bundled).
- [x] **Bottom-docked 40px Aero taskbar** (user-approved): glossy Start orb (original SVG pearl with the four-color wave) opening a real two-pane Start menu — Programs column: New Simulation… (shows the setup view pre-start; confirms a restart mid-session), Controls Help (H), Interface Sounds (toggles the Sound setting); Links column: Source Code (GitHub), Support on Patreon, Original Project (Niels Daemen); footer with the "Atmosphere" user tile and a red Restart button (confirm, then reload to main menu — the only honest path back once the intro screen is removed). Pinned 2D Weather Sandbox taskbar button with the open-window glow, kept in sync with the panel state however it is toggled (H, chip, close bar). Notification-area tray: sound on/off toggle (icon swaps, stops playback immediately), static network and Action Center glyphs (honest status, no fake interactivity), a real local clock (updates every 15 s) with a pale-yellow date balloon clarifying the in-sim clock is UTC, and a far-right Show desktop sliver that hides all chrome (panel, chip, clock, legend, toast, tooltips, nav, Aero windows) and restores it on a second click (body.aero-peek). Opaque throughout — no live backdrop blur over the WebGL canvas; tray/orb/clock/peek are all additive chrome and the sim underneath is unchanged. No taskbar on the loading screen. Diagnostic legend moved bottom:20px -> 52px so the taskbar never covers it.
- [x] **Sounds are now true Windows-7-flavored and fully original.** The five CC0 recordings (Chimey UI chimes / Kenney click / FunnyDude switch) are gone; in their place `tools/synthesize-ui-sounds.js` generates eight cues from first principles (RIFF/PCM16 mono 44.1 kHz, deterministic xorshift noise, one-pole lowpass, pure oscillator math — no Microsoft recordings involved, in the *spirit of* the Win7 default scheme rather than reproductions): startup.wav (logon chord — pad + staggered F3–C4–F4–A4–E5 bell stack, plays on INITIALIZE), notify.wav (E5→A5 two-note chime, command links), navigation.wav (soft blip, command links/folders/buttons), toggle.wav (switch click), slider.wav (2.6 kHz tick), critical-stop.wav (A2+Bb2 semitone thud, denied actions), minimize.wav/restore.wav (640↔195 Hz whooshes, deck hide/show). Wired through the existing interaction-gated cue system (all cues start from user gestures, Sound setting still gates everything); sw.js precaches them; ATTRIBUTION.md records provenance and the synthesis recipe; the VM-based check-aero-ui was re-pinned (asset list, endsWith expectations, command-link notify case, lazy-audio invariant, taskbar opaque pins).
- [x] **Tornadoes no longer catapult the cloud through the ceiling.** The funnel's core updraft grew with height without bound — stretch mixed 0.45 -> 1.45 by heightT^2, so lift was *strongest exactly where the overshoot happens*, and with strengths pinned near 1.0 under a fed storm the whole column was lofted through the tropopause in seconds. The boundary shader now mixes 0.42 -> 1.05 and rolls off near the funnel top (stretch *= 1 - smoothstep(0.62, 1.0, heightT) * 0.62, ≈0.40 at the top), updraftGain cut 0.055 -> 0.030, and the comments document why. (1,2) **Geneses were still far too frequent and too loosely qualified.** Every one of these moved the same direction from the December 11 settings: scan interval 360 -> 480 iterations, global genesis cooldown 900 -> 3000 (~14.4 in-game min), mesocyclone coherence 0.30 -> 0.38, shear bar 0.045 -> 0.052, rotation bar 0.0016 -> 0.0019, deep-convection parent gate 6 cloud cells/cloudMax 0.40 -> 8 cells/0.48, a measurable-stretch gate (best.stretch < 0.002 rejects), and a new feed gate (parent storm must supply feed ≥ 0.30 — merely passing the convection bar is not enough). Genesis remains possible for real supercells; thresholds are tuned by inspection, not measurement — no GPU/browser here, so no rate is claimed; check-tornado re-pinned (2 new checks: feed gate, widened scan interval).
- [x] Busters bumped 2026-12-11.19 -> 2026-12-11.20 (sw.js VERSION, every ?v= buster, app-version meta, worker importScripts). Suite 84 scripts green (check-shaders 36/0 after the glslang PATH reinstall under /home/user); app.js and aero-ui.js syntax-checked; static server probe: all new assets serve 200. Honest caveats: no GPU/browser — no frame-rate or visual verification of the Aero chrome, taskbar, Start menu or sounds is claimed; the sound cues were validated as PCM16 WAV files (Python wave module) but not listened to; tornado rates and the overshoot fix are static review only; the pre-existing doubled `</div>` before the new taskbar in index.html predates this round and was left untouched.
- [x] **Taskbar removed.** The bottom-docked Aero taskbar, Start orb, Start menu, pinned taskbar button, notification-area tray and Show desktop sliver are all gone from the markup, styles and wiring (index.html, aero-ui.css, aero-ui.js). The diagnostic legend moves back to bottom:20px. README's taskbar paragraph is gone; tests/check-aero-ui now pins the absence (gone-guards). The rest of the Aero glass chrome (panel, clock, legend, main nav, .aero-window, synthesized cues) is unchanged.
- [x] **In-sim chrome ~12% smaller.** The control panel (.dg.ac), simulation clock, diagnostic legend and main nav render at zoom:0.88 (user request: "make the ui in simulation 12 px smaller", scoped to Panel + HUD text per the Dec 2026 scope call). datGui.width stays 400 (suite pin); no panel layout changes.
- [x] **Anisotropic filtering toggle, default on.** New Performance-folder checkbox **Anisotropic Filtering (4x)** (saved key `anisotropicFiltering`, default true). The noise texture and the bolt textures sample with the implementation's max anisotropy up to 4x when enabled and fall back to 1.0 when off or unsupported; surface map intentionally excluded (no mip chain). applyLightningAnisotropy (configureLightningAnisotropy) re-pins the levels without a reload. tests/check-lightning-anisotropy re-pinned and extended.
- [x] **NaN artifacting sweep.** computeAirColor no longer divides by zero when smoke and cloud opacity both vanish (distributed /opacity form guarded at 1e-4); the lightning rod dome shading normalizes against a length-guarded vector and a pre-normalized light direction; an isfinite guard was added at the bloom blur's four taps (no NaN backstop existed there — a bad texel can no longer smear down the pyramid); signed pow(x, 2.0) on lightInsensitive branches (rainbow) and signed-pow in the IC/CC pulse were replaced with explicit squares / max(x,0) (GLSL pow(x,y) is undefined for x < 0); the display pass still commits every pixel through softHdrClamp (NaN -> 0, inf -> ceiling). Charge-particle display spike kernels (exp(-pow(signed,2))) squared inline. The pinned lightning timeline contracts (check-lightning-render-state fixture parity, CC base-gain pin) were left byte-identical — intensities there are positive by construction and any residual NaN is stopped at softHdrClamp.
- [x] **Vapor generator uplift tamed, especially above tornadoes.** boundaryShader: vaporBuoyancy 0.02 -> 0.0045 and the push is now supersaturation-scaled (pushScale = 0.20 + 0.80 * clamp((water[TOTAL] - maxWater(T)) / maxWater(T), 0, 1)), so ground vapor feels a weak floor push and the full lift only appears under strongly supersaturated air instead of a constant 0.02 jet. water[TOTAL] emission unchanged. The tornado block is untouched (the .20 tuning stands). tests/check-vapor-generator re-pinned.
- [x] **Realistic physical trees, twice as tall, same footprint, reacting to wind, lightning and fire.** The tree pass now covers the two cells above the surface (was: one) and maxTreeHeight is 80 m (was 40). The horizontal sprite scale is pinned to the original one-cell sprite (40 m), so the footprint stays the size of the vegetation slot while the silhouette stretches over both cells (verified against the urban/industrial heightAboveGround pattern). The wind lean doubles with the extra height so crowns sweep the same arc per unit height as before, and the 45° shore slopes stay scoped to the first cell. Snow caps measure against the stretched height. A cloud-to-ground stroke whose channel lands in a tree's column (ground-reaching types only: ordinary/positive CG above the IC intensity ceiling, natural or artificial, rod-attracted included) sets a WALLTYPE_LAND tree crown alight (WALLTYPE_FIRE, the existing fire-spread model then carries it). Superbolts and hyperbolts — the intense, sudden energy bursts (strike class 1/2, meta.w >= 0.5) — blow the tree apart instead: crown vegetation zeroed in the surface cell (no crown left, no fire fuel), the cell above the stump takes a debris/lift/heat burst (smoke capped below the fire threshold, VY kick, fireball heat in the foliage cell) — leaves stumps and bare columns, not a lingering flame. Intra-cloud flashes, cloud-to-cloud arcs, charge-particle discharges and the lightning generator are excluded by construction (type and intensity gates; the generator lands on a mast). New tests/check-trees.js pins the display contract (80 m, two-cell pass, footprint pin, lean, snow, slopes), the boundary ignite/explode contract (slot-array binding to unit 7, last-iteration-only scan, ground-reaching gate, class field, burst magnitudes) and the app wiring; check-lightning-occlusion still passes unchanged (7 opaque-foreground sites). EXPENSIVE-NOTE: every strike processed by the boundary pass adds one 6-slot texelFetch pair per fragment; no early-out is possible before the column match, matching the existing cost model of the rod scan it runs next to.
- [x] **UI sounds no longer glitch.** tools/synthesize-ui-sounds.js now applies a raised-cosine edge fade (~3 ms in / ~40 ms out) after the lowpass and before normalization, and the navigation/toggle noise-click tapers are squared instead of linear; all eight resources/sounds/ui/*.wav regenerated — every file now starts and ends on exact zero samples (was: every cue started/ended on non-zero samples, which produced an audible boundary click on every play). Timbre and note content unchanged; validate by ear as always.
- [x] Busters bumped 2026-12-11.20 -> 2026-12-11.21 (sw.js VERSION, every ?v= buster, app-version meta, worker importScripts). Suite 85 scripts green (check-shaders clean after the glslang PATH reinstall under /home/user; new check-trees 30/0; check-aero-ui, check-vapor-generator re-pinned; full suite re-run after the tree/NaN/bloom changes). Honest caveats: no GPU/browser — no frame-rate or visual verification of the taller trees, the lightning ignite/explode path, the in-sim zoom, anisotropic filtering or the NaN fixes is claimed; all are static review + validator + suite only, and the boundary-pass strike scan has not run on a real GPU. UI cues were not listened to; they were re-synthesized and checked as PCM16 (first/last sample exactly zero).
# December 11, 2026 (trees invisible fix, tornado rate on the vorticity slider, perf culprit sweep):
- [x] **No physical trees visible at all — three defects found and fixed.** (1) World generation could write vegetation outside the signed 8-bit wall texture (`int()` of up to ~185 into RGBA8I): an out-of-range integer store is implementation-defined — on drivers that wrap the low byte, every land column whose raw vegetation exceeded 127 came back negative, so no tree crown ever rendered there, no fire ever caught (vegetation < 51 ignites nothing) and the ground read as bare soil. Fixed: vegetation is clamped to [0,127] at generation (setupShader), at growth (`min(v+1, 127)`), and at advection time (`min(max(v,0), 127)`); the initial clamp also clamps the high side, which was previously trusted to never happen. (2) The tree sprite mapping was additive (`treeTexCoordY = heightNorm + 1 - vegetation/127…`): mid-tier vegetation (51–80) sampled the transparent sky area of the FOREST band and rendered nothing — only near-saturated vegetation drew, and then only the base rows. Fixed: the sprite is now rooted to the band's opaque bottom rows; every vegetation tier samples from the root strip up, with crown height a vegetated fraction (0.45..1.0) of the 72% content window — vegetation-scaled height is preserved, the root anchor guarantees the alpha > 0.5 test passes whenever vegetation ≥ 51. Horizontal footprint, wind lean, snow caps, fire-band and the two-cell structure are unchanged. (3) (context) the near-surface display block itself composites correctly; the int8 path was the gate. tests/check-trees.js re-pinned and extended (Int8 channel invariants for setup/growth/advection, rooted-sprite pin, near-surface scan-gate pin).
- [x] **Tornado formation frequency now rides the vorticity slider, as requested.** The slider (`vorticity`, 0.0–0.010, factory 0.005) was previously a pure fluid-solver knob feeding only boundaryProgram; geneses used fixed bars. Now the bars and the genesis cooldown scale with it: vorticityGenesis = clamp(vorticity / 0.005, 0, 2); both shear/rotation thresholds DIVIDE by it (0.052/0.0019 at factory, half of each at 0.010), the genesis cooldown scales to 3000/2 at max, and the coherence/stretch/feed/convection gates still apply. Vorticity = 0 blocks every genesis outright (no mesocyclone at all); at the factory 0.005 geneses behave exactly as the pinned December baseline; above that they fire more often. The side effect the user accepted explicitly: harder vorticity also changes how the funnels look and move (stronger circulation, tighter core, longer-lived influence). Slider renamed 'Vorticity (Tornado Rate)' with a tooltip documenting the scale; the boundaryProgram uniform wiring is unchanged. tests/check-tornado.js re-pinned (bar division pin, vorticityGenesis pin, cooldown-scaling pin).
- [x] **Performance culprit found and cut — the boundary-pass strike scan.** With default 2000x300 cells, EVERY cell ran the 6-slot lightning texelFetch pair (strike + meta) every simulation iteration — ~7.2M reads per iteration, nearly all for cells that can never be struck. The scan now runs only for the three near-surface cell rows that can be affected (ground + the two foliage rows), cutting that cost by ~120x; the ignite/explode logic and the strike-eligibility gates are byte-identical. Also documented honestly in the README: the Extreme/Quality/Balanced/Performance presets only scale HDR/bloom (display side) and cannot relieve a simulation-bound frame — at factory 2000x300 × ~7 full-grid passes × IterPerFrame the simulation dominates on every device, which is why the presets barely help; the real levers are resolution (setup screen), Iterations Per Frame / Auto FPS Target (Performance folder), and the built-in profiler (`?gpuProfile=1` / `weatherPerformanceReport()`). No frame-rate or visual performance win is claimed — no GPU/browser in this session; the scan gating is a static-review change validated by glslang + suite only. Per the 2026-12-09 scope call, quality-neutral cuts were the agreed ceiling for poor performance; visual-quality defaults were not touched.
- [x] Busters bumped 2026-12-11.21 -> 2026-12-11.22 (sw.js VERSION, every ?v= buster, app-version meta, worker importScripts). Full check-*.js suite re-run after the tree/storm/perf changes: 0 failing files (check-shaders 36/0, check-pwa 164/0, check-sw-offline 35/0, check-trees 35/0, check-tornado 44/0 — the gpu-* files require a GPU and did not run). Honest caveats: no GPU/browser — no frame-rate or visual verification of the tree visibility fix, the rooted-sprite mapping or the strike-scan gating is claimed; the tree visibility analysis is static (band alpha measured from the surface map with PIL; Int8 overflow behaviour is implementation-defined and could differ across drivers) — real browsers should be asked to confirm trees now render; tornado rates remain tuned by inspection.
# December 11, 2026 (round C: coverage-blended canopy + the display-bound reality check):
- [x] **Trees still did not render reliably — root-caused to the hard alpha threshold under minification, fixed.** Round B kept the `if (texCol.a > 0.5)` gate on the canopy. At zoomed-out views the two-cell column occupies ~1-2 screen pixels; without mipmaps the LINEAR filter samples four texels per fragment, so every fragment of the far treeline landed on either side of the 0.5 test and the forest dithered between a couple of visible pixels and none — which is what "the real physical trees still dont appear" looks like. Fix (1): the canopy now composites as coverage, exactly like the smoke/cloud path in the same shader — `blendedOpacity = texCol.a + opacity * (1.0 - texCol.a)`, and the un-premultiplied colour is the coverage-weighted mix of foliage and background (identical to before at texCol.a == 0 and == 1; at partial coverage the fragment keeps a fraction of foliage instead of dropping out, and the accumulated lightning behind the canopy is attenuated by the same coverage factor). FIRE_FOREST and the snow-capped FOREST_MIX foliage get the same treatment. Urban/industrial foregrounds are deliberately untouched. Fix (2): the surface texture map now uploads with a full mip chain (`generateMipmap` + `LINEAR_MIPMAP_LINEAR`, magnification stays LINEAR on the base level) — legal in WebGL2 for the 2048x1280 non-power-of-two map, and it turns the minified canopy footprint into a stable alpha average instead of per-pixel dither. `tests/check-trees.js` re-pinned and extended (coverage-blend pin, mip-chain pin); suite 85/85 green, check-shaders 36/0 (glslangValidator reinstalled --no-save; the cached /home/user copy was gone).
- [x] **"Changing sim resolution barely takes effect" — the display-bound reality documented honestly.** The full-canvas FP16 chain (sky pass, realistic scene pass into the HDR target, a ~10-level bloom pyramid at the full-quality setting — bright pass plus up/down draws at canvas scale, and the post pass) does not scale with sim resolution, and on weak/shared-memory GPUs it can dominate the frame. Round B's README claim that this is impossible was written from inspection, not measurement, and the reporter's experience disproved it on their device; corrected in the README "About the Quality presets" section to state plainly that which side dominates is machine-dependent, and that the in-app profiler is the arbiter: `?gpuProfile=1` (a Performance report button appears bottom-right, works on phones) or `weatherPerformanceReport()` in the console — read `sky`/`scene`/`bloom`/`post` vs `simulation batch`. If the display side dominates, the honest lever on a weak machine is HDR Render Scale / Bloom Quality or the Balanced/Performance preset (user-selected; the full-quality factory default is unchanged per the standing round-2026-12-09 constraint); if the simulation dominates, resolution/IterPerFrame/Auto FPS Target are the levers. No perf code was shipped this round beyond the tree work — no frame-rate win is claimed, none was measured, and no config-independent, quality-neutral canvas-side cut of significance was found on inspection (HDR + bloom are exactly what the user-facing presets already scale; the context is already antialias:false/desynchronized:true/powerPreference:'high-performance'; the ambient pyramid is sim-res sized and already at half rate; the bloom pyramid and coverage targets are feature work, not waste).
- [x] **Honest expectation set on what "trees appear" means at full-world zoom.** Trees are 80 m in a 12 km-tall world (~2 px per cell at zoom 1 on a 1080p display), so at the default overview the forest can only ever be a thin dark fringe above the ridgeline; buildings are visible there only because they are 400 m. The coverage + mip fix makes that fringe stable and the silhouette grows correctly with zoom (zoom toward the terrain for full conifers). Whether vegetation >= 51 exists in a given column at all still depends on the generated world: the generator writes vegetation = 110 - y*2 + noise*150 (falls off with altitude), so mountain tops, snowline and alpine worlds are bare by design, and a lowland/coastal world shows the densest forest. If the reporter's world is high-alpine, no display fix can put trees there without redesigning the world generator (not done without approval).
- [x] Busters bumped 2026-12-11.22 -> 2026-12-11.23 (sw.js VERSION, every ?v= buster, app-version meta, worker importScripts). Full check-*.js suite re-run: 0 failing files (85/85), check-shaders 36/0.
- Honest caveats: no GPU/browser in this session — there is no frame-rate or visual verification of the coverage blend, the mip chain or the tree pass, and no profiling data from the reporter's machine has been received yet. The FOREST band alpha was measured statically with PIL in the prior round (transparent rows 0-75, ramp 76-175, opaque >= 176); the coverage change is output-identical at alpha 0/1 and strictly smoother in between, but it has not executed on any GPU. The user must confirm on their device with a lowland world: expected tell-tales are (a) a stable dark-green fringe with conifer tips above the ridgeline at overview zoom, (b) full two-cell conifers when zoomed to terrain level. If trees still do not render in that configuration, the remaining suspects are the world generator's vegetation tier (see above) and stale cached assets — hard-reload / clear the service-worker cache and retry. The perf lever on the reporter's machine remains unverified until a ?gpuProfile=1 report is captured.
# December 12, 2026 (flat minimal UI + vortex condensation fix + exhaustive lag audit):
- [x] **The UI is flat and minimal — no animations of any kind.** The Aero glass layer is replaced: solid fills, hairline borders, one accent colour (#1a6fb4), system typefaces. aero-ui.css rewritten flat: no gradients, no backdrop-filter (the menu previously re-blurred a 22 px saturated backdrop on every repaint), no box-shadow/text-shadow/drop-shadow, a global `animation:none !important;transition:none !important` backstop. index.html inline styles: all 7 transitions removed (menu pages, loading screen, loading bar, toast, performance tooltip, weather-station hint) and the station-marker text-shadow; menu page switches snap instead of sliding 14 px. aero-ui.js no longer schedules any Web Animations — entrance fades, staggered row reveals, hover/click brightness pulses and the deny glow are deleted; sounds, the folder accordion, true hide/show and the H shortcut remain (audio is not motion). Reduced-motion CSS guard removed (nothing left to reduce). tests re-pinned to the flat contract (check-aero-motion-shadows, check-aero-ui, check-aero-window); the legend colour scales stay (data graphics, not chrome).
- [x] **Tornado-driven cloud growth is capped at its fuel.** The vortex condensation in the boundary pass ran at condenseRate = 0.030 per iteration (15x the background over-saturation path) with dryness = clamp(TOTAL * 0.30) saturating at 3.33 g/kg — full strength in essentially every moist storm, converting vapour to cloud nearly instantly across the vortex core. Now condenseRate = 0.010 and dryness ramps against the local saturation capacity (0 below 30% capacity, half at saturated, full only above ~saturated), so only genuinely supersaturated fed storms condense at full weight; the uncondensed-vapour cap is unchanged. tests/check-tornado.js re-pinned (rate pin + capacity-ramp pin replacing the TOTAL*0.30 pin).
- [x] **Lag audit round — every known culprit inventoried with file:line anchors** in docs/expensive-effects.md (new "Update 2026-12-12" section): display-side fill (scene pass, bloom pyramid at 100% default, post/FXAA, ambient pyramid at half rate, zoom-supersample/Super Sharp opt-ins), the simulation core (~7 full-grid passes x IterPerFrame, 600k-droplet transform feedback per iteration, 10k charge particles), CPU/JS/DOM (station cards 10 Hz, clock/FPS on-change writes, per-frame updateDiagnosticOverlays, fenced readbacks), the UI paint/compositing costs removed this round (backdrop blur, gradient frames, box-shadow layers, Web Animations, transitions, text-shadows), the rotation-time FBO re-allocation in resizeSimulationCanvases, and the honest landscape note: there is no orientation-dependent code path; canvas is CSS pixels x getRenderPixelRatio() (1 unless Super Sharp), so a landscape phone differs only by viewport area + browser-chrome collapse + sustained fill-rate pressure; rotation re-creates the HDR target and bloom pyramid per resize. Software-rendered WebGL (SwiftShader/llvmpipe banner) remains the one cause that lags identically everywhere. Factory defaults unchanged by explicit user decision (100% HDR / 100% bloom / Bloom Effects on — user chose "keep"); presets and sliders remain the lever on weak machines. 2dweathersandboxv3.zip (~21 MB, tracked) flagged as a candidate for untracking — not touched without approval. No frame-rate or visual claim is made — no GPU/browser in this session; the user must verify on-device (phone, landscape) and report ?gpuProfile=1 output.
- [x] Busters bumped 2026-12-11.23 -> 2026-12-12.24 (sw.js VERSION, every ?v= buster, app-version meta, worker importScripts). Suite re-run after the flat-UI and tornado changes — see the round results below.

# December 12, 2026 (niels747 interface round + vortex cut + lightning fires):
- [x] **JS-approval-free UI direction reversed by user brief**: the entire Windows-7/Aero chrome AND the flat minimal layer it became are replaced by the niels747 upstream interface — fixed translucent dark nav, one scrolling Arial page, upstream single-page flow (no choice→settings step), `#007bff` Create New Simulation, upstream Load Save File row, translucent white panels (rgba(255,255,255,.1), 12 px radius, real shadows), fadeIn/0.3 s transitions, always-visible nav. Fork extras folded into the same family (performance estimate, Install App, tool notes, legend scales kept as dataviz, weather-station chrome, dark translucent in-sim chips). Control panel is stock dat.gui (H key, stock close behavior; re-skin, reopen chip, accordion and sound cues all removed). UI sounds removed entirely (resources/sounds/ui/*.wav + tools/synthesize-ui-sounds.js deleted, precache cleaned). busters 2026-12-12.24 -> 2026-12-12.25.
- [x] **Tornado vortex condensation cut harder** (user report: still condensing too much): condenseRate 0.010 -> 0.004; dryness ramp now 0 below 90% saturation capacity, half at 120%, full at 150% (was 30%-capacity ramp reaching full at ~143%). tests/check-tornado.js re-pinned (rate pin + ramp pin).
- [x] **Lightning direct-strike fire discipline**: ground-reaching strikes in the tree's column always consume the crown (VEGETATION=0); only ~1 in 10 (non-burst, WALLTYPE_LAND) also set WALLTYPE_FIRE via stable per-strike hash (strikeFireHash = random2d(strike.xy*3.317 + vec2(0.13,0.71)) < 0.1); superbolt/hyperbolt bursts (meta.w >= 0.5) NEVER ignite — crown blown apart. Fire spread mechanics (adjacency ignition) intentionally untouched. tests/check-trees.js re-pinned (hash capture, 1-in-10 guard, burst-never-fire, default-destroy).
- [x] **Approved caveat fixes**: 2dweathersandboxv3.zip untracked (git rm --cached; stays on disk; .gitignore already covered it — fresh clones stop downloading ~21 MB); pre-existing doubled </div> gone with the markup rewrite; jsdom reinstalled with --no-save and the DOM-level checks run again (tests/check-niels747-ui.js, replacing the three aero test harnesses — parse cleanliness incl. no duplicate ids, loading-screen start/complete/cleanup, all required control ids); README/TODO/expensive-effects updated; sw.js precache cleaned of aero-ui assets and UI wavs.
- Honest caveats: no GPU/browser in this session — no frame-rate or visual verification of ANY of it (niels747 paint delta, chip blur, stock dat.gui, shader changes); jsdom/static validation only; real device + ?gpuProfile=1 remain the arbiter. Factory Full Quality 100/100 kept by explicit user decision. Suite re-run: 84 files green (check-startup, check-pwa, check-niels747-ui, check-tornado, check-trees, check-search-indexing, check-shaders/glslang 11.7.0 clean). GPU regression tests not runnable here.

# December 12, 2026 (round 3: niels747 loading bar + panel clock + LAN folder, charge signs, treeline boundary):
- [x] **Loading screen reverted to the upstream niels747 original** (user brief): full-width gray strip 400px down the page, green fill with the percentage on the strip itself, black caption underneath with the current task — no panel/blur/glow/chrome. The intro page is removed up front and the body painted black while it runs, as upstream does. Fork keeps: id/class for tests, aria-progressbar, clamped percent, red-strip error state, is-loading cleanup. index.html ships no loading-screen CSS at all (inline styles, like upstream).
- [x] **"Exclusive Features" folder removed** (user brief): the LAN-share toggle (shareWeatherDataToLan) and its read-only LAN Share Status line moved into the Advanced folder; docs updated (README references). No functionality lost.
- [x] **Simulation clock restyled as a niels747 panel** (user brief): translucent white panel (rgba(255,255,255,.1), 12px radius, upstream shadow, Arial, fadeIn entrance) instead of the dark HUD chip; zoom 0.88 kept; FPS good/warn/poor color hints kept; other in-sim chips stay dark for contrast against bright cloud tops.
- [x] **Charge particles render as +/− charge signs** (user brief, "more recognizable"): the display fragment shader draws a horizontal-bar minus for graupel (negative, amber) and a plus for ice crystals (positive, cyan-white) — the sign of the carrier IS the sprite; near the breakdown floor the sign still flares toward white; per-particle shimmer and the charge^2 energy curve kept; glyphs sized to read once the camera is a few cells out on the mixed-phase layer. Vertex glintSize -> glyphSize. Tooltips/README/tests re-pinned.
- [x] **Vegetation boundary that hid tall trees fixed** (user-confirmed option): the crown stretch factor (0.72) sampled sub-texture pos.y below the FOREST band's silhouette boundary at high vegetation — at vegetation 127 it targeted pos.y = 0.28, two hundredths into the band's guaranteed-transparent sky rows, and at veg >= ~100 the upper crown faded through the sparse spire ramp into invisibility. The stretch is now pinned to the measured silhouette boundary (treeTipsPos = 0.31, FOREST transparent rows 1024-1183, SNOW_FOREST transparent rows 1536-1693, alpha ramp across 1184-1352 and 1694-1862); at no vegetation level is a sky row ever sampled, and the vegetation-scaled height (0.45..1.0 of the window) is unchanged. tests/check-trees.js re-pinned (boundary anchor pin, silhouette-unchanged-height pin). check-trees 40/0. World-gen vegetation altitude falloff (bare ridgelines above ~2.2 km) and the two-cell canopy cap are untouched — offered as alternatives, user picked the treeline fix.
- [x] Busters 2026-12-12.25 -> 2026-12-12.26 (sw.js VERSION, every ?v= buster, app-version meta, manifest). Suite 83/83 green with jsdom + glslang 11.7.0 (--no-save).
# December 12, 2026 (temporal ghost frames when zooming + lag triage):
- [x] **Ghost / frozen-frame artifacts when zooming out or panning past the boundary fixed in the temporal paths.** The post pass computed a full world-space reprojection for the motion-blur shutter (unproject through the current view, backtrace the fluid advection, project through the previous view) — but both temporal consumers then sampled `historyTex` at the *current* fragment's UV: the motion-blur "two-frame exposure" did `mix(outputCol, texture(historyTex, texCoord).rgb, strength*0.5)`, and the TAA neighborhood-clamped history did the same. Once the camera moved, the same screen UV was a different part of the world, and the stale previous frame was blended in on top — the "frozen" ghost frames users see on camera moves, worst at the zoom-out extremes and past the world border (the history sampler is clamped to the edge, so edge columns were dragged into the view). The reprojection is now computed once in a shared pre-pass block; the shutter, the TAA history tap and the temporal exposure all sample at the reprojected, advected position. An out-of-bounds result (reprojected position falls outside the world/screen — i.e. nothing valid to sample) skips the history blend instead of clamped-smearing the border. Wrapped worlds keep the periodic fract path, where the reprojected position is always in-bounds. A stationary camera reduces to `historyUV == texCoord` — the old still-image behaviour is unchanged. TAA now also reprojects its history by fluid advection (previously it sampled the same UV and relied on the neighbourhood clamp alone). tests updated to pin the reprojected taps (check-bloom-motion-quality, check-realtime-cycle-motion-blur, gpu-motion-shutter synthetic-shader harness declares the shared pre-pass). glslang-validated.
- [x] **Motion blur at 0% Strength no longer pays for a pass it can never use**: with Motion Blur enabled but Strength 0 the extra full-screen render and the canvas→capture copy fed a history no consumer could sample (the shutter requires strength > 0 and the temporal exposure is strength * 0.5). Both are now skipped at Strength 0; the next frame with Strength > 0 automatically restarts from an invalid history. No visual change at any setting; the default (motion blur off) path is untouched.
- [x] **Lag triage — part one shipped, part two needs device data.** Shipped: the Strength-0 capture-pass removal above. What was NOT done: any factory-default quality change (Full Quality 100/100 stays by explicit user decision), and no FPS claim — there is no GPU/browser in this environment, so nothing about frame rate has been measured or is claimed. The factory-default path carries no temporal accumulation at all (TAA/motion blur ship off), so if ghosts persist on an unmodified default session after this update, the cause is elsewhere — saved settings round-trip through localStorage, so a Motion Blur or TAA toggle from any earlier session is the prime suspect (the Performance folder shows a "Custom" preset then). What is needed to finish: a real-device run with `?gpuProfile=1` (Performance report button) in the laggy state — per-stage GPU times (sky/scene/bloom/post/simulation batch) and whether SwiftShader/llvmpipe is in play (the on-screen banner names the rasteriser) — before any further lag cuts are made or claimed. docs/expensive-effects.md and the README "Investigating lag on a device" section document the procedure.
- Caveats: no GPU/browser here; shader compile verified via glslangValidator (tests/check-shaders 36/0) and the suite 83/83 green; paint/frame-rate verification is the user's device run. Busters 2026-12-12.26 -> 2026-12-12.27 (sw.js VERSION, every ?v= buster, app-version meta, manifest).
# December 13, 2026 (on-device profile triage: a phone in portrait):
- [x] Analyzed the user's first real-device `?gpuProfile=1` report (canvas 360×769 portrait, 400×300 grid, IterPerFrame auto-throttled to 1, Full Quality defaults, zoom 1.0001, no supersample/upscaling/AA/motion blur, precipitation + sound on, empty stations/rods). Findings: display-fill-bound, not simulation-bound — scene 30.4 ms (max 30.55), post 4.97, bloom 1.90, sky 0.93, ambient blur 2.78 (half rate) vs simulation ≈ 10.3 ms; frame interval median 18.0 ms (≈55 FPS), max 256 ms; CPU frame median 3.3 ms; timer queries supported, zero disjoint samples. The actionable levers are HDR Render Scale 75%/50% (scene pixels ×0.56/×0.25; the Bloom chain and bloom FBO sizing follow), the Balanced preset, Bloom Quality/Bloom-off, and Auto FPS Target 60; simulation resolution cannot fix this frame. Spatial Upscaling 67% is called out honestly as ambiguous (scene ×0.44 vs post pass 5× source-mapped taps) and must be A/B'd on the device, not assumed. The 74 ms lightning-download max aligns with the 256 ms frame spikes; fence-polling is already never-wait and the stall is driver-side — no JS change made without user approval of the cadence/latency tradeoff (thunder + superbolt shake read off that path).
- [x] docs/expensive-effects.md gained “Update 2026-12-13 — measured profile” with the full numbers table, diagnosis, caveats (timer-query trust, tbDR flush note, sum > interval) and lever order; README’s perf section references it and reprints the short form. No shader or JS changes this round — the scene pass is intentionally dense and cannot be cut blind; paint and frame rate remain the user’s device arbiter; factory Full Quality defaults untouched by standing user decision. docs/ is not precached; busters unchanged (2026-12-12.27).
# December 13, 2026 (ghost round 2: emitted-light UB, adaptive upscaling, clock to nav style):
- [x] **"Still seeing leftover frozen frames when zooming out (horizontal wrap)" — round 2 of the temporal-ghost hunt.** The on-device profile showed the user's saved settings have motionBlur/TAA/zoom-supersample all **off**, so the round-1 temporal-history fix is a no-op for that session: on the factory default path every attachment and the canvas are rewritten every frame (fullscreen passes, no discards, the clear-eliminations audited in 2026-12-11) with ONE exception found by audit: `lightingShader.frag` declared `layout(location = 1) out vec4 reflectedLight;` and accumulated into it (`reflectedLight.rgb += …`) **without ever initializing it**. An out variable has no defined start value in GLSL — the attachment (the shared emitted-light target used by both light ping-pong framebuffers, feeding the ambient pyramid) could legally retain the previous content mixed into the accumulation, leaving stale lightning glow in the ambient light forever (the classic “frozen” residue this reports describes). Fixed: `reflectedLight = vec4(0.0);` at the top of `main()` (alpha stays 0; it is never written — readers sample RGB only). Lightning timeline untouched (light accumulation, not strike timing). glslang-validated; tests/check-frame-waste.js re-pinned (asserts the initialization).
- [x] **Spatial Upscaling (67%) reconstruction improved (user brief: “make upscaling more better and accurate”).** The old bounded unsharp used a fixed 0.22 Laplacian tap on every neighbourhood — flat gradients still got pushed (subtle halos) and real edges were capped. The reconstruction now uses a contrast-adaptive strength `0.55 * smoothstep(0.02, 0.20, localContrast)`: zero sharpening on near-flat neighbourhoods, up to 0.55 on strong edges, still clamped to the local min/max (no HDR-core overshoot, no ringing on gradients). Source stays the 2/3-rendered HDR target (saved settings/scales untouched), still opt-in and still off by default. tests/check-spatial-upscaling.js re-pinned. README updated. No paint/FPS verification in this environment — appearance is the user's device to judge.
- [x] **Simulation clock restyled to the upstream niels747 fixed top nav family (user brief: “revert the clock gui back to niels747”).** The white translucent panel + border-radius + `--shadow` is replaced with exactly the nav tokens: `rgba(0, 0, 0, 0.13)` background, `backdrop-filter: blur(10px)`, `box-shadow: 0 2px 10px rgba(0,0,0,0.3)`, no radius, white Arial, fadeIn entrance, same position/zoom 0.88, FPS color hints unchanged. tests/check-niels747-ui.js re-pinned (asserts the nav tokens, incl. the absence of border-radius).
- Caveats: no GPU/browser here — no paint or frame-rate verification; the ghost fix is a static-analysis correctness fix for a UB, not a measured perf change; if ghosts persist on-device after this build, send `?gpuProfile=1` again and a description/screenshot of exactly which region stays frozen (it would then point beyond the lighting/emitted-light chain). Busters 2026-12-12.27 -> 2026-12-13.28.
# December 13, 2026 (device-independent lag hunt: factory Auto FPS Target 120 -> 60):
- [x] **"Find the source that still very laggy regardless of what phone or PC I use" — code audit results.** No per-frame CPU/JS smoking gun exists: the frame loop queues rAF first, exceptions cannot kill it (120-strike error overlay); all readbacks (station, CAPE hover, ambient audio, lightning sound/superbolt/rod-capture, tornado scan, particle counter) are fence-polled PIXEL_PACK_BUFFER paths harvested by a never-wait poll; sounding graph repaints at 5 Hz, station cards at 10 Hz, clock/DOM writes change-gated, fullscreen sync change-gated, uniform locations WeakMap-cached, ambient blur pyramid already at half rate; resize re-creates HDR/bloom FBOs only on actual flips. The simulation core is ~7 sim-res full-grid passes × IterPerFrame (auto-throttles down on slow devices) and the dropped-frame path is measured display-fill-bound (phone `?gpuProfile=1`: scene ≈ 30 ms anomaly, post 4.97 ms, simulation ≈ 10.3 ms — see "Update 2026-12-13" in docs/expensive-effects.md). The one structural, device-independent cost is the Full Quality display chain itself: the realistic-display scene pass (35 texture/texelFetch taps per pixel, 1668-line shader) at hdrRenderScale 1.0, plus the 100% bloom pyramid (~11 RGBA16F mip levels, blur down + additive upsample every frame, ~2.7x base-resolution pixel work), plus the post pass — all at canvas pixel count, every frame, on every device. That is the "every device lags" mechanism; it cannot be cut further without lowering the resolution or dropping bloom, which are the user-facing presets/sliders the standing Full Quality decision deliberately keeps.
- [x] **Factory Auto FPS Target changed 120 -> 60** (the one default change the user approved this round): `guiControls_default.autoFpsTarget` and the invalid-value fallback in `setupDatGui` now ship '60'. A 120 target told the auto-iterator to chase a frame rate a 60 Hz display cannot reach (the startup ceiling probe already clamps that) and, on 120 Hz+ displays, to keep ramping IterPerFrame to maximum GPU load; 60 is the honest target for the common 60 Hz case and for thermally limited laptops/phones (less ramp-up on big screens, same sim pacing on 60 Hz panels). Saved settings are untouched (defaults fill missing keys only); 120/144/165/240 remain selectable; 'Unlocked' unchanged. README and docs/expensive-effects.md updated to state the new default. docs/ note in the measured-profile section recommending 60 now matches the factory default.
- What was NOT found (checked and cleared): any remaining synchronous per-frame readPixels; any full-screen pass outside scene/bloom/post/sky/ambient; a device-independent GC storm (per-frame allocations are confined to off-frame polls and the fence-harvested station path); any loop in boundary/advection/lighting shaders beyond the LIGHTNING_SLOTS=6 scan and two small rod/tornado loops (GPU-trivial).
- The one lag cause that is *identical on every device by construction* remains software WebGL (SwiftShader/llvmpipe): the built-in startup banner and console warning (app.js, WEBGL_debug_renderer_info check) name the rasteriser — if both the user's phone and PC lag identically, check for that banner / chrome://gpu (or about:support) first; no code can make CPU-rasterised RGBA16F full-screen passes fast. The user was asked whether the banner appears (answer: unsure), and to capture `?gpuProfile=1` on the PC (answer: rather diagnose from the code — recorded here so the next round knows the PC profile was never captured).
- Caveats: no GPU/browser in this environment — nothing above is measured; the fps60 change is a targeting/thermal default, not a measured frame-rate win, and it does not reduce per-frame fill cost (the Full Quality chain is deliberately unchanged by standing user decision). Frame rate on any given device is the user's device to report. Suite run after this round: all 83 tests/check-*.js exit 0 (859 named assertions passed, zero failures); glslang-verified shaders unchanged this round; node --check clean on app.js/sw.js/lightningGenerator.js. Busters bumped 2026-12-13.28 -> 2026-12-13.29 (sw.js VERSION, every ?v= buster, app-version meta, manifest). Lightning readback cadence, lightning timeline, factory Full Quality and saved settings: untouched.
# December 13, 2026 (Mali/PowerVR precipitation round: fixed-point blend fallback):
- [x] **"Precipitation does not work at all on Mali and PowerVR GPUs" — root-caused as far as static analysis can, fixed on the strongest lead, pending device verification.** User-reported on Mali G610, G57, G52 and PowerVR GE8320 and Mali G720 (many devices, all identical: nothing forms). Every affected device takes the same code path — when `EXT_float_blend` is absent (it is absent on these GPUs), the precipitation feedback/deposition/rain-accumulation attachments were allocated as RGBA16F and blended with `ONE, ONE`. Half-float attachments are not blendable there (WebGL2 only requires float blending with `EXT_float_blend`; normalized fixed-point formats are the blendable ones), so the feedback write is undefined/unsupported: droplets never accumulate, rain never forms, and in the worst case the draw is rejected outright (nothing renders, transform feedback never runs — total failure, consistent with the report). The fallback is now **signed normalized 16-bit fixed-point** (`RGBA16_SNORM` + `gl.SHORT` uploads), which is blendable in core WebGL2; the shader (`shaders/vertex/precipitationShader.vert` via `shaders/common.glsl` `PRECIP_FIXED_*` scales) divides every channel by 64 before storing, and the consumers decode it back to model units: `boundaryShader.frag` (heat/vapor/mass/coalescence/deposition), `lightningLocationShader.frag` (strike count + intensity from the (1,0) corner cell), `universalDisplayShader.frag` (`fixedPointScale` uniform, per display mode), the station rain-gauge readback (`decodeFixedPrecipitationAccumulation`, `gl.SHORT` readPixels) and the debug `logSample()` dump. The 1×1 charge-separation feedback is unchanged (still RGBA16F when float blending is missing; it is off by default, fails soft, and converting it is a separate model-level change — see follow-ups).
- Perf change riding on the fallback (visual-neutral, no settings/default changes): the fixed-point path renders precipitation feedback with a **4-pixel splat instead of 12** (`preferredPrecipPointSize`, float-blend devices keep 12). Contributed mass is conserved exactly (the shader already divides by pntSurface); only the sub-splat resolution changes, and it cuts covered fragments 9× on exactly the GPUs that were failing. 600-iteration precipitation count cadence, lightning slots, physics constants and the gauge sampling cadence are untouched.
- [x] Rain gauges on the fallback: the accumulator readback is now typed `Int16Array` + `gl.SHORT` (the only legal readback type for SNORM), decoded by `decodeFixedPrecipitationAccumulation` (positive deposition half × 64 / 32767); very intense bursts saturate at 64 deposition units per cell between samples (documented in README).
- [x] `tests/check-gpu-portability.js` re-pinned for the fixed-point contract (internal formats, SHORT readbacks, decode uniforms in boundary/lightning/display shaders, scale constants, splat-size gate). All `tests/check-*.js` exit 0 after the change. glslang-validated. The SwiftShader GPU suite (`tests/gpu-precipitation-fastpaths.js` etc.) could NOT run in this environment (the bundled Chromium needs libnspr4/libnss3, which cannot be installed here without root); the parity fixture only exercises `fixedPointFeedback == false` semantics, which are unchanged by construction — but it is not evidence for the new path.
- Caveats (read before trusting this on-device): (1) **No affected GPU exists in this environment — the fix is reasoned from the WebGL2 format rules and the cross-device failure signature, not verified on Mali/PowerVR hardware. The user has agreed to test on the affected devices; that run is the arbiter and will decide whether a further step (e.g. an RGBA8_UNORM last-resort fallback, or a capability probe that visibly reports a broken precip path) is needed.** (2) If a driver instead errors on SNORM blending, the precipitation framebuffer completeness check fails at startup with the existing “Precipitation framebuffer is not supported…” error — loud failure, never silent. (3) Deposition saturates at 64 units per cell per sample window; rain gauges under-report beyond that (rate window, not totals). (4) The debug console `logSample()` now decodes SNORM; other `DISP_PRECIPFEEDBACK_*` debug displays scale correctly. (5) `physics/chargeSeparation.js` 1×1 strike feedback remains RGBA16F under the same condition — when the Physics > Complex Charge Separation toggle is on (it is off by default), that path needs the same treatment; the legacy lightning trigger (default) is unaffected. (6) No frame-rate or "now works on Mali" claims until the device run. (7) Full Quality defaults untouched; factory defaults untouched; no saved settings flipped. Busters bumped 2026-12-13.29 -> 2026-12-13.30.
- Follow-ups recorded, explicitly not done: fixed-point treatment for the charge-separation and charge-particle 1×1 strike feedback targets (both are opt-in Physics toggles, off by default, and fail soft when the framebuffer is incomplete); a dynamic “can we actually blend SNORM here” startup probe that warns visibly instead of relying on the completeness check; device validation of SNORM blendability on the five named devices; then a targeted README re-wording.
# December 13, 2026 (round 2: RGBA16_SNORM rejected on-device — probed fallback ladder):
- [x] **Field report after the PR #206 merge: "error: Precipitation framebuffer is not supported at this simulation resolution."** The 16-bit SNORM precipitation framebuffer was not renderable on the user's device (this is exactly why RGBA16_SNORM renderability cannot be assumed — WebGL2 does not require it; 8-bit normalized formats are the guaranteed-renderable/blendable core set). The fix is a **probed fallback ladder** chosen at startup with a 1x1 framebuffer probe before any real allocation: EXT_float_blend -> RGBA32F (unchanged); else probe RGBA16_SNORM (scale 64, 4 px splat, the PR #206 path); else probe **RGBA8_SNORM** (last resort: per-channel encode scales — mass 8, heat 2, vapor/intensity 4, deposition 12 — and 1 px splat, sized so a smallest surviving droplet's per-fragment mass increment rounds above half a quantization step; deposition resolution 12/127 per step); else the existing startup error (unchanged message and behavior). Encode/decode scales moved from compile-time shader constants to uniforms (`precipFixedChannelScales` vec4, `precipFixedDepositionScale`), so one shader source serves both fixed-point tiers; consumers (boundary, lightning slot manager, universal debug display, station gauge readback via gl.BYTE/Short, debug logSample) read the same runtime values. Tier table is data-driven (`precipitationFixedTiers`).
- Caveats: the 8-bit tier is engineered from rounding arithmetic (values above), not from hardware experience — **neither tier is verified on the affected device; the Arena preview is the test bed. If the 8-bit tier also fails there, the remaining honest outcomes are (a) a true last-resort RGBA8_UNORM path with saturation at 1.0 and sign loss, or (b) dropping the feedback loop for a TF-only fallback, or (c) accepting the startup error with a clearer per-device message — the decision needs the user's next device result.** No frame-rate or correctness claims before that run. Rain gauges under-report drizzle below ~0.09 deposition units per step at 8-bit; intense bursts saturate at 12 units per cell per sample window (vs 64 at 16-bit). Full Quality defaults and saved settings untouched; count cadence and lightning slots untouched; busters bumped 2026-12-13.30 -> 2026-12-13.31.
- [ ] Next: user retests on the affected Mali/PowerVR/Apple device. If the 8-bit tier engages (console warning says "8-bit signed normalized fixed-point"), check rain forms, gauge readings move, debug precipitation displays show activity. Report the exact device/browser and which tier engaged; merge only after device confirmation.
# December 13, 2026 (round 4: field report #2 — same error with the .31 build; UNORM last-resort tier + MRT-exact probe):
- [x] **User retested the merged .31 build live from GitHub Pages (sw.js confirmed at the time of writing: v2026-12-13.31 deployed) and reports the identical startup error "Precipitation framebuffer is not supported at this simulation resolution."** So the probed ladder did not rescue the device: EXT_float_blend is absent AND both SNORM tiers failed — either rejected by the 1x1 probe, or passed the probe and then failed the real three-attachment MRT framebuffer (the old probe only tested COLOR_ATTACHMENT0 on a single attachment, which is not what the precipitation framebuffer creates — three same-format attachments with drawBuffers([0,1,2])).
- Fix A (probe fidelity): `probeFixedPointTarget()` now creates the SAME three-attachment, same-format framebuffer the precipitation FBO uses (three textures, attachments 0-2, drawBuffers([COLOR_ATTACHMENT0..2]), then FRAMEBUFFER_COMPLETE query) at 1x1. A probe pass now predicts the real FBO instead of single-attachment renderability. Console now logs one line per tier (`Precipitation framebuffer probe: RGBA16_SNORM -> ok|NOT renderable`) plus, on total failure, a console.error naming every rejected tier before the thrown error — the next device run will show exactly which configurations the driver accepted, no guessing.
- Fix B (third tier, the one honest fallback that cannot share the SNORM failure mode): **RGBA8_UNORM + UNSIGNED_BYTE**, the guaranteed-renderable, always-blendable 8-bit normalized format in WebGL2. Encode is the same `value / scale` as the signed tiers accumulated with ONE+ONE — there is deliberately NO encode bias anywhere, because a per-splat bias would be added by the additive blend and could never be subtracted back out (a biased encoding was prototyped, analyzed, and rejected before it could ship). Physical zero == stored zero in every tier; blending is exact for non-negative splats. Accepted sign loss: negative feedback splats (evaporative cooling / vapor uptake) clamp to zero on this tier only — the rain/mass/deposition signal is exact; only the signed heat/vapour exchange is approximate. 8-bit quantisation identical to RGBA8_SNORM (scales mass 8 / heat 2 / vapour-intensity 4, deposition 12, 1 px splat, denominator 255).
- Diagnostic change: the tier-unavailable path now prints `console.error('Precipitation framebuffer fallback unavailable: this driver rejected every fixed-point tier (RGBA16_SNORM, RGBA8_SNORM, RGBA8_UNORM).')` before throwing the same user-facing error — if the report comes back with this line, the next step is the structural fallback (TF-only, no precipitation feedback framebuffer at all), not another format candidate.
- Readback/decodes updated: station gauge readback accepts the Uint8Array/UNSIGNED_BYTE fixed path (`decodeFixedPrecipitationAccumulation` now allows Int16/Int8/Uint8); debug `logSample()` and gauge console dump unchanged in behaviour (plain scale multiply, no bias). Display-mode fixedPointScale uniforms reverted to plain channel scales. Clear values stay zero for all tiers.
- Caveats: **still nothing verified on the affected device.** If this round fails, the console will finally say WHY (three probe lines + the console.error). The remaining outcomes then: (a) TF-only precipitation fallback (large change, needs its own cautious round, still no sign loss possible), (b) drop precipitation entirely with a visible inline notice instead of an exception, (c) per-device message with the probe log. The decision still needs the device run. Full Quality defaults and saved settings untouched; busters bumped 2026-12-13.31 -> 2026-12-13.32.
- [x] User asked to merge without waiting for the device run; PR #208 merged with this ladder + round 5 below riding on top (see round 5).
# December 13, 2026 (round 5: exact signed UNORM encoding — the sign-loss caveat is gone):
- [x] **The round-4 caveat (“on the UNORM tier negative feedback splats clamp to zero — evaporative cooling is lost”) is fixed, not accepted.** The UNORM tier now splits every signed channel into two non-negative halves in the precipitation fragment stage: attachment 0 R/G = heat+ / heat−, B/A = vapor+ / vapor−; attachment 1 A carries the (non-negative) mass. Additive ONE+ONE blending is exact in UNORM bytes (each stored value is an exact multiple of 1/255 and UNORM addition rounds at byte granularity, so N splats sum exactly, saturating at 255 per channel — the same per-sign cap the 8-bit SNORM tier has); decode is `heat = (plus - minus) * scale`. A biased encoding was formally impossible here (a per-splat bias is added by the additive blend and can never be subtracted back out; a count-channel unbias was prototyped, then rejected in-place because the two halves of a signed channel share [0,1] and any bias, however small, consumes range per splat and clips at N≥2). Mass needed no split (non-negative); the corner lightning mailbox (position.x, position.y, compact count, intensity) is non-negative on every channel and keeps the plain scale-only encoding of the SNORM tiers, so the slot manager decode is byte-identical across tiers.
- [x] The fragment stage now also writes fully defined components to every attachment on every path (attachment 1 B and attachment 2 G/B/A were previously unwritten and therefore formally undefined under ONE+ONE; the desktop float path’s RG32F/R32F attachments are now RGBA32F — ≈12 MB more on desktop, zero visual change, gauges read R only).
- [x] Verified by simulation: exact round-trip of mixed-sign heat/vapor/mass splat streams through the byte-quantized chain (max error ~0.003 heat units/splat, accumulating linearly — identical to the 8-bit SNORM tier’s quantization), corner mailbox round-trip (count 1.0 → 1.0), saturation behavior matches the 8-bit SNORM envelope. 8-bit SNORM tiers are byte-for-byte unaffected; 16-bit path untouched; float path untouched.
- [x] Consumer updates: boundary (mass from deposition A × 8, heat/vapor from difference), universal debug display (MASS/HEAT/VAPOR modes read the split halves; uniform `precipFeedbackSigned` + `precipUnormMassScale`), logSample (same split decode; mass from attachment 1 A). Lightning slot manager: NO change (plain channel-scale multiply on every tier by construction). Rain gauge/PBO accumulation: NO change. Display MASS mode gains `precipFeedbackSigned` handling only on the UNORM tier.
- [x] `tests/check-precipitation-unorm-roundtrip.js` added: CPU-pins the split-sign byte arithmetic (per-split encode, saturating ONE+ONE blend at 255, boundary decode) — single-splat round-trip, alternating-sign cancellation, saturation clipping at the documented caps, strike-mailbox round-trip, mass summation. PASS (15/15). The in-browser SwiftShader GPU suite could NOT run here (bundled Chromium needs libnspr4/libnss3, uninstallable without root) — it was not run, and neither is the new test evidence of on-device behavior.
- Caveats: **still not device-verified — the whole ladder remains unproven on the affected hardware.** On the UNORM tier, signed channels saturate per sign at ±2 heat units / ±4 vapor units per cell per frame (identical envelope to the 8-bit SNORM tier; the 16-bit tier is ±64). Per-splat quantization error accumulates linearly with same-sign splats on one cell (≈0.003–0.008 per splat — same class as the 8-bit SNORM tier). No visual-quality or correctness claims until the device run; Full Quality defaults and saved settings untouched; busters bumped 2026-12-13.32 -> 2026-12-13.33.

### 2026-12-14 — Super land wall type; tornado click and variant compiles no longer stall frames
- [x] Super land brush (WALLTYPE_SUPER_LAND = 8, inputType 25): brown land with 10x sun absorption, half the longwave emission (heat kept), 3x rain/melt moisture, 3x evaporation. Fire, lightning-strike ignition and power-line ignition stay ordinary land only. GPU check: 10.02x land's sun term on the real boundary shader.
- [x] Lag: a tornado click reads the ground through a fenced column read and roots the funnel when it lands (the synchronous read stalled the frame for the whole GPU queue, about 0.6–1.0 s in SwiftShader).
- [x] Lag: variant compiles use KHR_parallel_shader_compile when present (non-blocking status poll; full-feature fallback while compiling; realistic fallback keeps SINGLE_MRT layout). Not present on this sandbox's SwiftShader, so the async path is unmeasured on a real GPU.
- [x] Lag: every boundary (32), advection (16) and sky (4) variant is built at load time (loading is ~4 s longer in SwiftShader).
- [x] Open item closed (2026-12-14.22; CORRECTED in .23, the pylon and artificial-strike placements in this entry did not actually place): placement clicks for rods, pylons and artificial lightning read the ground through the fenced column read; refusal rules run inside the callback. Realistic band variants no longer compile on first use: the key drops the urban, runway and vector flags; the eight structural layouts are built at load and the 48 reachable keys are queued, two builds per frame, so a frame never starts a compile (it draws the layout-matched fallback until the key is ready). Urban painting was verified to register (hasUrbanIndusWalls set within one frame); the old readout came from a removed queue variable.
# December 14, 2026 (remaining lag items and smoke readout):
- [x] Realistic display variant key no longer includes the urban, runway or vector flags (their shader code is guarded by wall type or zero-valued uniforms). The frame loop no longer queues variants per flag change; the eight structural layouts (SINGLE_MRT x subsurface split x above-sky split) are built at load with every visual feature on, as fallbacks; the 48 reachable keys (16 masks x canSplit x disableAboveSky, cursor fixing canSplit) are queued and started two per frame, with an unbuilt key queued first when a frame needs it. Load time matched the pre-change build on SwiftShader (13.5–14.6 s vs 13.7 s); an earlier all-at-load version took 27 s and was dropped. Tests: `tests/check-realistic-variant-keys.js` pins the 48-key set; `tests/check-async-variants.js` pins the queue and the eight structural builds.
- [x] Placement clicks (rod, super rod, generator, pylon, artificial lightning) use the fenced column read like the tornado click. The mouse handler ignores return values; the placement check now runs inside the callback. Verified in a live browser: rod placed, overlap and sky clicks refused, pylon placed on land, strike queued then fired.
- [x] Strike loop bound audit: `LIGHTNING_SLOTS` is 6 (common.glsl) and `numLightningSlots` is 6 (app.js). The active-flag fold covers all six. No active-slot list was built: it would save at most five idle texture fetches per pixel and cannot touch the live-strike math that dominates the cost.
- [x] Smoke urban readout fixed: the harness read a queue variable that no longer exists; it now reads the real flags (`U-` after painting). Headless smoke with an urban stroke: urban=true, 1 x EF0, 0 page errors.
- Caveats: SwiftShader only; no real-GPU frame numbers. `spawnTornado` (the direct, non-click path) still reads the ground synchronously.

# December 14, 2026 (placement fix: pylons, strikes and rods were silently dropped):
- [x] Root cause: `pollTerrainColumnReads` re-armed its own 8 ms timer every time it ran, and the frame loop also calls it while reads are pending. Every frame therefore added another timer chain (about 21,000 polls a second in the live app). The flood starved the queued reads, so the callbacks that place pylons, strikes and rods never ran. Now one guarded `scheduleTerrainColumnPoll` owns the timer.
- [x] The fenced read now calls `gl.flush()` after `fenceSync`, so the read is submitted even while the simulation is paused. (This did not fix the failure on its own; kept because the fence needs it.)
- [x] Verified with placed-state checks, not click-only: `gpu-rework-features` now places 2 pylons and 1 span in the live app, refuses open water, and a funnel on the pylon trips the line. `check-async-variants` pins the single-timer rule and the flush. Live artificial strike (SwiftShader, click at sim y 0.17): status goes `Queued: 1`, then back to `Ready` once the stroke fires. Live rod at fy 0.95: rod count 0 to 1.
- [x] Harness repairs (were failing on a missing helper or a stale threshold, not on app bugs): `gpu-adapted-upstream-artwork`, `gpu-lightning-culling-parity` and `gpu-lightning-resolution` now include `sampleArtworkCoverage`; `gpu-zoom-lightning-supersampling` declares the TAA and motion-blur uniforms it copies and cuts `main` at a preprocessor-balanced point; `gpu-scene-fastpaths-parity` clears its framebuffer before each draw.
- [x] Stale thresholds, both reasoned: `gpu-vapor-generator` expects +0.00042 after `6fa437e` cut buoyancy to 0.0045 (buoyancy 0 gives −0.00005), so the bound is 0.0002. `gpu-rework-features` linear bloom at peak 10000 is (10000 − 1.05) × 0.02 = 199.979, so the bound is 199.5.
- [x] Lag: the tornado steering refresh and `spawnTornado` synchronous reads are only fallbacks now (no fence support). The live path uses `requestTornadoSteering` and the fenced placement and scan reads.
- [x] Parity references re-baselined (decision: the tree/colour changes in `6fa437e` and the strike-brightness and class-gain rebalance in `bc05f04` are intended). The four fixtures `realistic-before-{lightning-state,light-distance,clear-air-lightning,scene-fastpaths}.glsl` now copy the realistic display shader at `0317c26`. Caveat: these tests now guard regressions from that baseline; they no longer prove parity with the pre-change path.
- [ ] Not measured on a real GPU: the strike frame cost in `realisticDisplayShader.frag` (six-slot scan while a strike is live). SwiftShader numbers are not valid for this.
- Suite: 39 of 39 GPU tests pass after re-baselining (was 35 before); all 100 `check-*` pass; smoke with `SMOKE_URBAN=1` 0 page errors.

## December 14, 2026 (tornado runaway fix, build .24)

- Root cause of the tornado cloud/velocity runaway: `ensureTornadoDamageTargets()` restored the previous unit's texture onto TEXTURE15 instead of unit 15's own binding. Unit 15 carries `soundingTex` for advection and setup, so the first funnel corrupted advection for the rest of the run. Fixed by saving and restoring unit 15's binding exactly. Pinned by `tests/check-tornado-runaway-guard.js`.
- Second guard: the funnel column's total lift is capped at `max(0.06, 1.5 x targetUpdraft x violentBoost)`. The moist column's latent heat was feeding back into more lift.
- Measured with the spawn probe: top-row vertical velocity 2.72 → about 0.22 over 60 s, no NaN. The cloud column stays about 20 cells wide, and its top plateaus near row 37. Cloud mass still accumulates slowly in that column (about 550 by 230 s), so a precipitation sink may still be wanted.
- Not a bug: the 1000 K cells in the temperature channel are structural integrity markers (buildings, runways, industrial cells) and the snow-melt feedback value.
- Open: the pre-terrain NaN artifacting was not reproduced in a menu screenshot. Steady-state frame gaps after "Simulation ready" stayed at or below 150 ms on SwiftShader (median 16.7 ms). The post-load lag needs a real-GPU profile.

## December 18, 2026 (tornado vapour spread, measured)

- Symptom: a tornado made vapour cover the whole simulation width. Measured with the spawn probe on the pre-fix app.js (`297774f`) and current shaders: 111,875 water cells in rows 2–60 changed by more than 0.05 within 75 s, across all 10 x-bins, with vertical velocity up to 2.14. Cause: the unit-15 clobber, which spread advected values across the grid.
- Current `main` (`d4f6db2`): the same probe shows the change confined to x 800–1200 (the funnel region), with vertical velocity capped at 0.06. Changed cells: 743 at 25 s, 1,988 at 55 s, 3,749 at 150 s. The region is still gaining cloud slowly, which is local condensation rather than domain coverage.
- Control run and funnel-forcing-off run both show a row-1 drift of about 1,700 cells that is ambient (sun and sounding), not tornado-caused. Temperature drift of about −0.25 K is also ambient.
- Still open: the local vapour/cloud growth inside the funnel column. A precipitation or cloud sink is needed if it must plateau.

## December 18, 2026 (cloud mass cap, build .25)

- Funnel condensation now fades out as cell cloud water goes from 0.30 to 0.60 (`condenseRoom`). A rain-out sink removes 5% of the funnel's cloud each iteration, plus a quarter of any excess above 0.40. Condensation and rain-out balance, so per-cell cloud reaches a steady value.
- Measured (spawn 240 s, control has zero cloud): total cloud was 555 at t230 before this change. With the cap it is 28.6 at about t200 (peak cell 0.117), down from 113–142 for the threshold-only variants. Vertical velocity stays at 0.06.
- Honest status: total cloud is still rising slowly (about 10 per 40 s), because the funnel's footprint keeps spreading. The cap reduces growth; it does not prove a flat total. The remaining bound needs a footprint or supply limit, not more per-cell tuning.
- Vapour spread: the unit-15 fix already removed the full-width spread (pre-fix: 111,875 changed cells across all bins; current: confined to x 800–1200). Recorded above.
- Vapour threshold: 0.0002 is what commit `0317c26` set (measured +0.00042 at that commit). Not changed here.
- Load-time NaN/lag: not reproduced on SwiftShader (menu and frame-gap probes); no GPU profile, so no fix is claimed.
- Checks: `check-*` 101/101 pass (check-tornado 58/0 after pinning the new condensation lines). `gpu-tornado` and `gpu-tornado-damage` pass.
- Build bumped `.24` → `.25` across all 20 references (app.js, index.html, lightningGenerator.js, manifest.webmanifest, sw.js).

## December 18, 2026 (vapour threshold and load-time NaN/lag, build .26)

- **Vapour threshold, fixed.** `tests/gpu-vapor-generator.js` bounded the buoyancy push with a tuned number (`vyGain > 0.0002`, picked to sit under the measured +0.00042). The check now measures the push in the same run as an A/B: the shipped `vaporBuoyancy` (0.0045) against the same shader with the constant set to 0, and checks that a 2x constant gives a 2x push (measured ratio 2.0000). No bound was tuned. The rod's water-weight pull is common to both variants and cancels. Measured nominal push +0.00047 (the earlier +0.00042 was the same push net of that pull).
- **Load-time bug found and fixed: sounding forcing with no sounding data.** When the sounding fetch fails (offline, proxy down, no station data), `realWorldSounding_*` stay zero. The advection pass relaxes temperature toward 0 K and humidity and wind toward zero every iteration when `soundingForcing` > 0. The default is 0, so this runs only when the user turns sounding forcing on. Measured with forcing 1 and no sounding, 30 s: before, min temperature 286.5 → 279.7 K and mean 304.7 → 297.0 K; after, flat at 288.25 K and mean 306.49 K. Fix: `soundingRowsValid` is set from the load-time check, and `effectiveSoundingForcing()` returns 0 unless it is true. All four forcing sites use it. Pinned by `tests/check-sounding-forcing-guard.js`.
- **NaN at load: not found.** The texture scan (base, water, light) on the real app read cleanly before the click and at 10–30 s after it: 0 NaN, 0 Inf. The scan's first version reported false zeros because a deleted framebuffer and pending GL errors masked the reads. Both are fixed in the probe, and the temperature stat was checked against a non-zero result (min 288.3 K) before the A/B.
- **Lag: partly characterised, not fixed.** On SwiftShader there is one stall of about 2.6–3.1 s on the first frame after "Simulation ready", before any click. The click-time `startSimulation` is light. Steady frames are a 17 ms median. This is most likely first-draw shader compile or a first readback, but no profile separates them. Needs a real-GPU `?gpuProfile=1` run, so no fix is claimed.
- Checks: all `check-*` pass (check-shaders needed glslang under `node_modules`, now installed). `gpu-vapor-generator`, `gpu-tornado`, `gpu-tornado-damage` pass. `smoke-app-headless` with a tornado: 0 page errors.
- Build bumped `.25` → `.26` in all 20 references.

## December 19, 2026 (tornado reverted to PR #235, build .34)
- Request: revert the tornado back to PR #235 (merged as 15e1192).
- Reverted (in reverse order): #251, #250, #249, #248, #247, #246, #245, #241, #240. Each revert is its own commit on this branch.
- Kept, not tornado physics: #236 (start-up no longer blocked if the tornado rating shader fails), #237 (super land; asynchronous tornado click placement, a lag fix), #238, #239, #242, #243, #244 (lag and placement fixes, vapour threshold A/B, precompile).
- Known consequences: the tornado runaway fix (#240, unit 15 clobber) and the vapour-spread fix (#241) are reverted, so those bugs are back.
- Checks: static `check-*` in the regression set pass (check-tornado includes the #236 start-up check). `gpu-tornado`, `gpu-tornado-damage`, `gpu-waterspout`, `gpu-vapor-generator` pass. `smoke-app-headless` exits 0 with 0 page errors. Tests added after #235 for the reverted PRs were removed by the reverts.

## December 20, 2026 (frame-loop waste hunt, build .43)

Request: "hunt all lagging and lag spikes and frame drops as much as possible."
This round removes per-frame work that only a change justifies, plus one real
mobile resize spike. Nothing here changes what the picture looks like, any
factory default, or any saved setting.

- **Storm/tornado labels wrote the DOM every frame.** `renderStormLabels()` runs
  once per animation frame. With labels off (the default for storm cells) it
  rewrote `stormLabelsLayer.style.display = 'none'` every frame; with a funnel on
  screen (tornado labels are on by default) it rewrote `style.display`,
  `className`, both spans' `textContent` and `style.transform` for up to twelve
  nodes — 36+ style invalidations per frame for text that changes on the seconds
  timescale. Now: the hidden case writes once and then is a pure read, and each
  node keeps a content key (class + title + meta) and a transform key and only
  writes the part that changed. `tests/check-frame-loop-waste.js` runs the real
  function against a counting fake DOM: a steady frame performs **0 DOM writes**,
  a camera move performs **1** (the transform), a hidden layer performs **0**.
- **The diagnostic legend and CAPE tooltip were rewritten every frame.** The
  legend's `hidden` flag and both mode classes were assigned on every frame in
  every display mode (including the default `DISP_REAL`, where the legend is
  hidden), and the tooltip was re-hidden every frame. Both are now gated on a
  mode key / current state; a steady frame touches no DOM here at all.
- **The camera-shake path allocated four objects per frame.** The four shake
  getters each returned a fresh `{x, y}` (plus the combined offset) on every
  frame, whether or not anything was shaking. They now write into shared scratch
  objects — the same numbers, verified against the pinned superbolt curve in the
  new test — and the master toggle still forgets pending shakes the same way.
- **The temporal-view check allocated an array and a closure per frame** for a
  three-number comparison (`.some((value, index) => …)`). It compares the three
  fields directly and updates the previous view in place.
- **Mobile resizes reallocated every render target on every event of the burst.**
  A URL-bar collapse, an orientation change, the visual-viewport event and the
  canvas `ResizeObserver` all feed `scheduleCanvasResize()` on consecutive
  frames, and each pass ran `createHdrFBO()` + `createBloomFBOs()` +
  `ensureLightningCoverageTarget()` — tens of megabytes of texture churn per
  frame of the burst (this is the rotation / URL-bar stutter). The reallocation
  is now coalesced: it runs once, 120 ms after the size stops changing, and the
  browser scales the last frame into the new CSS size while the toolbar is still
  moving. `applySuperSharpDetail` still takes the immediate path.
- **The ambient-sound sample allocator.** `#applyAmbientSoundSample` built up to
  two `Vec2D` objects per sampled column (400 at the widest sample) twice a
  second while the camera is low, to accumulate three stereo gain sums. It now
  accumulates plain numbers; the sums are bit-identical (Vec2D `add`/`mult` only
  ever accumulated), pinned as such.
- **Not touched, deliberately:** the lightning/variant/KTX paths, the HDR and
  bloom scales (factory Full Quality stays by explicit user decision), the
  fenced readback cadence (thunder and shake latency), and the per-frame
  `drawBuffers([...])` array literals (~27 tiny arrays a frame — measured noise
  next to the rest). The 2.6–3.1 s first-frame stall on SwiftShader recorded on
  2026-12-18 is still uncharacterised and still needs a real-GPU profile.
- **Honest caveats:** no GPU or browser exists in this environment. Everything
  above is CPU/DOM/allocator work, executed by the suite against fake DOM/GL
  harnesses — nothing here claims a measured FPS win, and no visual difference is
  expected (none of these paths feeds a shader). The 12 pre-existing `check-*`
  failures on `main` (`check-shaders` needs glslang under `node_modules`; the
  profiler/wall-pingpong/render-resilience pins are stale against later changes)
  are unchanged by this round — the new `tests/check-frame-loop-waste.js` passes
  8/8.
- Build bumped `2026-12-19.42` → `2026-12-20.43` in all 20 references.

## December 20, 2026 (round 2: hover tracking, variant pump, frame-drop accounting, build .44)

Second pass on the same brief ("hunt all lagging and lag spikes and frame drops
as much as possible"). Three more frame-loop items and one piece of
instrumentation, so the next device report says *how often* it dropped, not only
how bad the worst frame was.

- **The CAPE tooltip asked the selector engine every frame.** `canvas.matches(':hover')`
  resolves style from inside the animation frame, and it ran on every frame of
  the one display mode where the user is actively moving the pointer (CAPE). The
  state is now tracked from the canvas `mouseenter`/`mouseleave` events and the
  frame only reads a boolean — same behaviour (a pointer over a dat.gui panel or
  any other overlay still counts as away, because leaving the canvas fires the
  event), no style resolution in the frame loop.
- **The per-frame variant pump copied the map.** `pumpLazyFragmentVariants()` ran
  `[...lazyFragmentVariants.values()]` on every frame to avoid mutating during
  iteration. A Map iterator tolerates the deletions `commitLazyVariant` makes and
  nothing in the pump adds an entry, so it now iterates the live map — verified by
  a test that deletes each entry as it is visited and still sees every variant.
- **Frame-drop accounting in the performance report.** `report()` now carries
  `frameDrops: {frames, medianMs, over2xMedian, over3xMedian, worstMs}`, counted
  against the report window's own median interval. A median of 18 ms with forty
  40-ms frames is a different problem from a steady 18 ms with one 40-ms frame;
  the old report (median + max) could not tell them apart. Works on any refresh
  rate and on a display that is itself the bottleneck.
- **Checks:** `tests/check-frame-loop-waste.js` is now 12 checks (added the
  selector-free tooltip path, the delete-during-iteration pump, and a profiler run
  with a synthetic 352 ms hitch between 16 ms frames: median 16, one frame over
  2x and over 3x, worst 352; plus a steady 120 Hz run reporting zero drops). The
  12 pre-existing `check-*` failures on `main` are unchanged and unrelated
  (`check-shaders` wants glslang; the profiler/wall-pingpong/render-resilience
  pins predate later changes).
- **Caveats:** no GPU/browser here, so no FPS claim. The frame-drop numbers come
  from the app's own `performance.now()` deltas in the same 60-sample window as
  the existing `frameInterval` summary; they are as good as that clock.
- Build bumped `2026-12-20.43` → `2026-12-20.44` in all 20 references.

## December 20, 2026 (round 3: refresh-grid pacing, adaptive render scale, build .45)

Third pass on the same brief ("hunt all lagging and lag spikes and frame drops
as much as possible"), this time for a report that lag was *constant* rather
than spiky. That changed the search: a spike is one event, a constant lag is a
rate that is permanently wrong, so the first thing audited was the frame-rate
cap rather than the frame loop.

- **The render cap quantised the frame rate to the display grid.** The
  `Maximum frame rate` gate (default 60) re-anchored its deadline to the
  timestamp of the frame that had just rendered:
  `nextRenderFrameAt = frameTimestamp + frameIntervalMs`. Re-anchoring throws
  away the fractional part of the interval the frame "used", so a cap can only
  be hit when the refresh rate is an exact multiple of it. Driven through a
  synthetic animation-frame grid, the shipped rule produced:

  | display | 60 | 75 | 90 | 100 | 120 | 144 | 165 | 240 |
  |---|---|---|---|---|---|---|---|---|
  | old rule | 60 | **37.5** | **45** | **50** | 60 | **48** | **55** | 60 |
  | fixed rule | 60 | 60 | 60 | 60 | 60 | 60 | 60 | 60 |

  A 144 Hz laptop was running this app at 48 fps with the default settings, and
  a 75 Hz panel at 37.5 — a permanent frame-rate loss whose only symptom is "it
  lags everywhere", and which no amount of frame-loop tuning can recover. The
  gate is now `scheduleCappedFrame(previousDeadline, frameTimestamp, frameIntervalMs)`
  (app.js, next to `automaticSimulationIterations`): the deadline advances by
  whole intervals from the previous deadline, so the average rate is exactly the
  cap; when the loop is more than a whole interval late the deadline restarts
  from now instead of replaying the missed frames, so a hitch still cannot cause
  a burst of catch-up work.
- **Adaptive render scale — since removed (see round 4).** The per-frame cost of this app is dominated by the
  realistic scene pass, which is *fill-bound*: every displayed frame shades
  every pixel of the HDR target. On a weak iGPU, a phone, or a machine falling
  back to a software rasterizer that is 20–40 ms a frame at native size, and a
  fixed quality default is either blurry for nothing or far too heavy — the
  device cannot be identified up front. What the app can measure is whether it
  holds its budget, so it now does: three consecutive one-second FPS samples
  under 72% of the budget (budget = the render cap, at most 60) engage the same
  67% HDR target the opt-in *Spatial Upscaling* setting uses, which cuts the
  scene's pixel count to 44%; the target goes back to full size only after ten
  samples at 97% of budget, and every attempt to go back doubles the interval
  before the next attempt (5 s → 60 s). So lag is recovered within three
  seconds, a device that cannot hold full resolution ends up on the cheap target
  nearly all of the time, and a device with headroom never sees a difference.
  It is inert for the first ten seconds of a run (shader warm-up and artwork
  uploads are not the device's steady state), never overrides a Spatial
  Upscaling the user turned on, and stays out of the way of the sharper opt-in
  modes (2x pixel ratio, zoomed-out 2x HDR) and of HDR scales below 75%, where
  there is nothing left to give. The switch lives in Performance →
  *Auto Render Scale*, the readout says `Spatial Upscaling 67% (auto)` while the
  guard is the one holding it down, and each change logs one console line. The
  HDR target is rebuilt from `calcFps` (the one-second timer), never from inside
  a frame, and the temporal/motion-blur histories are dropped because they were
  captured at the old resolution.
- **Checks:** `tests/check-frame-pacing.js` (new, 15 checks) drives the shipped
  scheduler over synthetic rAF grids and holds the rate on 60/75/90/100/120/144/165/240 Hz,
  including a test that the *old* rule really does give 45 fps at 90 Hz and 48
  at 144 Hz, so it cannot pass for the wrong reason, plus hitch-no-burst, no
  invented frames, zero allocation per frame, and deadline reset on a cap
  change. `tests/check-adaptive-render-scale.js` (new, 20 checks; deleted in round 4) holds the
  policy: one dip never engages, three in a row do, a marginal device is not
  released into flapping, retries decay to once a minute, the guard is inert
  when disallowed or in its first ten seconds, invalid samples are ignored, and
  the wiring keeps the HDR rebuild out of `draw()`.
  `tests/check-auto-simulation-throughput.js` pinned the old cap expression and
  was updated to the new one. The 12 pre-existing `check-*` failures on `main`
  are unchanged and unrelated (`check-shaders` wants glslang; the
  profiler/wall-pingpong/render-resilience pins predate later changes).
- **Caveats:** still no GPU or browser here, so the numbers above are
  contract-level (achieved frames per second on a synthetic grid, target scale
  selection over synthetic FPS samples), not measured FPS. The adaptive switch
  exercises the same FBO rebuild path as the shipped Spatial Upscaling checkbox.
- Build bumped `2026-12-20.44` → `2026-12-20.45` in all 20 references.

## December 20, 2026 (round 4: presets removed, automatic quality changes reverted, build .46)

Two things came out at the user's request, and neither is a performance change —
this round deletes behaviour rather than adding it.

- **The Quality Preset dropdown is gone.** The Performance folder no longer carries
  Extreme / Quality / Balanced / Performance / Custom. Each of those bundles only
  wrote `hdrQuality`, `bloomQuality`, `bloomEnabled`, `filmicToneMapping`,
  `fxaaEnabled` and `temporalAAEnabled`, and every one of those is already its own
  control in the same folder — so the folder now sets the display side of the frame
  with individual controls and nothing else:
  - `performancePresets`, the `Quality Preset` controller, `updateRenderPresetLabel`
    and `markCustomRenderQuality` are deleted.
  - `performancePreset` is gone from `guiControls_default` and from the saved-settings
    validation; an old save that still contains the key is dropped on load
    (`delete parsedGuiControls.performancePreset`) instead of being carried forward
    and re-saved forever.
  - The HDR and bloom scale controls keep exactly the behaviour the preset's apply
    path had: drop the reprojection history, then re-size the HDR/bloom targets
    (`markRenderQualityChange`). The render-technology toggles (ACES / FXAA / TAA)
    still invalidate the temporal history; they no longer re-evaluate a preset label.
  - The 'Quality Preset' entry is removed from the Performance tooltip help.
  - Saved settings still win over nothing: there is now no bundle that can rewrite a
    quality control behind the user.
- **Auto Render Scale is gone with it.** Round 3 shipped a guard that engaged the 67%
  HDR target on its own when the measured frame rate stayed under budget, by writing
  `guiControls.spatialUpscalingEnabled` (a GUI setting that the Quality Preset also
  covered). That is exactly the kind of automatic rewrite of a rendering-quality
  setting the preset removal is about, so it is removed in full:
  `adaptiveRenderScaleDecision`, its constants and streak state, `setAdaptiveRenderScale`,
  `applyAdaptiveRenderScale`, the call in `calcFps`, the Performance toggle, the
  `autoRenderScale` default and validation, and the `(auto)` marker in the Render
  Quality readout. `tests/check-adaptive-render-scale.js` is deleted with it.
  The display scale is only ever what the HDR Render Scale, Bloom Quality and
  Spatial Upscaling controls say it is.
- **Kept:** the round-3 frame-cap pacing fix (`scheduleCappedFrame`) has nothing to do
  with presets — it fixes the achieved rate on 75/90/100/144/165 Hz displays — and
  stays, with `tests/check-frame-pacing.js` still green (15 checks).
- **Checks:** `check-hdr-supersample.js` and `check-landscape-scene-optimizations.js`
  pinned the preset default/table and were updated; the HDR supersampling suite now
  also pins that `performancePresets` / `performancePreset` / `updateRenderPresetLabel`
  are gone, so the feature cannot quietly come back. The 12 pre-existing `check-*`
  failures on `main` are unchanged and unrelated.
- **Docs:** README, `docs/expensive-effects.md` (including the earlier device-profile
  lever lists) no longer recommend a preset; the levers there are the same sliders by
  name.
- Build bumped `2026-12-20.45` → `2026-12-20.46` in all 20 references.

## December 20, 2026 (round 5: per-frame GPU probe budget, always-on spike readout, build .47)

The report is still "constant lag spikes", and no device can be profiled from here, so
this round went at the one class of per-frame work that is invisible in a CPU profile and
scales with GPU load: synchronous round trips to the GPU process, plus the measurement
that makes the next report answerable.

- **Four GPU-status round trips per frame became one.** Chromium answers every WebGL
  query and fence status synchronously. The frame loop asked for the lightning-activity,
  precipitation-feedback and bloom-brightness predicates on *every* frame, plus the
  lightning event gate's query status — four round trips, each of which is cheap when the
  GPU process is idle and can stall for milliseconds when it is not (and in a storm it is
  never idle). Every one of those results latches and is consumed on a later frame anyway,
  so they are now spread over a four-frame cycle (`gpuProbeDue(slot)`): at most one per
  rendered frame. The event gate's `poll()` grew a `probe` switch so its query status is
  only read on slot 0; a latched hit stays latched, so no event is lost. Nothing about
  what the predicates decide changes — only how often the CPU waits on the GPU process.
- **The frame-fence drain stays per-frame, deliberately.** It is the backpressure that
  stops a slow GPU from building a multi-hundred-millisecond command queue, and it has to
  know the fence state to decide whether to render at all. Cutting it would trade spikes
  for unbounded latency.
- **Slow Frames (60) in the Current Performance panel.** A 60-slot ring of *presented*
  frame intervals (recorded in `draw()` only for frames that actually render, so cap and
  fence skips are excluded; gaps over 2 s — tab switches, debugger pauses, load — are not
  recorded at all) is summarised once a second as
  `n slow / x ms worst`, where *n* counts frames over 2x the window median. The row is
  colour-coded green/amber/red. This is the measurement the last two rounds lacked: with
  it, "constant lag spikes" separates into (a) a frame cost that is simply too high,
  (b) periodic work that keeps landing on a frame, or (c) single hitches. `?gpuProfile=1`
  is no longer required to tell them apart.
- **Checks:** `tests/check-gpu-probe-budget.js` (new, 14 checks) pins the four-frame probe
  cycle, that every per-frame query-status read is behind its slot, that the gate's status
  read honours the `probe` switch and stays latched, that the ring keeps the newest 60
  frames, ignores gaps over 2 s, needs four samples before reporting, and that recording
  happens in `draw()` for rendered frames rather than on the one-second timer. The 12
  pre-existing `check-*` failures on `main` are unchanged and unrelated.
- **Caveats:** no GPU or browser here, so the round-trip reduction is a property of the
  call graph, not a measured FPS win; whether it removes *the* spikes on a given device is
  what Slow Frames will now say.
- Build bumped `2026-12-20.46` → `2026-12-20.47` in all 20 references.

## 2026-12-20 (round 6) — the in-flight frame window was the frame limit

The `.47` profile (43.2 ms median frame interval, 1.7 ms CPU, ~16 ms GPU, no disjoint
samples, steady ~23 fps rather than spikes) said the loop was declining ticks it had been
handed. It was: the fence gate used a fixed two-frame limit, which fires on any device
whose GPU pipeline is longer than two display intervals.

- **Adaptive window.** `gpuFrameWindow` starts at 2 (`MAX_IN_FLIGHT_GPU_FRAMES`), widens
  one step per gated frame, narrows one step per skip-free second, clamped to
  `MAX_IN_FLIGHT_GPU_FRAMES_CEILING = 4`. Backlog stays bounded at ~67 ms worst case; the
  gate now only fires when the GPU really is behind. A gated frame still calls
  `pollPendingGpuReadbacks()` so no async readback is starved.
- **Fence sweep on alternate ticks** while the queue is inside its window (every tick once
  it reaches the window). Each `clientWaitSync` is a synchronous round trip to the GPU
  process, and on gated ticks it was pure loss.
- **Report fields** that separate the two rates and name the limiter: `frameRateCap`,
  `animationFrameCeiling`, `rafTicksPerSecond`, `renderedFramesPerSecond`, and
  `gpuWindow { limit, skipsPerSecond, skipsTotal, min, max }`. `rafTickCount` is
  incremented at the top of `draw()` where the ticks arrive.
- **Checks:** `tests/check-gpu-frame-window.js` (new, 12 checks) for the window contract,
  the gate shape, the sweep guard and the report fields; `tests/check-lag-spike-fixes.js`
  updated (23/23) for the window; `tests/check-render-resilience.js` repaired (11/11 — it
  had been matching `'function draw()'`, which does not exist, so that check had been
  vacuous). Remaining `check-*` failures are the same 11 pre-existing ones on `main`.
- **Caveats:** no GPU or browser here, so nothing in this round is a measured FPS claim.
  `boundary` at 4.29 ms / 400×300 is 36 ns per cell, i.e. a normal pass, not a defect; the
  next useful data is a `.48` report showing `rafTicksPerSecond` vs
  `renderedFramesPerSecond` and `gpuWindow.skipsPerSecond`.
- Build bumped `2026-12-20.47` → `2026-12-20.48`.

## 2026-12-20 (round 7) — the lag sources that were never in the JavaScript

Round 6 closed the fence gate. Round 7 audited everything that runs *outside* draw(), on
the principle that the `.47` profile's unaccounted 26 ms per frame could not be script:
CPU was 1.7 ms and every GPU stage was timed.

- **Compositor (the big one).** Removed the live `backdrop-filter: blur()` from
  `.main-nav` (a fixed full-width bar over the canvas, re-blurring the canvas on every
  frame), from `.storm-cell-label` (up to 12 of them, moved every frame by
  `renderStormLabels()`), and from the tooltips, legend and display-mode toast; replaced
  with darker flat fills. Stopped animating `box-shadow` / `text-shadow` on
  `.main-nav` / `.simulation-clock` / `.diagnostic-legend` (paint properties: an infinite
  animation repaints them every frame) — the neon stays, static. `body.simulation-started
  { animation: none }` stops the 34 s full-viewport `background-position` /
  `background-color` drift once the canvas opens. Storm labels get `will-change:
  transform`.
- **dat.gui.** `listen()` controllers are updated by dat.gui's own rAF loop, which wrote
  `input.value` (and slider fill styles) unconditionally every frame for all 37 listened
  controllers. `installDatGuiListenMemo` patches `dat.GUI.prototype.listen` to memoise
  `updateDisplay` on the controller's value: idle frames touch no DOM, the frame a value
  changes still paints.
- **Bolt artwork.** 5-12.5 MB `texImage2D` + `generateMipmap` from the worker's message
  task (between frames, so invisible to the profiler) is now a `null`-allocated level
  filled one 256 KB band per rendered frame via `texSubImage2D` on views of the worker
  buffer; mips and the readiness bump happen on the last band. A 1×1 placeholder texture
  covers "nothing ready yet", one upload is in flight at a time, and context loss drops
  the pending upload.
- **Checks:** `tests/check-frame-hitches.js` (new, 13 checks) pins all three, including a
  run of the dat.gui memo against a stand-in library (60 idle frames → 1 DOM write).
  Updated where the decision changed: `check-niels747-ui.js` (nav has no live blur),
  `check-lightning-bolt.js` (banded upload + placeholder), `check-gpu-portability.js`
  (tight packing now straddles a band). The 11 pre-existing `check-*` failures on `main`
  are unchanged.
- **Caveats:** no browser or GPU here, so this round claims structure, not measured FPS.
  Weather-station markers still use `left`/`top` (documented as the next candidate);
  station/balloon panels and the clock are already change-gated.
- Build bumped `2026-12-20.48` → `2026-12-20.49`.

## 2026-12-20 (round 8) — the two spikes that were not in the frame

Two reports, both specific: dragging any tool froze for about a second, and every
lightning strike hit a harsh, sudden spike. The `.49` profile proves neither could be
simulation work (CPU max was 7.7 ms with every GPU stage timed), and the 2026-12-13 device
profile in `docs/expensive-effects.md` already contains the strike answer.

- **Downloads are driver pipeline flushes.** Every asynchronous readback here ends in
  `getBufferSubData` (or `readPixels` into a client array), and that call costs a flush, not
  a copy: the documented lightning slot download is 4.4 ms median and **74.2 ms max** with
  the fence already `ALREADY_SIGNALED` — the stall was inside the driver, waiting for a
  frame that was still queued. A strike requests exactly one such download, so every
  strike had a chance of paying it. New `gpuDownloadsDeferred()` samples
  `gpuFrameFences.length` at the top of `draw()`, before the frame submits anything, and
  every periodic readback now asks it first: the whole `pollPendingGpuReadbacks()` batch
  (manual lightning, tornado gate/scan/steering/damage, storm labels, stations, CAPE hover,
  generator rods, precipitation count), the per-strike `lightningReadback.poll()`, the
  station and balloon readbacks, the ambient-sound sampling, the aircraft telemetry
  samples, and the sounding-graph column read. A starvation guard
  (`GPU_DOWNLOAD_STARVE_FRAMES = 4`) lets one through after four consecutive deferred
  frames, so a device that is permanently a frame behind still gets thunder, shake and rod
  captures — a late hitch beats a missing feature. The readback *cadence* is unchanged:
  nothing here decides *whether* a strike happened, only when its data is collected.
- **A tool drag was a native drag.** `mouseDownEvent` had its `preventDefault()` removed
  years ago because it broke dat.gui, and the canvas half was never restored. A mousedown
  on the canvas with no default suppressed lets the browser start a text selection (or an
  element drag) under the pointer, and the page then spends the next moment compositing
  that selection over a canvas that is still redrawing — the freeze. It is now suppressed
  **on the canvas and the graph canvas only**, `dragstart`/`selectstart` on the canvas are
  refused, and `#mainCanvas` declares `user-select: none`, `-webkit-user-drag: none` and
  keeps `touch-action: none`. Every dat.gui control behaves exactly as before.
- **Pointer moves coalesced to one update per frame.** A high-rate mouse, pen or digitiser
  fires far more `mousemove` events than the app has frames, and each one resolved the
  canvas rect and (while panning) pushed a camera delta. The listener now stores the client
  position and `applyPendingPointerPosition()` consumes it at the top of `draw()`, before
  anything reads `mouseX`/`mouseY`. The lake/sea y-lock survives (and the press itself
  still sets y, via `pendingPointerForcesY`), panning survives, and placement tools still
  read `e.clientX/e.clientY` directly.
- **A selected tool no longer forces the full bloom pyramid.** `bloomForcedActive`
  included bare `cursorType !== 0`, i.e. merely *having a tool in hand* cost the whole
  pyramid every frame — a permanent regression for anyone using tools, which is exactly
  the group that filed this report. The trigger is now `brushApplyingNow`
  (`leftMousePressed && cursorType !== 0`); lightning, fire and built walls still force it.
- **Report.** `weatherPerformanceReport()` now carries
  `gpuDownloads { deferralsTotal, forcedTotal, starveFrames }`, so the next profile says
  whether the gate was actually deferring (a busy GPU) or never had to.
- **Checks:** `tests/check-tool-drag-and-strike-spikes.js` (new, 16 checks) executes the
  gate against a stand-in queue (idle never defers; busy defers exactly four frames then
  forces; several sites in one frame count as one; a drained queue resets the streak),
  pins every download site, the canvas-only `preventDefault`, the CSS, the coalescing and
  the bloom trigger, and ensures the strike pipeline is still query-driven. The same 11
  pre-existing `check-*` failures on `main` are unchanged (verified against a worktree at
  the base commit).
- **Caveats:** no browser or GPU here, so none of this is a measured FPS claim. What the
  next report should show is `gpuDownloads.deferralsTotal` climbing on a phone and the
  lightning slot download no longer reaching tens of milliseconds.
- Build bumped `2026-12-20.49` → `2026-12-20.50` in all 20 references.

## 2026-12-20 (round 9) — the strike freeze was a shader compile *between* the passes

Round 8 took the GPU→CPU downloads off busy frames, and the strike still froze. That is
consistent with the `.49` profile: CPU max 7.7 ms, every GPU stage timed, one 256 ms frame
from nowhere. Work that happens *between* timed passes — a compile, a link, an allocation,
a driver pipeline change — is invisible to both instruments, and a strike was full of it.

- **The post-processing pass was a #define family keyed on the frame's flags, and two of
  those flags flip around every strike.** `hasCoverage` (lightning) and `hasBloom` (bloom is
  forced on during a flash) were key bits, so the frame a strike began selected a program
  that did not exist yet and compiled it *inline*: `gl.compileShader`,
  `getShaderParameter(COMPILE_STATUS)`, `linkProgram` — each blocking until the driver
  finished, hundreds of milliseconds on a phone — and then handed the driver a new pipeline
  in the middle of the strike. A strike could also compile **twice** (in at coverage-on,
  out at coverage-off) and again for anyone with the opt-in zoom supersample, which the app
  deliberately holds back during a flash and which was also a key bit.
  The post pass is now **one program for the session**. Every optional path in
  `postProcessingShader.frag` (coverage, bloom, zoom supersample, spatial upscaling, FXAA,
  TAA, motion blur) was already a `uniform bool` branch, so the defines only removed
  coherent branches the GPU executes for nothing. `selectPostProcessingProgram`,
  `postProcessingVariants` and the seven `DISABLE_*_POST` defines are gone; a graphics
  setting change no longer compiles a post shader either.
- **The lightning-active state is held instead of applied literally.** The 1×1
  `ANY_SAMPLES_PASSED` probe answers once every four frames (`gpuProbeDue` slot 1) and a
  flash's own return strokes make it flicker, so the scene pass used to flip between one and
  four colour attachments several times *inside one strike*. Each flip is a draw-buffer and
  attachment-configuration change for the whole-scene pass — the expensive part of a strike
  that no per-pass timer shows. `LIGHTNING_COVERAGE_HOLD_FRAMES = 8` keeps the state on for
  a few frames past the last active answer, so a strike costs one transition in and one out.
  (`coverageTransitions` in the report counts them.)
- **The loader now drains the display-variant queue.** The eight blocking precompiles assume
  rods and power lines are present; a fresh scene has neither, so the key a strike actually
  requests was not among them, and on a driver without `KHR_parallel_shader_compile` an
  unbuilt key is a synchronous compile on the frame that first needs it — the frame the
  strike begins. Those keys (lightning on/off × cursor × canSplit × aboveSky, with no rods
  and no power lines) are queued on the lazy path, and `drainLoadPrecompile` now pumps
  `realisticBuildQueue` and `pumpLazyFragmentVariants` until empty (bounded at 4096 rounds)
  so play starts with an empty queue.
- **Strike frames are reported separately.** `lightningStrikes { strikes,
  strikeFramesMeasured, worstStrikeFrameMs, coverageTransitions, coverageAllocMs,
  coverageHoldFrames }`: the slowest *presented* frame within ten frames of a strike. One
  250 ms frame per flash disappears in a session average, and this is the number that says
  whether the next round is looking at script (compare `cpuFrame.maxMs`), the GPU (compare
  the stage timings) or the driver (a frame that is slow in neither).
- **Checks:** `tests/check-lightning-strike-hitches.js` (new, 13 checks) pins the single
  program (no `postProcessingVariants`, no `selectPostProcessingProgram`, no
  `DISABLE_*_POST` anywhere), that the shader has no conditional compilation left and keeps
  each runtime guard, the hold window and its use in the coverage decision, the drained
  loader, the queued strike keys, and the new report fields; and it re-asserts the round-8
  contracts. Updated where the decision changed: `check-lightning-setup-performance.js`
  (the held state) and `check-render-fastpaths-and-variants.js` (no post variant family).
  The same 11 pre-existing `check-*` failures on `main` remain.
- **Caveats:** no browser or GPU here, so this is structure, not measured FPS. What the next
  report should show: `lightningStrikes.coverageTransitions` ≈ 2 per strike, and
  `worstStrikeFrameMs` either falling to the session's `frameInterval.maxMs` (fixed) or
  staying high while `cpuFrame.maxMs` and the GPU stages stay low — which would point at the
  3-attachment coverage configuration itself, the one strike cost this round did not remove.
- Build bumped `2026-12-20.50` → `2026-12-20.51` in all 20 references.

## 2026-12-20 (round 10) — dropped frames, and the channel that softened when you zoomed

The freezes are fixed; the ordinary dropped frames were not, and zooming into a realistic
channel made it look like a soft ribbon instead of a channel seen from close up. Both turned
out to be code nobody had read closely in a long time.

- **The cap declined frames it could draw.** `scheduleCappedFrame()` renders a tick only when
  it lands at or after its deadline minus a fixed **0.5 ms** allowance, and animation-frame
  timestamps jitter by more than that. Every such tick was a dropped frame with nothing
  bought for it. The allowance is now a tenth of the cap interval, clamped to 0.5–2 ms, so
  jitter is absorbed while a cap below the display rate still holds its rate.
- **The cap ran when it was not a cap.** A target of 60 on a 60 Hz panel cannot limit
  anything: the only thing it can do is drop the ticks that disagree with it. `draw()` now
  bypasses pacing when the target is at or above 98 % of `animationFrameCeiling` (measured
  once at startup), and clears the deadline in that branch so a stale deadline cannot skip
  the first unpaced frame. `frameCapGate { active, skipsPerSecond, skipsTotal }` separates
  cap skips from `gpuWindow.skipsPerSecond` in the report — they were conflated before,
  which is why the previous reports could not say which gate was dropping what.
- **The 1 Hz readout left the frame budget.** Five dat.gui writes, five `dataset.level`
  flips and a 60-sample median ran inside the timer task, where it could land between two
  frames. It is now `schedulePerformanceReadoutUpdate()`: `requestIdleCallback` (500 ms
  timeout, one pending at a time, `setTimeout(0)` fallback).
- **The channel no longer changes shape with zoom.** The bolt tile is the same at every
  zoom, so magnifying it turns the mask's hard edge into the filtered ramp tens of pixels
  wide — the soft ribbon. `boltCloseUpCoverage()` sharpens the sampled mask back to its own
  0.5 threshold and adds filament structure, both keyed to the *artwork's* magnification
  (texels per pixel from `gradX/gradY * texSize`), not to the camera: the silhouette is
  identical at every zoom and only what is resolvable changes. The filaments stay two screen
  pixels long at any magnification (the cell is a power of two of texels, fixed to the
  artwork within a zoom step, re-anchored on a step like a mip level), are gated to the
  reconstructed interior so they cannot move the edge they just restored, and use a sine-free
  hash — a magnified channel can fill the screen. Above 1.4 texels per pixel the function
  returns the sample unchanged, so every bolt that is not magnified renders exactly as in
  `.51`. Both the ground return stroke and the shared artwork sampler (IC/CC projections)
  use it.
- **Checks:** `tests/check-frame-drops-and-zoom-detail.js` (new, 12 checks) drives the
  scheduler for real and pins the cap bypass, the cleared deadline, the skip counters, the
  deferred readout, and the close-up path — including a mirror of the GLSL with its constants
  parsed out of the shader, so minified input is identity and the 0.5 crossing does not move
  — plus the filament cell size at every zoom. Updated where the decision changed:
  `check-frame-pacing.js`, `check-auto-simulation-throughput.js`, `check-lightning-strikes.js`,
  `check-upstream-lightning-timing.js`, `check-motion-reprojection-strokes.js`. The same 11
  pre-existing failures on `main` remain.
- **Caveats:** no browser or GPU here, so no measured FPS and no screenshot. What the next
  report should show: `frameCapGate.active` false at a target of 60 on a 60 Hz panel,
  `frameCapGate.skipsPerSecond` near zero when it is false, and `frameDrops` below `.51` at
  the same settings.
- Build bumped `2026-12-20.51` → `2026-12-20.52` in all 20 references.

## 2026-12-20 (round 11 reverted) — bloom change backed out

Build `2026-12-20.53` (bounded bright pass, weighted upsample, tent kernel) was reverted at
the user's request: the code is back to exactly the `2026-12-20.52` state, and the build
moves forward to `2026-12-20.54` so every client refetches it. The `.53` notes are gone with
it — `docs/expensive-effects.md` no longer has a Round 11 section, and
`tests/check-lightning-bloom-squares.js` is removed. What is kept from that round is the
diagnosis only, because it is still true of the shipped chain: the bright pass extracts an
unbounded 60,000-unit stroke at 2 % (a bloom source ~1000x white), the upsample adds every
coarser mip with a full `ONE/ONE` add, and the upsample kernel is a four-tap cross with no
diagonal taps. The white patches around a strike's glow are still there; whatever fixes them
next has to work without changing the glow's overall look the way `.53` did.

## 2026-12-20 (round 12) — the bloom gate could carry a frame

"White squares that last a fraction of a second" - seen around a strike, then everywhere while
dragging a flashlight back and forth. Motion is the tell: a correct frame cannot need motion to
reveal an error, so state was surviving between frames inside bloom, the one effect that keeps
any.

- **The gated bright pass had two cuts in it.** It cleared its target only when a
  `bloomBufferZeroed` flag said so (not every frame), its shader discards every sub-threshold
  pixel instead of writing zero, and its draw was scissored to the simulation band. Discard +
  conditional clear = the target is the union of bright things from earlier frames; scissor =
  the target is zero outside the band, so the glow of anything near an edge is sliced off along
  a straight line. Both are white rectangles in a glow that appear and vanish with whatever is
  moving. Both are gone: the gated path clears its whole target every frame and draws
  unscissored, the forced path keeps writing every pixel and paying no clear.
- **The occlusion query keeps the discard variant** - it is what makes `ANY_SAMPLES_PASSED`
  answer "something is bright" rather than "something is on screen" - so the pyramid is still
  skipped when nothing is bright, and the twenty-draw saving the optimisation existed for is
  untouched.
- **`bloomGate { forced, gated, skippedNoBloom, reusedPyramid }`** in the performance report:
  which bright-pass path each frame took, how often the pyramid was skipped, and how often a
  lightning frame reused a complete pyramid. No report could say that before.
- **Checks:** `tests/check-bloom-frame-state.js` (new, 7 checks) pins the unconditional clear,
  the missing scissor, the forced path's full write, the query semantics, that bloom is never
  composited from a base that was not blurred, and the new report fields - plus a model of the
  chain showing the scissored pass puts a discontinuity at the band edge more than twice the
  smooth gradient there. Also fixed the stale pin in `check-lightning-bloom-gate.js`, which had
  been failing on `main` since the bloom condition gained `!skipLightningBloomFrame`; the
  pre-existing failure count drops from 11 to 10.
- **Caveats:** no browser or GPU here. This removes a *class* of brief hard-edged bloom
  artifacts (both cuts are provable in the code and quantified in the model), not a capture of
  the reported one. If the squares survive `.55`, the next place to look is the scene's
  multi-attachment resolve at `lightningCoverageTex`/`lightningBackgroundTex` - the other
  route by which one frame's pixels are assembled from earlier buffers. To catch it: Max Frame
  Rate 15 Hz plus a fast flashlight drag makes each frame 66 ms long, long enough for a screen
  recorder.
- Build bumped `2026-12-20.54` → `2026-12-20.55` in all 20 references.

## 2026-12-20 (round 13) — the glow started after the bolt did

"Continue hunting for lags in lightning", after the squares were called acceptable. The one
thing about a flash that should be instantaneous is the flash and its glow on the same frame,
so that is where this round looked.

- **Two predicates decide the expensive lightning work, and both were up to three frames old.**
  Slot 1 of the probe rotation says whether a strike is animating (coverage attachments, forced
  bloom pyramid); slot 3 says whether anything is bright (whether the pyramid runs). Each status
  read is a synchronous round trip through the GPU process, so they are spread over a
  four-frame cycle - correct for a latch nothing reads at once, wrong for these two, because the
  bolt's own frame drew with the previous answer: no glow, no coverage resolve, a saturated core
  tone-mapped straight to a hard-clipped shape until the answer arrived.
- **The budget stays one round trip per frame; the promptness no longer has to.** A frame whose
  fence list is empty has no GPU work in flight, so a pending query is ready by definition and
  collecting it waits for nothing - the same reasoning that gates downloads. Those two answers
  are collected on the next frame whenever the queue has drained, and on their rotation
  otherwise. A frame that is behind the GPU is scheduled exactly as before, so nothing got
  slower where it counts; the precipitation and event-gate probes are untouched.
- **The other edge:** the same stale answer decided when to stop, so the first frame it said
  "nothing bright" dropped the glow while the scene was still emitting light. A finished
  pyramid is now reused for `BLOOM_PYRAMID_HOLD_FRAMES = 2` frames (`bloomGate.heldPyramid`),
  the same bounded reuse the lightning cache already makes; the marker is only advanced by a
  pyramid that ran, and is reset by `createBloomFBOs` and both scenario resets.
- **Report:** `bloomGate { ..., heldPyramid, holdFrames }` and
  `eventProbes { lightningActiveEarly, bloomBrightEarly, rotationFrames }`. A low early count
  means the queue was busy - the state the rotation exists for, not a fault.
- **Modelled result:** with a one-frame GPU, the answer is 3 frames stale under the rotation and
  0 with the early collection (mean 1.5 -> 0); with a three-frame GPU the two schedules are
  identical, asserted sequence-for-sequence.
- **Left alone, deliberately:** the bolt's first frame still has no glow, because "something is
  bright now" cannot be known before the frame that made it bright is drawn, and reading it back
  costs a round trip the app does not spend twice per frame. One frame is now the floor instead
  of one to three.
- **Checks:** `tests/check-lightning-glow-latency.js` (new, 9 checks) plus updates to
  `check-gpu-probe-budget.js` and `check-bloom-frame-state.js`. The same 10 pre-existing
  failures remain.
- Build bumped `2026-12-20.55` → `2026-12-20.56` in all 20 references.

## 2026-12-20 (round 14) — what "lower resolution did not help" means

Answers that shaped this round: laggy **mostly from lightning**, on a **phone**, and **turning
the HDR render scale down did not help**. A quality setting that changes nothing is not a slow
device, it is a cost that never read the setting.

- **Bloom was sized from the canvas, never from the render scale.** `createBloomFBOs()` used
  `canvas.width * bloomRenderScale`, so `hdrQuality` had no effect on the biggest full-screen
  effect in the frame (~2.7x base resolution, 22 draws, 16 B/px per level) - and lightning forces
  it on every second frame of a flash. The pyramid now follows the smaller of Bloom Quality and
  the HDR target actually allocated (including the ladder step-down), clamped to <= 1 so a
  supersampled 150-200 % target does not coarsen the glow: 36 % of the pixels at HDR 60 %.
  Reported as `bloomScale { qualityScale, baseScale, tracksHdr }` and shown in the readout as
  `(base 60%)`.
- **A strike could start an mp3 decode.** `soundThunder()` called `loadSound()` on a randomly
  chosen variant from inside the strike; if that file had not been preloaded, the fetch and
  `decodeAudioData` landed on the frame the bolt was drawn - tens of ms, main thread, and Safari
  decodes on the main thread outright. Strikes now play only from a pool of decoded buffers,
  picking any decoded variant of the right family and staying silent otherwise; the preloader is
  the only loader.
- **Harness (new, outside the repo at `/home/user/harness`):** Chromium + stub NSS libs gives
  WebGL2/SwiftShader in the sandbox and the app boots - but ANGLE's translator refuses
  `realisticDisplayShader.frag` (*"Too many temporary registers required to compile shader"*), so
  `mainScript()` aborts and a headless profile of the scene pass is still impossible here.
- **Checks:** `tests/check-bloom-follows-render-scale.js` (new, 6) and
  `tests/check-thunder-never-decodes-on-strike.js` (new, 4); `check-lightning-strikes.js` keeps
  its decode-time pin (the named `remainingDelay` is back). The same 10 pre-existing failures
  remain.
- Build bumped `2026-12-20.56` → `2026-12-20.57` in all 20 references.

## 2026-12-20 (round 15) — measuring the 42 ms that no stage accounted for

**Measured, build `.57`, phone (360 x 769, HDR 100 %, `gpuTimerSupported: true`):** `cpuFrame` 1.6 ms,
profiled stage medians sum to ~25 ms, `frameInterval` median 67.2 ms, rendered 11.03 fps against
90.24 rAF ticks; `lightningStrikes.strikes: 0`, worst strike frame 44.5 ms. The ~42 ms difference
between the frame interval and stage medians is **not a GPU timing**: they measure different things.
The report did not establish that the CPU, lightning, or GPU is responsible for that interval. Round
15 adds GPU elapsed time for the draw command stream plus command counts to make the next capture
more useful; no lag cause is claimed until then.

- **Code-derived, `gpu.frame`**: a whole-draw-command-stream `TIME_ELAPSED` query on `frame % 4 === 2`,
  so the total is sampled as often as any single stage and stage rotation keeps its old cadence. It
  does not include display presentation.
- **Code-derived, `gpuBudget`**: `gpuFrameMs`, `stageSumMs` (sum of medians, approximate),
  `stagesMeasured`, `unaccountedMs` - compares GPU elapsed time with the sum of stage medians.
- **Code-derived, `precipitation display`** is now a timed stage; the droplet-point pass (`NUM_DROPLETS`)
  draws to the default framebuffer at canvas resolution and was outside every profiler scope.
- **Code-derived, `gpuMissed`** distinguishes "selected but never submitted" from "cheap" for the
  new report. The old `.57` `simulation batch: null` predates this counter and does not tell us why.
- **Code-derived, `gpuCommands`** (opt-in with `?gpuProfile`): per-frame draws, framebuffer binds and
  switches, program switches, texture binds, `readPixels`, `getBufferSubData`. Counts are not timings;
  compare them with `gpu.frame` in a fresh capture, rather than attributing time to them.
- **Measured but unresolved:** `gpuDownloads` was `deferrals 24 / forced 1302`; those counters alone
  do not establish why downloads were forced or whether they delayed frames. No policy change.
- **Checks:** `tests/check-gpu-frame-budget.js` (new), `tests/check-gpu-command-counters.js` (new).
  The full suite has the same 50 failing test files as before these changes; no new failures.
- Build bumped `2026-12-20.57` → `2026-12-20.58` in all 20 references.

## 2026-12-20 (round 16) — shorten the post-strike MRT tail (build 2026-12-20.59)

**Code-derived:** the lightning coverage attachment hold was eight rendered frames, but the active
state probe rotates every four. The excess three quiet frames can keep the scene's two optional
coverage attachments active after a strike; at the previously measured 11 rendered fps that is up
to ~0.27 s of avoidable tail work. The hold now matches one probe cycle (4 frames). Active
lightning still re-arms the hold, preventing attachment flapping. Live-strike bloom cadence and the
bolt/render behavior are unchanged.

No device strike capture is available here, so this only trims the post-strike tail; it does not
claim a measured improvement to the peak frame drop. Run `tests/check-lightning-strike-tail.js` and
`tests/check-lightning-strike-hitches.js`; capture `.59` during an actual strike to verify peak cost.
- Build bumped `2026-12-20.58` → `2026-12-20.59` in runtime cache/version references.

## 2026-12-20 (round 17) — finer artwork detail at extreme lightning close-up (build 2026-12-20.60)

The close-up reconstruction already sharpened the original thresholded edge and added filament
variation. Its detail cell still resolved at roughly two screen pixels. At extreme magnification
(`texelsPerPixel < 0.08`), use a finer power-of-two cell that bottoms out above one screen pixel;
fade to it below 0.04. This is artwork-anchored, leaves the bolt outline/width unchanged, keeps
minified views at their prior scale, and reuses the same noise sample (no extra shader samples).
- `tests/check-frame-drops-and-zoom-detail.js`: 12 checks pass, including the finer deep-zoom cell,
  minimum screen footprint and unchanged single-noise cost.
- Build bumped `2026-12-20.59` → `2026-12-20.60` in runtime cache/version references.

## 2026-12-20 (round 18) — bolder lightning and active-strike frame timing (build 2026-12-20.61)

The user said the close-zoom detail still looked too fine and that strike frame drops remain
constant.

- **Code-derived appearance change:** route `channelWidthScale: 1.25` through the worker for all
  artwork sizes. This makes the original leader and its branches visibly bolder without changing
  the seeded geometry, adding blur, or adding shader work. The close-up artwork-anchored filament
  detail from `.60` stays in place. No device screenshot was available for visual measurement.
- **Strike diagnosis:** the code-derived active path is expensive by construction: a full-screen scene
  shader evaluates up to six active slots and writes the lightning coverage/background MRTs; strike
  bloom forces a pyramid on alternate frames. This inspection is not measured attribution. The `.57`
  report had zero strikes; the `.59` code only cut the post-strike tail.
- `gpuStrike` now reports active-frame interval and CPU summaries plus GPU timer results. During
  active lightning, available asynchronous query slots alternate whole-frame totals with targeted
  `scene` and `bloom` pass samples; on quiet frames the previous sampling schedule remains. No
  synchronous query wait and no rendering settings change.
- **Next evidence:** on `.61`, run `?gpuProfile=1` during repeated strikes and share
  `gpuStrike.frameInterval`, `gpuStrike.cpuFrame`, `gpuStrike.gpu.frame`, and non-null
  `gpuStrike.gpu.scene` / `bloom` fields. This will separate GPU time from CPU and presentation,
  rather than guess.
- **Checks:** `check-lightning-narrow-artwork.js`, `check-gpu-frame-budget.js`,
  `check-lightning-appearance-performance.js` pass; full test suite has the same 50 failing files
  as the clean `.60` baseline (no new failures).
- Build bumped `2026-12-20.60` → `2026-12-20.61` in runtime cache/version references.

## 2026-12-20 (round 19) — restore original channel width and bound strike pixel loops (build 2026-12-20.62)

The user requested Niels747's original channel width back and cannot spend time collecting profile
data. The `.61` 1.25x override is removed; generator default `channelWidthScale = 1` is active again.

**Code-derived optimization for repeated strike cost:** when any strike was active, both the main
lightning display loop and rod strike-glow loop walked six slots for every scene pixel, including
known-empty slots. The existing per-frame 1x1 active-gate pass already reads all six state texels;
it now also encodes the highest active slot + 1 into the green byte of its RGBA8 output. Both
full-screen loops use that bound. For the common single strike in slot 0, the per-pixel slot walk
shrinks from six to one; holes and later slots remain correct. No live strike is dropped and no
extra draw, target, or readback is introduced. This is code-derived cost reduction; no FPS gain is
claimed without device timing.

- `tests/check-lightning-active-slot-budget.js`: gate encoding, both shader loop guards, startup-safe
  limit, holes and slot-5 fallback. `check-lightning-world-boundary.js` updated for the bounded loop.
- `tests/check-lightning-narrow-artwork.js`: pins original 9 px Niels747 width again.
- Full suite: same 50 failing test files as the clean `.61` baseline (no new failures).
- Build bumped `2026-12-20.61` → `2026-12-20.62` in runtime cache/version references.

## 2026-12-21 — audit against the original Niels747 sandbox (build 2026-12-20.77)

Compared the fork with niels747/2D-Weather-Sandbox (db655dc). Fixed:

- [x] Simulation froze: the sounding texture shared unit 15 with the realistic scene pass (now 16).
- [x] Real soundings: the dead meteociel proxy is replaced by upstream's NOAA IGRA loader (`igra.js`).
      Tested against mocks only; the archive was unreachable from the test machine.
- [x] Lightning illumination shader did not compile (missing uniforms).
- [x] Bolt blank from t = 1.05: sample the artwork at level 0, as upstream does.
- [x] Aircraft water dump did not wrap across the domain edge.
- [x] A focused settings-panel control swallowed the keyboard shortcuts.
- [x] Weather-station readbacks were matched to buffers by call order.
- [x] Rain gauge read an RGBA32F buffer as RED, which WebGL2 rejects.
- [x] Warm rain fell and drifted like hail.
- [x] With sound off, natural lightning lost camera shake and power-line damage. Those event
      readbacks now run with sound off again; watch for mobile stalls.
- [x] Station name label wrapped; preset selector overflowed at phone width.
- [x] `Vec2D.angle()` used `atan2`: tail and gear torques were inverted (the plane pitched up until
      it flipped), autoland saw the wrong slope, thunder and jet noise panned wrong.
- [x] Clock and aircraft instruments were clipped off-screen (zero-height relative `body`).
- [x] Spawning or crashing the aircraft threw if the page loaded with sound off.
- [x] Every takeoff crashed about one cell above the runway: the radar altitude combined an
      asynchronous terrain sample with the plane's current cell.

Not changed: lightning rods and vapor generators are cleared on load by design; the original
rejects this fork's save files ("Incompatible file!"); settings missing from older saves take the
fork's defaults (sound, caves and others switch on).

Tests: `check-*.js` 129/129 (assertions that pinned the old behaviour were updated). Twelve `gpu-*.js`
tests fail on this branch and on `main` alike, stale against earlier deliberate changes:
clear-air-lightning-parity, lag-fixes-and-transitions, lightning-light-distance-parity,
lightning-mrt, lightning-state-parity, motion-shutter, rework-features, scene-fastpaths-parity,
tornado, tornado-damage, waterspout, zoom-lightning-supersampling.
## 2026-12-21 — lightning edges, positive strikes, zoom input (build 2026-12-21.78)

- [x] Ordinary cloud-to-ground bolt: dotted when zoomed out, stair-stepped when zoomed in. The
      artwork worker ignored the canvas anti-aliasing (alpha) and the shader cut the art at level 0.
      The trunk is now thresholded and alpha-weighted in the worker, sampled with mips, anti-aliased
      about its drawn edge when magnified and brightened up to 3.6x when thinner than a pixel.
      Forks are still read at level 0. No wider than before at 3x to 30x; continuous when zoomed out.
- [x] IC, CC and positive CG use the same trunk channel: smoother edges, about the same brightness.
- [x] Composite: coverage weights the bolt after the HDR clamp, so soft edges do not widen the bloom,
      and bolt light is no longer subtracted behind opaque foregrounds.
- [x] Positive CG: the top drew in torn pieces when the origin was over the strike point (every manual
      click) and curled into a hook at small offsets. The arc climbed above the cloud and came back down
      the same line. It is now a quadratic that never doubles back: a straight channel overhead, arching
      as the origin moves aside (wide arcs look as before). A closed-form search start replaces the
      four seed points the render-state pass cached.
- [x] Zoom, pan or shake during a strike left the glow from the old view beside the bolt. A reused
      bloom pyramid is now remapped to the current view, with no extra rebuild.
- [x] Wheel zoom lost most of a scroll while frames were slow: the browser merges queued notches into
      one event (counted as one step), and events handled back-to-back were rate limited away. With the
      page busy, 5 notches zoomed 1 to 2 steps; now 5.
- [ ] Frame rate while zoomed or zooming: no change. Nothing extra compiles or allocates on a zoom,
      and frame time measured flat from 1x to 20x in the software renderer. A phone that is
      fill-bound stays so; pinch zoom is unchanged.
- [ ] Thin side branches can still look dotted when zoomed far out.

Tests: `check-*.js` 130/130, `gpu-*.js` 29/40. The eleven failures also fail on `main` (the list above;
lightning-mrt is fixed: its shader slice was stale).

## 2026-12-21 — detailed channel without the washout (build 2026-12-21.79)

- [x] Washed out: a return stroke sits at the HDR ceiling and reached the bloom pyramid at about
      1200, so its glow buried the channel and often the whole view. The bright pass now saturates
      lightning emission (at most 35 before the usual 2%): the halo hugs the channel and fades with
      the stroke. Sky, clouds and lamps bloom as before. This departs from upstream's unbounded
      glow (restored in `a964d95`) on purpose.
- [x] Frames without coverage targets (the first frames of a natural strike, before the CPU has
      heard of it, and canvases over the 64 MiB budget, about 4K) read the strike gate in the
      bright pass and saturate whatever is far brighter than lit cloud.
- [x] Smooth channel: the tile worker now kinks it (angular per-row jitter), hangs short dim spurs
      off it and fills the slits branches cut across it. Same 9 px width, same ends. Built once per
      tile in the worker (about 0.1 s more); nothing extra per frame.
- [x] The first return stroke lights the forks too (dim violet, gone within 30 iterations). Before,
      only the leader showed them.
- [x] Jaggedness by type and polarity (share of the trunk's kinks kept): -CG 100% (the artwork),
      -CC 85%, -IC 75%, generator 60%, +IC 45%, +CC 40%, +CG 35%, superbolt 25%, hyperbolt 15%.
      The worker sends the trunk's smoothed path and kinks per tile; both ends are unchanged.
      Negative cloud channels slide the artwork's rows. Positive ones and the generator draw the
      path as a stroke, because sliding left the artwork's sideways steps as barbs. The stroke
      carries the same light and boosted width as the artwork (measured at 2 to 20 texels per
      pixel).
- [ ] IC, CC and positive CG draw the trunk only, without side branches.

Tests: `check-*.js` 132/132, `gpu-*.js` 30/41. The eleven failures also fail on `main`.

## 2026-12-21 — brighter lightning, colour and glow per strike type (build 2026-12-21.80)

- [x] Too weak after `.79`: the bright pass now saturates lightning emission toward 400 (was 35),
      half of that at 12,000 (was 600). Raising only that turned the channel into a smooth tube, so
      the post pass lets the lightning share of the glow grow only logarithmically above 0.25.
      On the same negative CG the white core is as wide as in `.79`, the kinks and forks stay, and
      the halo reaches much farther. Checked at night and in daylight.
- [x] Each type has its own colour and glow strength (`variantLook()`): -CG violet 1, -IC ice blue
      0.5, -CC blue 0.65, +IC lilac 0.75, generator cyan 0.85, +CC pink 0.9, +CG rose 1.4,
      superbolt gold 1.9, hyperbolt red-orange 2.4. Channel radiance is unchanged.
- [x] The coverage target is now RG16F (g = coverage x glow strength) within an 80 MiB budget.
- [ ] Cloud illumination stays neutral for every type.
- [ ] Frames without coverage targets (the first frames of a natural strike, canvases over about
      7 megapixels) glow at one strength for every type.
- [ ] In the test world, after several strikes in one session, superbolts and hyperbolts light a
      large white patch near the ground. A shorter session shows no such patch on `.79` or on this
      build. Cause not determined (turning Bloom Effects off proves nothing here, because a strike
      forces bloom on).

## 2026-12-21 — glow still weak on every type (build 2026-12-21.81)

**Superseded by build `.82`: the user rejected this cap-based result. Do not retune the cap;
the active-strike path now follows Niels747's raw bright pass and composite instead.**

Cause: two caps stacked. The bright pass let at most 400 of a stroke's light (60,000 at the HDR
ceiling) into the pyramid, and `shapedBloom()` then grew what was left only logarithmically above
0.25, keeping about 15% of it on the channel and 43% five pixels away. Every type ended up as the
same thin fringe.

- [x] The bright pass saturates toward 3,000 (was 400), half of that at 12,000 as before.
- [x] The post pass turns the lightning share into a halo in the squared hue that levels off below
      1, so it cannot clip to white, plus a white core on the channel. Glow below 0.25 is unchanged.
- [x] Short IC and CC arcs glow 1.5 to 2.0 (were 0.5 to 0.9), hyperbolt 3.2 (was 2.4).
- [ ] Mega strikes light the whole sky in their colour. Phone frame rate is unmeasured; the passes
      are the same as before.

## 2026-12-21 — upstream glow parity and strike-cost pass (build 2026-12-21.82)

- [x] Active strikes use Niels747's raw HDR × 0.02 bright-pass feed and raw bloom × 0.990
      composite, without the old cap, strike-type multiplier or `shapedBloom()` reduction.
- [x] The existing coverage mask and strike gate provide the same raw feed during the first
      frames before the CPU activity query answers, including canvases without coverage targets.
- [x] The realistic display rejects off-channel pixels before rod-bend math, skips zero-coverage
      trunk shaping, and avoids the second artwork fetch after the fork fade.
- [x] Optional 2× HDR supersampling is suspended during the strike/coverage tail without
      disposing its cached target; completed bloom pyramids are still reused on alternate frames.
- [ ] Real-device visual and FPS confirmation remains necessary. Shader compilation and GPU
      bright-pass/post-pass regression checks pass; no controlled phone or PC timing was supplied.


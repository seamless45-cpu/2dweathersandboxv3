#version 300 es
precision highp float;
precision highp sampler2D;
precision highp isampler2D;
precision highp sampler2DArray;

in vec2 fragCoord;    // pixel
in vec2 texCoord;     // this normalized

in vec2 texCoordXmY0; // left
in vec2 texCoordX0Ym; // down
in vec2 texCoordXpY0; // right
in vec2 texCoordX0Yp; // up

in vec2 onScreenUV;

uniform sampler2D baseTex;
uniform sampler2D waterTex;
uniform isampler2D wallTex;
uniform sampler2D lightTex;
uniform sampler2D noiseTex;
uniform sampler2D surfaceTextureMap;
uniform sampler2D curlTex;
uniform sampler2D lightningTex;        // the bolt: one channel, for a stroke
uniform sampler2D lightningDataTex;
uniform sampler2D lightningRenderStateTex;
uniform sampler2D lightningActiveTex; // 1 x 1 flag from the render-state pass: is any slot animating?
uniform sampler2D lightningDetailBoundsTex; // 1 x 1 union of active channel bounds
uniform bool lightningDetailOnly;
uniform bool lightningSceneDetailEnabled; // ordinary scene may omit pixels handled by the detail pass
uniform sampler2D lightningIlluminationTex; // half-resolution smooth lightning-light field
uniform bool lightningIlluminationEnabled; // false uses the exact per-pixel fallback
uniform vec2 lightningIlluminationSceneTexelSize;

uniform sampler2D ambientLightTex;

uniform vec2 aspectRatios; // [0] Sim       [1] canvas

#define URBAN 0
#define FIRE_FOREST 1
#define SNOW_FOREST 2
#define FOREST 3
#define INDUS 4


uniform vec2 resolution; // sim resolution
uniform vec2 texelSize;

uniform float cellHeight; // in meters

uniform float dryLapse;
uniform float sunAngle;

uniform float minShadowLight;

uniform vec3 view;   // Xpos  Ypos    Zoom
uniform vec4 cursor; // Xpos   Ypos  Size   type

uniform float displayVectorField;

uniform float iterNum;

layout(location = 0) out vec4 fragmentColor;
#ifndef SINGLE_MRT_DISPLAY
layout(location = 1) out vec4 lightningBloomOutput;
layout(location = 2) out vec4 lightningBackgroundOutput;
layout(location = 3) out vec4 lightningCoverageOutput;
#endif

#include "common.glsl"

// Lightning rods: masts standing on the terrain, placed with the Lightning Rod
// tool. Vapor generators (z = 3) share this pass: banded vent stacks that emit
// water vapour from their tip instead of collecting strikes. Rod data is sorted
// by position for spatial lookup.
uniform sampler2D rodDataTex; // sorted x, ground y, super-rod flag
uniform int rodCount;
uniform float rodThickness;     // half width of the mast, in cells
uniform float rodHeight;        // height of the mast, in cells

vec4 rodDataAt(int index)
{
  return texelFetch(rodDataTex, ivec2(index, 0), 0);
}
// Lower bound in the sorted rod table; no per-fragment scan of distant rods.
int rodLowerBound(float x)
{
  int lo = 0, hi = rodCount;
  while (lo < hi) {
    int mid = (lo + hi) / 2;
    if (rodDataAt(mid).x < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
uniform float originalBoltBottomU; // original artwork ground contact for rod alignment
// The tile's trunk (lightningGenerator.js, trunkPath): 256 points down the tile, two to a
// vector, each the smoothed path and the trunk's kink off it, in u.
uniform vec4 lightningPath[128];
// How much of that kinking the strike being drawn keeps; 1 is the tile as drawn.
float channelJaggedness = 1.0;

// Power lines: transmission pylons and sagging catenary conductors (RGBA32F x 2 rows).
// Row 0: (x1, baseY1, x2, baseY2) — if baseY2 < 0.0 only the pylon at (x1, baseY1) draws.
// Row 1: (sagNorm, pylonHeightNorm, stateFlags, arcIntensity)
uniform sampler2D powerLineDataTex;
uniform int powerLineCount;

#include "commonDisplay.glsl"

vec4 base, water;
ivec4 wall;
float lightIntensity;
vec2 lightSampleCoord;
bool lightIntensityLoaded;

void ensureLightIntensity()
{
  if (!lightIntensityLoaded) {
    lightIntensity = texture(lightTex, lightSampleCoord)[0] / standardSunBrightness;
    lightIntensityLoaded = true;
  }
}

vec3 color;
float opacity = 1.0;

vec3 emittedLight = vec3(0.); // pure light, like lightning
// Coverage is tracked separately from HDR radiance for display compositing.
float sampledStrikeCoverage = 0.0;
bool sampledFork = false;     // this pixel holds a leader fork
float sampledTrunkGain = 0.0; // composite-only shaping of the ordinary CG trunk
float lightningPixelCoverage = 0.0;
float lightningCoverageGain = 0.0; // applied to ordinary CG coverage in the composite
float lightningGlowGain = 1.0; // glow strength of the strike that lights this pixel most
vec3 lightningEmission = vec3(0.0);

float shadowLight;

vec3 onLight; // extra light that lights up objects, just like sunlight and shadowlight
// Whether any strike slot is animating and the exclusive upper bound of the
// highest live slot, read from the tiny gate texture. Quiet scenes skip the scan;
// a single early slot also avoids fetching known-empty slots for every pixel.
bool lightningStrikeActive = true;
int lightningStrikeSlotLimit = LIGHTNING_SLOTS;
vec3 rodGlow = vec3(0.0); // the rod's own light (tip corona, strike surge): drawn over whatever stands in front of it

// Fireworks are display-only HDR light, not weather-simulation particles. The
// CPU owns at most eight short-lived events and uploads their current ages;
// this function is entirely skipped when there is no active event. Keeping the
// result in rodGlow is intentional: it is additive light which remains in the
// bolt-free background, so lightning coverage cannot subtract a firework.
#define FIREWORK_SLOTS 8
uniform int fireworkCount;
uniform vec4 fireworkEvents[FIREWORK_SLOTS];  // launch xy, launch age, burst age
uniform vec4 fireworkStyles[FIREWORK_SLOTS]; // burst xy, intensity, total duration

vec3 fireworkRadiance()
{
  vec3 radiance = vec3(0.0);
  if (fireworkCount <= 0)
    return radiance;

  for (int i = 0; i < FIREWORK_SLOTS; i++) {
    if (i >= fireworkCount)
      continue;
    vec4 event = fireworkEvents[i];
    vec4 style = fireworkStyles[i];
    float age = max(event.z, 0.0);
    float burstAge = event.w;
    float duration = max(style.w, 0.1);
    float intensity = clamp(style.z, 1.0, 12.0);
    float seed = fract(event.x * 17.17 + event.y * 31.31 +
                       style.x * 13.7 + style.y * 7.1);
    vec2 launch = event.xy;
    vec2 burst = style.xy;
    float flight = max(age - burstAge, 0.001);

    // Most sky pixels are far from an event. Reject them before evaluating
    // trigonometry, HSV conversion, or the burst kernels; the margin covers the
    // rocket trail and the expanding/drooping spark field.
    vec2 pixelCoord = texCoord * resolution;
    vec2 launchPixel = launch * resolution;
    vec2 burstPixel = burst * resolution;
    float maxRadius = max(min(resolution.x, resolution.y) * 0.22, 1.0);
    float gravityDrop = burstAge > 0.0 ?
      min(0.012 * burstAge * burstAge, 0.20) * resolution.y : 0.0;
    vec2 burstDelta = pixelCoord - (burstPixel - vec2(0.0, gravityDrop));
    float eventMargin = max(min(resolution.x, resolution.y) * 0.25, 16.0);
    if (burstAge < 0.0) {
      if (pixelCoord.x < min(launchPixel.x, burstPixel.x) - eventMargin ||
          pixelCoord.x > max(launchPixel.x, burstPixel.x) + eventMargin ||
          pixelCoord.y < min(launchPixel.y, burstPixel.y) - eventMargin ||
          pixelCoord.y > max(launchPixel.y, burstPixel.y) + eventMargin)
        continue;
    } else if (abs(burstDelta.x) > maxRadius * 1.5 + eventMargin ||
               abs(burstDelta.y) > maxRadius * 1.5 + eventMargin) {
      continue;
    }

    float hue = fract(seed + 0.08);
    vec3 tint = hsv2rgb(vec3(hue, 0.78, 1.0));
    vec3 secondaryTint = hsv2rgb(vec3(fract(hue + 0.37), 0.62, 1.0));

    if (burstAge < 0.0) {
      // A curved comet ascent with a tapered, flickering ember trail and a
      // brief launch flash. The flight time is recovered from the two ages.
      float t = clamp(age / flight, 0.0, 1.0);
      vec2 rocket = mix(launch, burst, t);
      rocket.x += sin(t * 3.14159265) * 0.012 * (seed - 0.5);
      rocket.y += sin(t * 3.14159265) * 0.006 * (seed - 0.5);
      vec2 rocketDelta = (texCoord - rocket) * resolution;
      float head = exp(-dot(rocketDelta, rocketDelta) * 2.2);

      vec2 trailDelta = (texCoord - launch) * resolution;
      vec2 trailVector = (rocket - launch) * resolution;
      float trailT = clamp(dot(trailDelta, trailVector) /
                           max(dot(trailVector, trailVector), 1e-4), 0.0, 1.0);
      vec2 closest = trailVector * trailT;
      float trailDistance = length(trailDelta - closest);
      float trailWidth = mix(2.8, 0.8, t);
      float trail = exp(-(trailDistance * trailDistance) /
                        max(trailWidth * trailWidth, 0.05));
      float ember = pow(max(sin(trailT * 95.0 + seed * 31.0 + age * 38.0), 0.0), 8.0);
      float launchFlash = exp(-age * 20.0) * exp(-dot(trailDelta, trailDelta) * 0.9);
      float launchFade = smoothstep(0.0, 0.035, age) * (1.0 - smoothstep(0.84, 1.0, t));
      vec3 rocketColor = mix(vec3(1.0, 0.32, 0.06), tint, 0.42);
      radiance += rocketColor *
                  (head * 42.0 + trail * (5.0 + ember * 12.0) + launchFlash * 18.0) *
                  (intensity / 12.0) * launchFade;
    } else {
      // Two expanding shells and a hot core read as a real burst rather than a
      // single ring. Gravity bends the spark field downward as it ages.
      float burstDuration = max(duration - flight, 0.1);
      float burstLife = clamp(1.0 - burstAge / burstDuration, 0.0, 1.0);
      if (burstLife > 0.0) {
        vec2 delta = burstDelta;
        float radiusFromCenter = length(delta);
        float expansion = 1.0 - exp(-burstAge * 4.2);
        float radius = maxRadius * expansion;
        float angle = atan(delta.y, delta.x);
        float spokes = 24.0 + floor(seed * 20.0);
        float ray = pow(max(cos(angle * spokes + seed * 6.2831853), 0.0), 14.0);
        float shell = exp(-abs(radiusFromCenter - radius) * 1.65);
        float tail = exp(-max(radius - radiusFromCenter, 0.0) * 0.12) *
                     step(radiusFromCenter, radius);
        float innerRadius = radius * 0.68;
        float innerShell = exp(-abs(radiusFromCenter - innerRadius) * 2.2) *
          pow(max(cos(angle * (spokes * 0.73) + seed * 11.0), 0.0), 10.0);
        float core = exp(-radiusFromCenter * radiusFromCenter /
                         max(maxRadius * maxRadius * 0.008, 1e-4)) * exp(-burstAge * 7.0);
        float twinkle = 0.55 + 0.45 * sin(burstAge * 42.0 + seed * 20.0 +
                                         radiusFromCenter * 0.9);
        float fade = burstLife * burstLife;
        float burstLight = (ray * (shell + tail * 0.30) * twinkle +
                            innerShell * 0.42 + core * 2.8) * fade;
        vec3 burstColor = mix(tint, secondaryTint, 0.25 + 0.25 * sin(seed * 12.0));
        radiance += burstColor * burstLight * (10.0 + intensity * 2.5);
        radiance += vec3(1.0, 0.82, 0.58) * core * fade * (3.0 + intensity * 0.35);
      }
    }
  }
  return radiance;
}

// Derivatives captured before any divergent strike, terrain or cloud branches.
// These describe one actual HDR render-target pixel, including render scale/zoom.
vec2 screenTexDx, screenTexDy;
vec4 lightningCloudShape, lightningCloudCurve;
// Captured rod tip is resolved once per strike in the tiny render-state pass,
// then shared by every scene pixel that shades that slot.
float capturedStrikeRodTipY = -1.0;


const vec3 bareDrySoilCol = vec3(0.85, 0.60, 0.40) * vec3(0.85, 0.60, 0.40);
const vec3 bareWetSoilCol = vec3(0.5, 0.2, 0.1) * vec3(0.5, 0.2, 0.1);
const vec3 greenGrassCol = vec3(0.0, 0.7, 0.2) * vec3(0.0, 0.7, 0.2);
const vec3 dryGrassCol = vec3(0.843, 0.588, 0.294) * vec3(0.843, 0.588, 0.294);
const vec3 superLandBrownCol = vec3(0.36, 0.22, 0.11); // super land: browner than grass or soil, dry earth


vec4 surfaceTexture(int index, vec2 pos)
{
#define numTextures 5.;             // number of textures in the map
  const float texRelHeight = 1. / numTextures;
  pos.y = clamp(pos.y, 0.01, 0.99); // make sure position is within the subtexture
  pos /= numTextures;
  pos.y += float(index) * texRelHeight;
  return texture(surfaceTextureMap, pos);
}


vec3 getWallColor(float depth)
{
  vec3 vegetationCol = mix(greenGrassCol, dryGrassCol, max(1.0 - water[SOIL_MOISTURE] * (1. / fullGreenSoilMoisture), 0.)); // green to brown

  vec3 bareSoilCol = mix(bareDrySoilCol, bareWetSoilCol, map_rangeC(water[SOIL_MOISTURE], 0.0, 20.0, 0.0, 1.0));

  vec3 surfCol = mix(bareSoilCol, vegetationCol, min(float(wall[VEGETATION]) / 50., 1.));
  if (wall[TYPE] == WALLTYPE_SUPER_LAND)
    surfCol = mix(surfCol, superLandBrownCol, 0.75); // super land reads as brown earth, even where it has vegetation

  const vec3 rockCol = vec3(0.70);                                 // gray rock

  vec3 color = mix(surfCol, rockCol, clamp(depth * 0.35, 0., 1.)); // * 0.15


  color *= texture(noiseTex, vec2(texCoord.x * resolution.x, texCoord.y * resolution.y) * 0.2).rgb;                                   // add noise texture

  color = mix(color, vec3(1.0), clamp(min(water[SNOW], fullWhiteSnowHeight) / fullWhiteSnowHeight - max(depth * 0.3, 0.), 0.0, 1.0)); // mix in white for snow cover

  // Ground hail accumulation: translucent granular icy pale blue-white crust
  if (water[GROUND_HAIL] > 0.0) {
    float hailNoise = texture(noiseTex, vec2(texCoord.x * resolution.x, texCoord.y * resolution.y) * 0.65).r;
    float hailCover = clamp(min(water[GROUND_HAIL], fullWhiteSnowHeight * 0.75) / (fullWhiteSnowHeight * 0.75) - max(depth * 0.35, 0.0), 0.0, 1.0);
    vec3 hailCol = mix(vec3(0.76, 0.88, 0.98), vec3(0.96, 0.99, 1.0), hailNoise);
    color = mix(color, hailCol, hailCover * 0.92);
  }

  return color;
}

const vec2 lightningTexRes = vec2(2500.0, 5000.0); // the original tile: 9 px channel on a 2500 x 5000 sprite
const float lightningTexAspect = lightningTexRes.x / lightningTexRes.y;

float calcLightningTime(float startIterNum)
{
  float lightningTime = iterNum - startIterNum;
  return lightningTime / 5.0; // zero-latency flash timeline from trigger iteration
}

// The intensity curve used to peak at t=0 while the channel was still a
// dim leader, leaving the first return far weaker than later restrikes. Hold
// its peak through attachment and the return front, then rejoin the original
// curve before even the shortest IC restrike period. Do not extend the slot.
float firstReturnIntensity(float time, float intensity, float holdEnd, float fadeEnd)
{
  return (1.0 / 0.05 - 0.005) * intensity * intensity *
         (1.0 - smoothstep(holdEnd, fadeEnd, time));
}

float lightningIntensityOverTime(float Tin, vec2 lightningPos, float intensity)
{
  // The whole strike timeline is stretched or compressed by lifetimeScale so
  // intra-cloud flashes die sooner and +CC discharges linger - and the slot
  // manager holds the slot for exactly trainEnd * lifetimeScale, matching.
  float T0 = Tin / max(lightningLifetimeScale(vec4(lightningPos, 0., intensity)), 1e-3);

  vec4 strike = vec4(lightningPos, 0., intensity);
  float repeatPeriod = lightningRepeatPeriod(strike);          // per-strike spacing (shared with the slot manager)
  float numFlashes = lightningFlickers(strike);                 // 0.4

  float minT = max(T0 - (repeatPeriod * numFlashes), 0.);

  float T = max(mod(T0, repeatPeriod), minT);

  float curve = max((1. / (0.05 + pow(T * 2.0, 3.))) - 0.005, 0.) * pow(intensity, 2.0);
  return max(curve, firstReturnIntensity(Tin, intensity, 0.65, 0.78));
}

// Niels747's ordinary CG return curve: the leader occupies the first unit,
// then the original position-seeded restrike train and decay run unchanged.
float upstreamGroundIntensity(float time, vec2 pos, float intensity)
{
  float T0 = time - 1.0;
  float repeatPeriod = map_range(random2d(pos), 0.0, 1.0, 1.5, 3.0);
  float flashes = floor(map_range(random2d(pos * 2.737250), 0.0, 1.0, 1.0, max(intensity - 0.5, 0.0) * 2.0));
  float minT = max(T0 - repeatPeriod * flashes, 0.0);
  float T = max(mod(T0, repeatPeriod), minT);
  return max(1.0 / (0.05 + pow(T * 2.0, 3.0)) - 0.005, 0.0) * pow(intensity, 2.0);
}

// Visual timeline in the existing strike clock. A stepped leader grows from
// the source to the attachment point; after attachment a faster bright front
// runs back up the established path. This is an animation approximation:
// real return strokes are much faster than our iteration-based frame cadence.
float dischargeLeader(float time)
{
  float progress = clamp(time / 0.45, 0.0, 1.0) * 12.0;
  return min((floor(progress) + smoothstep(0.0, 0.42, fract(progress))) / 12.0, 1.0);
}

float dischargeBranchGrowth(float time, float root)
{
  return clamp((dischargeLeader(time) - root) * 4.5, 0.0, 1.0);
}

// Forks are leader channels, not persistent return-stroke filaments. Fade
// them after the first re-illumination; restrikes follow the established trunk.
float dischargeBranchFade(float time)
{
  return 1.0 - smoothstep(0.68, 1.10, time);
}

float groundChannelStage(float time, float fromCloud)
{
  float leader = dischargeLeader(time);
  float visible = 1.0 - smoothstep(leader, leader + 0.035, fromCloud);
  float returnFront = clamp((time - 0.45) / 0.20, 0.0, 1.0);
  float returned = smoothstep(1.0 - returnFront - 0.04, 1.0 - returnFront + 0.04, fromCloud);
  // Keep the growing leader visibly luminous before the return front arrives.
  // It is still far dimmer than the return, but supplies real HDR bloom.
  return visible * mix(0.003, 1.0, returned);
}

// IC/CC channels do not have a ground return stroke. Their leaders extend
// from their source, then a bright re-illumination follows the established
// path. Upper atmospheric sprites, jets and elves keep their own physics.
float cloudChannelStage(float time, float fromSource)
{
  float leader = dischargeLeader(time);
  float visible = 1.0 - smoothstep(leader, leader + 0.035, fromSource);
  float pulseArg = (fromSource - clamp((time - 0.45) / 0.24, 0.0, 1.0)) / 0.12;
  float pulse = exp(-pulseArg * pulseArg) * smoothstep(0.43, 0.48, time);
  return visible * (0.006 + 0.994 * smoothstep(0.40, 0.55, time) + pulse * 0.6);
}

float findCapturedRodTipY(float strikeX)
{
  int index = rodLowerBound(strikeX - 1e-5);
  if (index < rodCount) {
    vec4 rod = rodDataAt(index);
    if (abs(strikeX - rod.x) < 1e-5)
      return rod.y + rodHeight * ((rod.z > 0.5 && rod.z < 1.5) ? 1.8 : 1.0) / max(resolution.y, 1.0);
  }
  return -1.0;
}

// The simulation background can repeat horizontally, but a lightning event is
// owned by the canonical 0..1 world tile. Never replicate its channel into a
// neighboring rendered tile: near an edge that looks like it crossed the seam.
bool inLightningWorldTile()
{
  return texCoord.x >= 0.0 && texCoord.x < 1.0;
}

// The vertex and fragment stages share this validity test. An incomplete or
// stale state disables the optional path and leaves the ordinary renderer in
// control, so a bad bounds texel can never erase a strike.
bool lightningDetailStateValid()
{
  if (texelFetch(lightningActiveTex, ivec2(0, 0), 0).r < 0.5)
    return false;
  vec4 bounds = texelFetch(lightningDetailBoundsTex, ivec2(0, 0), 0);
  return all(lessThan(abs(bounds), vec4(1e20))) &&
         any(notEqual(bounds, vec4(0.0))) &&
         bounds.x <= bounds.y && bounds.z <= bounds.w;
}

// The detail vertex stage clamps the horizontal union to the canonical artwork
// tile. Use the same intersection here: an ordinary pixel may be skipped only
// when the detail draw actually covers it. In particular, a strike outside the
// union must remain on the ordinary path rather than disappearing with the
// optional target.
bool lightningDetailBoundsContain(vec4 bounds)
{
  bounds.x = max(bounds.x, 0.0);
  bounds.y = min(bounds.y, 1.0);
  return texCoord.x >= 0.0 && texCoord.x < 1.0 &&
         texCoord.y >= 0.0 && texCoord.y <= 1.0 &&
         bounds.x <= bounds.y && bounds.z <= bounds.w &&
         texCoord.x >= bounds.x && texCoord.x <= bounds.y &&
         texCoord.y >= bounds.z && texCoord.y <= bounds.w;
}

// Only the bounded lightning-detail pass uses this gate. Normal scene pixels
// always take the original path. Incomplete state disables detail rather than
// risking a clipped or stale channel.
bool lightningDetailFragmentVisible()
{
  if (!lightningDetailOnly)
    return true;
  if (!lightningDetailStateValid())
    return false;
  return lightningDetailBoundsContain(texelFetch(lightningDetailBoundsTex, ivec2(0, 0), 0));
}

// This is the same eligibility test used by the detail fragment's early-out.
// Keep the ordinary channel everywhere else (terrain, above-sky and near-surface
// overlays), while allowing the ordinary scene to skip only pixels that the
// optional target will replace.
bool lightningDetailSceneEligible()
{
  return texCoord.y >= 0.0 && texCoord.y <= 1.0 &&
         wall[DISTANCE] != 0 &&
         !(wall[VERT_DISTANCE] >= 0 && wall[VERT_DISTANCE] < 10);
}

float extTriWave(float x)
{
  return 4.0 * abs(fract(x) - 0.5) - 1.0;
}

// Lightning variant world scales are fixed in kilometres at the 12 km reference
// simulation height. Every constant written for that world has to be re-expressed
// for the current sim height, or the variants scale linearly with the texture
// height (and with the cell size when the vertical resolution changes).
float lightningHeightScale()
{
  return (cellHeight * float(resolution.y) * 0.001) / 12.0;
}

// Fractal triangular-wave jag for a channel: the same octave family and weights
// as the CC lightning (see ccFractalDisp), shared so every channel - CG bolts,
// external positive CGs - buckles
// the same way instead of wiggling its own way. t is the travel parameter in
// [0, 1], spanKm the channel length in kilometres, amp the lateral displacement
// of the channel in world units (fraction of the sim height).
float fractalLateralJag(float t, float spanKm, float seed, float amp)
{
  float norm = max(spanKm, 0.18 * lightningHeightScale());
  float s = t * spanKm;
  float f1 = 2.3 / norm, f2 = 6.1 / norm, f3 = 14.8 / norm;
  return (0.58 * extTriWave(s * f1 + seed) +
          0.28 * extTriWave(s * f2 + seed * 1.73 + 0.31) +
          0.13 * extTriWave(s * f3 + seed * 2.91 + 0.67)) * amp;
}

// d(fractalLateralJag)/dt, used to propagate mip gradients through the warp.
float fractalLateralJagDeriv(float t, float spanKm, float seed, float amp)
{
  float norm = max(spanKm, 0.18 * lightningHeightScale());
  float s = t * spanKm;
  float f1 = 2.3 / norm, f2 = 6.1 / norm, f3 = 14.8 / norm;
  float d1 = s * f1 + seed;
  float d2 = s * f2 + seed * 1.73 + 0.31;
  float d3 = s * f3 + seed * 2.91 + 0.67;
  float sgn1 = fract(d1) < 0.5 ? -1.0 : 1.0;
  float sgn2 = fract(d2) < 0.5 ? -1.0 : 1.0;
  float sgn3 = fract(d3) < 0.5 ? -1.0 : 1.0;
  return (0.58 * f1 * sgn1 + 0.28 * f2 * sgn2 + 0.13 * f3 * sgn3) * spanKm * amp * 4.0;
}

// Niels747's original linear-RGB artwork colour. Geometry functions still use
// this as a radiance carrier; the completed strike is re-coloured below from
// its cached Kelvin temperature, so this constant is not the final lightning hue.
const vec3 upstreamLightningColor = vec3(0.70, 0.57, 1.0);

// Channel colour (rgb, brightest linear component 1) and glow strength (a, next
// to an ordinary negative CG). The caller supplies the strike's temperature;
// the class only controls glow, preserving the established bloom behaviour.
// Positive strokes carry more current and therefore glow harder, but their
// colour still comes from the hot blackbody spectrum rather than a pink/gold tint.
vec4 variantLook(float kelvin, bool isFlash, bool isPositiveIC, bool isCloudToCloud, bool isPositiveCC,
                 bool isGeneratorStrike, bool isExternalPositive, bool isSuperbolt, bool isHyperbolt)
{
  vec3 channelColor = planckBlackbody(kelvin);
  return variantLookWithColor(channelColor, isFlash, isPositiveIC, isCloudToCloud, isPositiveCC,
                              isGeneratorStrike, isExternalPositive, isSuperbolt, isHyperbolt);
}

// Keep the original channel radiance. The artwork's 100,000-unit return
// brightness and upstream color already provide Niels747's bright white core;
// do not add a second global gain or shoulder before bloom.
vec3 displayLightningRadiance(vec3 radiance)
{
  return max(radiance, vec3(0.0));
}

// Preserve saturated channel radiance while suppressing low-coverage haze.
// Gradual coverage remains nonzero for thin, minified branches.
float lightningCoverage(float sampleValue, float threshold)
{
  float coverage = clamp((sampleValue - threshold) / (1.0 - threshold), 0.0, 1.0);
  return pow(coverage, 1.2);
}

// Two taps along the elongated projected footprint retain fine texture
// detail without disabling mip filtering or increasing the HDR render scale.
// Gradients are captured outside the divergent lightning slot loop.
vec3 sampleLightningArtwork(sampler2D artworkTex, vec2 uv, vec2 gradX, vec2 gradY)
{
  vec2 size = vec2(textureSize(artworkTex, 0));
  float lenX = length(gradX * size);
  float lenY = length(gradY * size);
  if (max(lenX, lenY) <= 1.5 * max(min(lenX, lenY), 1.0))
    return textureGrad(artworkTex, uv, gradX, gradY).rgb;
  bool majorX = lenX > lenY;
  vec2 major = majorX ? gradX : gradY;
  vec2 dx = majorX ? gradX * 0.5 : gradX;
  vec2 dy = majorX ? gradY : gradY * 0.5;
  return 0.5 * (textureGrad(artworkTex, uv - major * 0.25, dx, dy).rgb +
                textureGrad(artworkTex, uv + major * 0.25, dx, dy).rgb);
}

// Artwork stores trunks in red and forks in green. Forks tagged with a low
// green value are omitted for positive discharges; this is selected per fork
// at generation time, not per fragment or animation frame.
float artworkBranchCoverage(float sampleValue, bool positive)
{
  float threshold = positive ? 0.36 : 0.004;
  return lightningCoverage(sampleValue, threshold);
}

vec2 ccRotate(vec2 v, float angle)
{
  float c = cos(angle);
  float s = sin(angle);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

vec2 ccFractalDisp(float s, float span, float jagPhase, float jagScale)
{
  float hScale = lightningHeightScale();
  float normLen = max(span, 0.18 * hScale);
  float f1 = 2.3 / normLen;
  float f2 = 6.1 / normLen;
  float f3 = 14.8 / normLen;

  float x1 = s * f1 + jagPhase;
  float x2 = s * f2 + jagPhase * 1.73 + 0.31;
  float x3 = s * f3 + jagPhase * 2.91 + 0.67;

  float d = (0.58 * extTriWave(x1) +
             0.28 * extTriWave(x2) +
             0.06 * extTriWave(x3)) * jagScale;

  float sgn1 = fract(x1) < 0.5 ? -4.0 : 4.0;
  float sgn2 = fract(x2) < 0.5 ? -4.0 : 4.0;
  float sgn3 = fract(x3) < 0.5 ? -4.0 : 4.0;
  float slope = (0.58 * sgn1 * f1 + 0.28 * sgn2 * f2 + 0.06 * sgn3 * f3) * jagScale;
  return vec2(d, clamp(slope, -2.5, 2.5));
}

// Signed-distance core + sheath evaluation for a forked side branch.
// Returns vec2(coreMask, combinedSignal).
// pixelT is the pixel footprint in the same units as target - callers compute
// it from the captured screenTexDx/Dy so the branch is anti-aliased at any zoom
// (a distance-shaped edge narrower than a pixel breaks into stair-stepped
// dashes otherwise).
vec2 ccEvalBranch(vec2 target, vec2 bStart, vec2 bDir, float bLen, float curveSign,
                  float seed, float coreW, float weight, float pixelT)
{
  float hScale = lightningHeightScale();
  vec2 bNorm = vec2(-bDir.y, bDir.x);
  vec2 rel = target - bStart;
  float along = dot(rel, bDir);
  float perp = dot(rel, bNorm);
  if (along < -0.015 * hScale || along > bLen + 0.025 * hScale || abs(perp) > bLen * 0.58)
    return vec2(0.0);

  float bt = clamp(along / max(bLen, 1e-4), 0.0, 1.0);
  float arch = curveSign * 0.11 * bLen * sin(PI * bt);
  float jagScale = clamp(bLen * 0.095, 0.008 * hScale, 0.028 * hScale);
  vec2 jag = ccFractalDisp(along, max(bLen, 0.12 * hScale), seed * 11.3, jagScale);
  float rootPin = smoothstep(0.0, 0.08, bt) * (1.0 - 0.30 * bt);
  float centerPerp = arch + jag.x * rootPin;
  float rootT = clamp(bt / 0.08, 0.0, 1.0);
  float rootSmooth = rootT * rootT * (3.0 - 2.0 * rootT);
  float rootDerivative = (6.0 * rootT * (1.0 - rootT) / 0.08 * (1.0 - 0.30 * bt) - 0.30 * rootSmooth) / max(bLen, 1e-4);
  float slope = jag.y * rootPin + jag.x * rootDerivative + curveSign * 0.11 * PI * cos(PI * bt);
  float dist = abs(perp - centerPerp) * inversesqrt(1.0 + clamp(slope * slope, 0.0, 6.25));

  float endMask = smoothstep(-0.006 * hScale, 0.004 * hScale, along) * (1.0 - smoothstep(bLen - 0.006 * hScale, bLen + 0.008 * hScale, along));
  float taper = mix(0.74, 0.26, bt);
  float bw = max(coreW * taper, 0.0011 * hScale);
  // Filter the core profile over the pixel it will be drawn on (the same
  // Gaussian footprint idiom as channelGlow), preserving integrated energy:
  // a branch narrower than a pixel dims smoothly instead of dissolving into
  // dashes or sparkling along its path.
  float aa = max(pixelT, 1e-6);
  float f2 = bw * bw + 0.5625 * aa * aa;
  float invF = inversesqrt(f2);
  float core = exp(-dist * dist * invF * invF) * clamp(bw * invF, 0.0, 1.0) * endMask;
  float halo = exp(-dist / max(bw * 3.0, 0.0040 * hScale)) * 0.20 * endMask;
  float fade = (1.0 - smoothstep(0.10, 1.0, bt)) * weight;
  return vec2(core * fade, (core + halo) * fade);
}

// Turns the pre-thresholded red channel into the area of this pixel the trunk covers. The
// trunk is 9 px of a 2500 px wide tile. Minified, the mip chain has already averaged it.
// Magnified, its one-texel bilinear ramp is narrowed to one pixel around the drawn edge
// (half coverage), so the channel keeps its width without stair steps.
float boltTrunkCoverage(float trunk, vec2 gradX, vec2 gradY)
{
  float width = float(textureSize(lightningTex, 0).x);
  float texelsPerPixel = length(vec2(gradX.x, gradY.x)) * width; // across the channel
  float covered = clamp((trunk - 0.5) / clamp(texelsPerPixel, 0.0625, 1.0) + 0.5, 0.0, 1.0);
  // Most pixels in the channel's bounding rectangle are outside the actual stroke. Avoid the
  // width, smoothstep and gain work when there is no coverage; the result is identical to the
  // old covered == 0 branch, including the sampledTrunkGain side effect.
  if (covered <= 0.0) {
    sampledTrunkGain = 0.0;
    return 0.0;
  }
  // Only the composite is shaped, so bloom keeps the true area. Mip filtering leaves a line
  // of one or two pixels short of full coverage, which reads grey next to its forks: raise
  // its contrast. A trunk thinner than a pixel is brightened up to 3.6x to stay visible.
  float widthPx = width * 9.0 / 2500.0 / max(texelsPerPixel, 1e-4);
  float shaped = mix(covered, smoothstep(0.05, 0.95, covered), clamp(widthPx - 0.5, 0.0, 1.0));
  // The floor matters: where the composite gets almost no coverage for light the HDR scene
  // holds, the post pass tonemaps the raw radiance into a white pixel.
  sampledTrunkGain = covered > 0.0 ? max(shaped / max(covered, 1e-4), 0.5) * clamp(1.0 / widthPx, 1.0, 3.6) : 0.0;
  return covered;
}

// The cloud-to-ground channel: fires immediately on trigger with no fixed
// pre-strike latency, written at the stroke's own curve times mainBoltBrightness.
// The light it throws is the bolt itself plus one tight lobe on the cloud around
// it, and the bloom takes two percent of it once the bright pass has saturated it.
// There is no easing of the tail and no second, wide lobe: a stroke goes from white
// to gone as fast as the curve does. When captured by a lightning rod, the channel
// terminates squarely on the rod's copper tip instead of passing underground.
vec3 displayLightning(vec2 pos, float originX, float lightningTime, float currentLightningIntensity)
{
  if (!inLightningWorldTile())
    return vec3(0.0);
  float rodTipY = capturedStrikeRodTipY;
  bool rodHit = rodTipY >= 0.0;
  if (rodHit && texCoord.y < rodTipY)
    return vec3(0);

  float topY = rodHit ? max(pos.y, rodTipY + 0.04) : pos.y;
  float bottomY = rodHit ? rodTipY : 0.0;
  float spanY = max(topY - bottomY, 0.04);
  float scaleMult = 1. / spanY; // 1.0 means lightning is as tall as the simheight

  // Y is unaffected by lateral distortion. Reject off-channel pixels before doing the
  // rod-only bend, smoothstep and derivative setup; this is the same bounds test as before,
  // but it now actually protects the expensive part of the calculation.
  float lightningY = (texCoord.y - topY) * -scaleMult;
  if (lightningY < 0.01 || lightningY > 1.01)
    return vec3(0.0);

  vec2 lightningTexCoord;
  // A captured leader keeps its cloud origin and bends toward the mast only
  // near the ground instead of translating the entire bolt to the rod.
  float descent = clamp((topY - texCoord.y) / spanY, 0.0, 1.0);
  float bendT = clamp((descent - 0.35) / 0.65, 0.0, 1.0);
  float bend = bendT * bendT * (3.0 - 2.0 * bendT);
  float originOffset = rodHit ? originX - pos.x : 0.0;
  lightningTexCoord.x = texCoord.x - pos.x - originOffset * (1.0 - bend);
  lightningTexCoord.y = lightningY;

  lightningTexCoord.x *= scaleMult * aspectRatios[0] / lightningTexAspect;

  // Use the upstream artwork directly, without the fork's additional warp or
  // procedural branches. Keep only the rod shear needed to meet a captured tip.
  float uShift = rodHit ? (originalBoltBottomU - 0.5) * pow(clamp(lightningTexCoord.y, 0.0, 1.0), 1.25) : 0.0;
  lightningTexCoord.x += 0.5 + uShift;
  if (lightningTexCoord.x < 0.01 || lightningTexCoord.x > 1.01)
    return vec3(0.0);

  // Niels747 reads this artwork at level 0 only (linear filtering, no mips) and then cuts
  // it at 0.95, which breaks a minified channel into dots and leaves stair steps when
  // magnified. The red channel is that cut applied before filtering, so mips average it.
  const float branchShowFactor = 2.5;
  const float leaderBrightness = 50000.0;
  const float mainBoltBrightness = 100000.0;
  const float returnThreshold = 0.95;
  const float forkRadiance = 0.8; // HDR, before the strike loop's 2x channel gain
  vec2 uvScale = vec2(scaleMult * aspectRatios[0] / lightningTexAspect, -scaleMult);
  vec2 gradX = screenTexDx * uvScale, gradY = screenTexDy * uvScale;
  // Fetch the RG artwork once. The main-return path uses both channels; the
  // old second textureGrad for forks was a full extra texture fetch per pixel.
  vec2 artwork = textureGrad(lightningTex, lightningTexCoord, gradX, gradY).rg;
  float trunk = boltTrunkCoverage(artwork.r, gradX, gradY);
  float pixVal;
  if (lightningTime > 1.0) { // main bolt
    sampledStrikeCoverage = trunk;
    // The first return stroke lights the forks too, dim violet next to the white trunk.
    // They fade within it; restrikes follow the main channel only. Compute the fade before
    // the zero-trunk guard: forks can still emit after the trunk has disappeared.
    float forkFade = 1.0 - smoothstep(0.1, 1.5, lightningTime - 1.0);
    if (trunk <= 0.0 && forkFade <= 0.0)
      return vec3(0.0);
    pixVal = trunk * (1.0 - returnThreshold); // the upstream radiance of a covered pixel
    currentLightningIntensity *= mainBoltBrightness;
    pixVal *= currentLightningIntensity;
    if (forkFade > 0.0) {
      vec2 art = artwork;
      // Square root: thin forks and mip-averaged ones stay visible.
      float fork = clamp(1.15 * sqrt(max(art.g - art.r, 0.0)) - 0.08, 0.0, 1.0);
      sampledStrikeCoverage = max(trunk, fork);
      pixVal += fork * forkRadiance * forkFade;
    }
  } else { // stepped leader, growing from the top to the bottom
    float threshold = clamp(1.0 - lightningTime * branchShowFactor + lightningTexCoord.y * branchShowFactor, 0.0, 1.0);
    // The full-brightness trunk appears as soon as the threshold drops below 1. Forks are
    // what green holds beyond red; they appear by brightness. Read them at level 0: a mip
    // average of a thin, dim fork falls below the threshold and erases it.
    float reached = threshold < 1.0 ? trunk : 0.0;
    vec2 texel = textureLod(lightningTex, lightningTexCoord, 0.0).rg;
    float forks = clamp((texel.g - texel.r - threshold) / max(1.0 - threshold, 1e-5), 0.0, 1.0);
    sampledFork = forks > 0.0;
    sampledStrikeCoverage = max(reached, forks);
    pixVal = sampledStrikeCoverage * (1.0 - threshold) * leaderBrightness;
  }

  vec3 lightningCol = upstreamLightningColor;

  vec3 outputColor = max(pixVal * lightningCol, vec3(0));

  return outputColor;
}

// Shared coverage sampler for bolt artwork; bounds-check before sampling.
float sampleArtworkCoverage(sampler2D artworkTex, float u, float t, vec2 gradX, vec2 gradY)
{
  if (u < 0.01 || u > 0.99 || t < 0.01 || t > 0.99)
    return 0.0;
  float coverage = textureGrad(artworkTex, vec2(u, t), gradX, gradY).r;
  sampledStrikeCoverage = coverage;
  return sampledStrikeCoverage;
}

// Project the original bolt tile onto a path. Only the trunk (the pre-thresholded red
// channel) is drawn here; the endpoint shear keeps captured rods and
// cloud-to-cloud targets attached to the generated bolt's actual lower tip.
// Other variants keep a share of the trunk's kinks (channelJaggedness). From 0.7 up that is the
// artwork with each row slid towards the smoothed path: continuous, so it cannot break, and
// still at both ends. Below it a slide leaves the artwork's sideways steps standing out as
// barbs, so the path itself is drawn as a stroke.
float adaptedUpstreamArtwork(float u, float t, vec2 gradX, vec2 gradY)
{
  float shear = originalBoltBottomU - 0.5;
  u += shear * clamp(t, 0.0, 1.0);
  float x = clamp(t, 0.0, 1.0) * 255.0;
  int i = min(int(x), 254);
  vec4 first = lightningPath[i / 2], second = lightningPath[(i + 1) / 2];
  vec2 above = i % 2 == 0 ? first.xy : first.zw;
  vec2 below = i % 2 == 0 ? second.zw : second.xy;
  vec2 here = mix(above, below, x - float(i)); // (smoothed path, kink)
  vec2 slope = (below - above) * 255.0;        // per unit of t
  if (channelJaggedness >= 0.7) {
    float smoothing = 1.0 - channelJaggedness;
    u += smoothing * here.y;
    if (u < 0.01 || u > 0.99 || t < 0.01 || t > 0.99)
      return 0.0;
    float dudt = shear + smoothing * slope.y;
    gradX.x += dudt * gradX.y;
    gradY.x += dudt * gradY.y;
    return sampleArtworkCoverage(lightningTex, u, t, gradX, gradY);
  }
  if (t < 0.01 || t > 0.99 || here.x <= 0.0) // no path until the tile arrives
    return 0.0;
  float path = here.x + channelJaggedness * here.y;
  float pathSlope = slope.x + channelJaggedness * slope.y;
  float across = u - path;
  float pixel = max(length(vec2(gradX.x + (shear - pathSlope) * gradX.y,
                                gradY.x + (shear - pathSlope) * gradY.y)), 1e-6);
  // As wide and soft as the artwork measures: its 9 px stroke and zigzags put 12.5 px of light on
  // the same path, and a tent 1.25 pixels either way matches its mip edges at every zoom.
  float halfWidth = 0.0025 * sqrt(1.0 + 0.25 * pathSlope * pathSlope); // the tile is twice as tall as wide
  vec2 edge = clamp(vec2(across + halfWidth, across - halfWidth) / (1.25 * pixel), -1.0, 1.0);
  vec2 cdf = 0.5 + edge - 0.5 * edge * abs(edge);
  float coverage = cdf.x - cdf.y;
  sampledStrikeCoverage = coverage;
  return coverage;
}

// Project a bent cloud channel in a local orthonormal frame. The asymmetric
// arch has exact endpoints and a single-valued mapping, so no per-pixel nearest
// cubic search is needed. Derivatives follow the same warp for textureGrad.
bool cloudCurveProjection(vec2 start, vec2 end, float bow, float skew,
                          out float u, out float t, out vec2 gradX, out vec2 gradY)
{
  vec2 delta = end - start;
  float span = length(delta);
  if (span < 1e-4) return false;
  vec2 tangent = delta / span;
  vec2 normal = vec2(-tangent.y, tangent.x);
  vec2 point = vec2(texCoord.x * aspectRatios[0], texCoord.y) - start;
  t = dot(point, tangent) / span;
  if (t < 0.01 || t > 0.99) return false;
  float asym = 1.0 + skew * (2.0 * t - 1.0);
  float profile = t * (1.0 - t) * asym;
  float slope = (1.0 - 2.0 * t) * asym + 2.0 * skew * t * (1.0 - t);
  u = 0.5 + (dot(point, normal) / span - bow * profile) / lightningTexAspect;
  vec2 pixelX = vec2(screenTexDx.x * aspectRatios[0], screenTexDx.y);
  vec2 pixelY = vec2(screenTexDy.x * aspectRatios[0], screenTexDy.y);
  float tx = dot(pixelX, tangent) / span;
  float ty = dot(pixelY, tangent) / span;
  gradX = vec2((dot(pixelX, normal) / span - bow * slope * tx) / lightningTexAspect, tx);
  gradY = vec2((dot(pixelY, normal) / span - bow * slope * ty) / lightningTexAspect, ty);
  return true;
}

// IC channels sweep through different tilted, asymmetric arches while retaining
// the original detailed artwork, width, timing and polarity-specific span.
vec3 displayAdaptedFlash(vec2 pos, float lightningTime, float currentLightningIntensity, bool positive)
{
  if (!inLightningWorldTile()) return vec3(0.0);
  float height = (positive ? 0.095 : 0.075) * lightningHeightScale();
  float lengthWorld = height * 2.0;
  // A conservative square covers every angle, curve and artwork edge.
  vec2 offset = vec2((texCoord.x - pos.x) * aspectRatios[0], texCoord.y - pos.y);
  if (max(abs(offset.x), abs(offset.y)) > lengthWorld * 1.7) return vec3(0.0);
  vec2 axis = lightningCloudShape.zw;
  vec2 center = vec2(pos.x * aspectRatios[0], pos.y);
  vec2 start = center - axis * lengthWorld * 0.5;
  vec2 end = center + axis * lengthWorld * 0.5;
  float bow = lightningCloudCurve.x;
  float skew = lightningCloudCurve.y;
  float u, t; vec2 gradX, gradY;
  if (!cloudCurveProjection(start, end, bow, skew, u, t, gradX, gradY)) return vec3(0.0);
  float coverage = adaptedUpstreamArtwork(u, t, gradX, gradY);
  if (coverage <= 0.0) return vec3(0.0);
  float stage = cloudChannelStage(lightningTime, abs(t - 0.5) * 2.0);
  return upstreamLightningColor * coverage * currentLightningIntensity * (positive ? 3600.0 : 2400.0) * stage;
}
vec3 displayFlash(vec2 pos, float lightningTime, float currentLightningIntensity)
{
  return displayAdaptedFlash(pos, lightningTime, currentLightningIntensity, false);
}
vec3 displayPositiveFlash(vec2 pos, float lightningTime, float currentLightningIntensity)
{
  return displayAdaptedFlash(pos, lightningTime, currentLightningIntensity, true);
}

// The positive CG arc, quadratic in t. With the storm far to the side it leaves level, rises
// a little and plunges onto the strike point. As the origin comes over the strike point
// (every manual click) it straightens into a vertical channel: a fixed climb there came
// back down the same line, which tore the artwork.
float extArcBend(float Hw, float V)
{
  return mix(-1.0, 0.7, min(Hw * Hw / (V * V), 1.0));
}

vec2 evalExtArc(float t, float Hw, float V)
{
  float b = extArcBend(Hw, V);
  return vec2(Hw * (1.0 - t) * (1.0 - 0.3 * t), V * (1.0 + t * (b - (1.0 + b) * t)));
}

vec2 evalExtArcDeriv(float t, float Hw, float V)
{
  float b = extArcBend(Hw, V);
  return vec2(Hw * (0.6 * t - 1.3), V * (b - 2.0 * (1.0 + b) * t));
}

// Start of the nearest-point search: the t where the arc, projected on a direction it only
// ever moves down, passes the pixel. Closed form and continuous across pixels, so the
// search cannot jump from one part of the arc to another.
float extArcStart(vec2 p, float Hw, float V)
{
  float reach = abs(Hw), b = extArcBend(Hw, V);
  vec2 d = normalize(vec2(min(reach, V), V));
  float P = d.x * reach, Q = d.y * V;
  float qa = 0.3 * P - Q * (1.0 + b), qb = Q * b - 1.3 * P; // qb < 0
  float qc = P + Q - dot(vec2(p.x * sign(Hw), p.y), d);
  return clamp(2.0 * qc / (sqrt(max(qb * qb - 4.0 * qa * qc, 0.0)) - qb), 0.0, 1.0);
}

// External positive CG ("bolt from the blue"): emerges from the upper storm
// cloud at originX, arches laterally out into clear air far from the storm core,
// and plunges down to groundPos.x (or squarely onto a capturing rod's tip).
vec3 displayExternalLightning(vec2 groundPos, float originX, float lightningTime, float currentLightningIntensity, vec3 lightningColor, float branchTime)
{
  if (!inLightningWorldTile())
    return vec3(0.0);
  float hScale = lightningHeightScale();
  float rodTipY = capturedStrikeRodTipY;
  float endY = rodTipY >= 0.0 ? rodTipY : 0.0;
  float relX = texCoord.x - groundPos.x;
  float dxWrap = originX - groundPos.x;
  float Hw = dxWrap * aspectRatios[0];
  float topY = rodTipY >= 0.0 ? max(groundPos.y, endY + 0.04) : groundPos.y;
  float V = max(topY - endY, 0.05);
  float pxw = relX * aspectRatios[0];
  float pyw = texCoord.y - endY;
  float pad = 0.35 * max(V, 0.35);

  if (pxw < min(0.0, Hw) - pad || pxw > max(0.0, Hw) + pad ||
      pyw < 0.0 || pyw > V * 1.25 + pad)
    return vec3(0.0);

  vec2 target = vec2(pxw, pyw);
  float t = extArcStart(target, Hw, V);
  for (int it = 0; it < 2; it++) {
    vec2 dC = evalExtArcDeriv(t, Hw, V);
    t = clamp(t + dot(target - evalExtArc(t, Hw, V), dC) / dot(dC, dC), 0.0, 1.0);
  }

  vec2 c = evalExtArc(t, Hw, V);
  vec2 dC = evalExtArcDeriv(t, Hw, V);
  float dLen = length(dC);
  vec2 tanDir = dLen > 1e-5 ? dC / dLen : vec2(0.0, -1.0);
  vec2 normDir = vec2(-tanDir.y, tanDir.x);

  float dPerp = dot(target - c, normDir);
  float scaleLen = max(V, 0.25 * hScale);
  float u = 0.5 + dPerp / (scaleLen * lightningTexAspect);
  vec2 pixelX = vec2(screenTexDx.x * aspectRatios[0], screenTexDx.y);
  vec2 pixelY = vec2(screenTexDy.x * aspectRatios[0], screenTexDy.y);
  float alongScale = max(dLen, 1e-4);
  vec2 gradX = vec2(dot(pixelX, normDir) / (scaleLen * lightningTexAspect), dot(pixelX, tanDir) / alongScale);
  vec2 gradY = vec2(dot(pixelY, normDir) / (scaleLen * lightningTexAspect), dot(pixelY, tanDir) / alongScale);
  float pixVal = adaptedUpstreamArtwork(u, t, gradX, gradY);
  if (pixVal <= 0.0) return vec3(0.0);
  const float extBoltBrightness = 3000.0;
  return max(pixVal * currentLightningIntensity * extBoltBrightness *
             groundChannelStage(lightningTime, t) * lightningColor, vec3(0.0));
}

// CC uses the actual two cloud endpoints, with a stable varied arch in their
// local frame. No nearest-point iterations or per-pixel cubic search are needed.
vec3 displayCloudToCloudLightning(vec2 targetPos, vec2 originPos, bool isPositiveCC,
                                  float lightningTime, float ccCurve)
{
  if (!inLightningWorldTile()) return vec3(0.0);
  vec2 start = vec2(originPos.x * aspectRatios[0], originPos.y);
  vec2 end = vec2(targetPos.x * aspectRatios[0], targetPos.y);
  float span = length(end - start);
  if (span < 1e-4) return vec3(0.0);
  vec2 point = vec2(texCoord.x * aspectRatios[0], texCoord.y);
  vec2 pad = vec2(span * 1.1);
  if (any(lessThan(point, min(start, end) - pad)) ||
      any(greaterThan(point, max(start, end) + pad))) return vec3(0.0);
  float bow = lightningCloudCurve.x;
  float skew = lightningCloudCurve.y;
  float u, t; vec2 gradX, gradY;
  if (!cloudCurveProjection(start, end, bow, skew, u, t, gradX, gradY)) return vec3(0.0);
  float pixVal = adaptedUpstreamArtwork(u, t, gradX, gradY);
  if (pixVal <= 0.0) return vec3(0.0);
  const float ccBaseBrightness = 900.0;
  return upstreamLightningColor * pixVal * cloudChannelStage(lightningTime, t) * ccCurve * ccBaseBrightness;
}

// A lightning-generator discharge: the rod called a cloud down. The leader
// leaves the cloud source and burns down toward the tip; the return stroke
// runs back up the same channel, and there is only the one stroke. Drawn
// with the same Niels747 artwork on a stiffer, shorter arc, timed on the
// /120 clock so the whole event spans about half a second.
vec3 displayGeneratorStrike(vec2 targetPos, vec2 originPos, float lightningTime, float currentLightningIntensity)
{
  if (!inLightningWorldTile()) return vec3(0.0);
  vec2 start = vec2(originPos.x * aspectRatios[0], originPos.y);
  vec2 end = vec2(targetPos.x * aspectRatios[0], targetPos.y);
  float span = length(end - start);
  if (span < 1e-4) return vec3(0.0);
  vec2 point = vec2(texCoord.x * aspectRatios[0], texCoord.y);
  vec2 pad = vec2(span * 1.1);
  if (any(lessThan(point, min(start, end) - pad)) ||
      any(greaterThan(point, max(start, end) + pad))) return vec3(0.0);
  float bow = lightningCloudCurve.x;
  float skew = lightningCloudCurve.y;
  float u, t; vec2 gradX, gradY;
  if (!cloudCurveProjection(start, end, bow, skew, u, t, gradX, gradY)) return vec3(0.0);
  float pixVal = adaptedUpstreamArtwork(u, t, gradX, gradY);
  if (pixVal <= 0.0) return vec3(0.0);
  const float generatorBrightness = 1500.0;
  return upstreamLightningColor * pixVal * groundChannelStage(lightningTime, t) * currentLightningIntensity * generatorBrightness;
}



float saturate(float x) { return min(1.0, max(0.0, x)); }
vec3 saturate(vec3 x) { return min(vec3(1., 1., 1.), max(vec3(0., 0., 0.), x)); }


vec3 bump3y(vec3 x, vec3 yoffset)
{
  vec3 y = vec3(1., 1., 1.) - x * x;
  y = saturate(y - yoffset);
  return y;
}
vec3 spectral_zucconi(float w)
{
  // w: [400, 700] wavelenght(nm)
  // x: [0,   1]
  float x = saturate((w - 400.0) / 300.0);
  const vec3 cs = vec3(3.54541723, 2.86670055, 2.29421995);
  const vec3 xs = vec3(0.69548916, 0.49416934, 0.28269708);
  const vec3 ys = vec3(0.02320775, 0.15936245, 0.53520021);
  return bump3y(cs * (x - xs), ys);
}


vec4 computeAirColor(vec2 bndFragCoord)
{
  shadowLight = minShadowLight;

  // fragmentColor = vec4(vec3(light),1); return; // View light texture for debugging

  float cloudwater = water[CLOUD];
  float precip = water[PRECIPITATION];
  float smoke = water[SMOKE];

  float cloudDensity = max(cloudwater * 13.6, 0.0);
  float opacity = 0.0;
  vec3 color = vec3(0.0);
  bool detailScene = lightningSceneDetailEnabled && lightningDetailStateValid() &&
                     lightningDetailSceneEligible() &&
                     lightningDetailBoundsContain(texelFetch(lightningDetailBoundsTex, ivec2(0, 0), 0));

  if (cloudDensity > 0.0 || precip > 0.0 || smoke > 0.0) {
    if (!lightningDetailOnly) {
    float totalDensity = cloudDensity + precip * 0.8; // visualize precipitation
    float cloudOpacity = totalDensity > 0.0 ? clamp(1.0 - (1.0 / (1.0 + totalDensity)), 0.0, 1.0) : 0.0;

    if (smoke <= 0.0) {
      // Pure cloud/precipitation (most non-clear air): skip smoke/fire math and blend division.
      opacity = cloudOpacity;
      if (opacity > 1e-4)
        color = vec3(1.0 / (cloudwater * 0.005 + 1.0));
    } else {
      vec3 cloudCol = vec3(1.0 / (cloudwater * 0.005 + 1.0)); // 0.10 white to black
      const vec3 smokeThinCol = vec3(0.8, 0.51, 0.26);
      const vec3 smokeThickCol = vec3(0., 0., 0.);

      float smokeOpacity = clamp(1. - (1. / (smoke + 1.)), 0.0, 1.0);
      float fireIntensity = clamp((smokeOpacity - 0.8) * 25., 0.0, 1.0);

      vec3 smokeOrFireCol = mix(smokeThinCol, smokeThickCol, smokeOpacity);
      // The fire mix has zero weight below the ignition threshold. Skip HSV
      // conversion in clear air and non-burning smoke without changing its color.
      if (fireIntensity > 0.0) {
        vec3 fireCol = hsv2rgb(vec3(fireIntensity * 0.008, 0.98, 5.0));
        smokeOrFireCol = mix(smokeOrFireCol, fireCol, fireIntensity);
      }

      shadowLight += fireIntensity * 2.5; // 1.5

      opacity = 1. - (1. - smokeOpacity) * (1. - cloudOpacity); // alpha blending
      // With no smoke and no cloud, opacity and both terms are exactly 0 — the
      // plain 0/0 that GLSL turns into NaN. Clear air then carries a NaN color
      // (some engines smear it over the thresholded bright pass). Use the
      // distributed form and keep it a real zero instead.
      if (opacity > 1e-4) {
        color = cloudOpacity > 0.0
          ? (smokeOrFireCol * smokeOpacity + cloudCol * cloudOpacity * (1. - smokeOpacity)) / opacity
          : smokeOrFireCol;
      }
    }
    }
  }


// The light a stroke throws on the clouds around it: one tight lobe and one wide
// one. These are the original values - a return stroke lights its own
// neighbourhood and no further.
#define lightningOnLightBrightness 0.0008

  // Absorption medium for lightning channels: clouds, precipitation mist, and dust/smoke
  // scatter and dim the channel inside dense weather rather than letting it cut straight through.
  float channelAttenuation = 1.0 + (cloudDensity + max(precip, 0.0) * 0.8 + max(smoke, 0.0)) * 100.0;

  // Every strike in the slot array is drawn until its own animation is over.
  // Slots are independent, so a new strike never truncates a running one.
  vec3 lightningBoltLight = vec3(0.0); // special discharge channels
  vec3 upstreamGroundLight = vec3(0.0); // ordinary CG keeps its radiance with a new chromaticity
  float brightestStrike = 0.0;          // decides whose glow strength this pixel takes
#ifndef DISABLE_LIGHTNING_DISPLAY
  // Quiet sky: six texelFetches across every scene pixel saved for free.
  for (int slot = 0; lightningStrikeActive && slot < lightningStrikeSlotLimit; slot++) {
    if (!inLightningWorldTile())
      break; // no channel, crawler or lightning illumination in repeated tiles
    // The cached illumination pass owns broad light in this case. The ordinary
    // scene does not need to evaluate a channel that the detail pass replaces.
    if (detailScene && lightningIlluminationEnabled)
      continue;
    // The per-strike timeline is calculated once for each slot in the tiny
    // lightning state pass, rather than separately for every scene pixel.
    vec4 strikeState = texelFetch(lightningRenderStateTex, ivec2(slot, 0), 0);
    if (strikeState.w == 0.0)
      continue;
    if (lightningIlluminationEnabled) {
      // The state pass computes this AABB once per strike. Outside it the
      // channel renderer returns zero; the half-resolution illumination pass
      // still supplies the broad light, so culling only avoids channel work.
      // All-zero means an older/incomplete state texture: keep the old path.
      // Check before the data and shape fetches so culled pixels skip those too.
      vec4 channelBounds = texelFetch(lightningRenderStateTex, ivec2(slot, 4), 0);
      bool boundsValid = all(lessThan(abs(channelBounds), vec4(1e20))) &&
                         any(notEqual(channelBounds, vec4(0.0))) &&
                         channelBounds.x <= channelBounds.y &&
                         channelBounds.z <= channelBounds.w;
      if (boundsValid &&
          (texCoord.x < channelBounds.x || texCoord.x > channelBounds.y ||
           texCoord.y < channelBounds.z || texCoord.y > channelBounds.w))
        continue;
    }
    vec4 lightningData = texelFetch(lightningDataTex, ivec2(slot, 0), 0);
    vec4 lightningMeta = texelFetch(lightningDataTex, ivec2(slot, 1), 0);
    vec4 strikeStateExtra = texelFetch(lightningRenderStateTex, ivec2(slot, 1), 0);
    float metaRawZ = artificialMetaRawZ(lightningMeta.z);
    vec2 lightningPos = lightningData.xy;
    float lightningTime = strikeState.x;
    float currentLightningIntensity = strikeState.y;
    float effectiveLightningTime = strikeState.z;
    float ccIntensityGain = strikeStateExtra.x;
    float ccTailFade = strikeStateExtra.y;
    float extCurve = strikeStateExtra.z;
    capturedStrikeRodTipY = strikeStateExtra.w;
    bool ordinaryCG = lightningData[INTENSITY] > LIGHTNING_IC_MAX_INTENSITY && abs(lightningMeta.y) < 0.25;
    bool isFlash = lightningData[INTENSITY] <= LIGHTNING_IC_MAX_INTENSITY;
    bool isPositiveIC = isFlash && lightningMeta.y >= 3.5;
    bool isGeneratorStrike = abs(lightningMeta.y - 7.0) < 0.25;
    bool isExternalPositive = !isFlash && abs(lightningMeta.y - 1.0) < 0.25 && !isGeneratorStrike;
    bool isCloudToCloud = !isFlash && lightningMeta.y >= 1.5 && !isGeneratorStrike;
    bool isPositiveCC = isCloudToCloud && lightningMeta.y >= 2.5;
    bool isSuperbolt = isExternalPositive && lightningMeta.w >= 0.5;
    bool isHyperbolt = isExternalPositive && lightningMeta.w >= 1.5;
    // Jaggedness by type and polarity. Negative leaders advance in steps and come out kinked;
    // positive ones run far more continuously. Cloud discharges sit between the two ground
    // strokes. An ordinary negative CG is the tile itself (displayLightning).
    channelJaggedness = isExternalPositive ? (isHyperbolt ? 0.15 : (isSuperbolt ? 0.25 : 0.35))
                        : isGeneratorStrike ? 0.6
                        : isCloudToCloud ? (isPositiveCC ? 0.4 : 0.85)
                        : isPositiveIC ? 0.45 : (isFlash ? 0.75 : 1.0);
    // Row 5 is computed once per strike by the state pass. The app selects the
    // branch-free variant only after that pass has completed for this frame.
#ifdef LIGHTNING_COLOR_CACHE
    vec4 look = texelFetch(lightningRenderStateTex, ivec2(slot, 5), 0);
#else
    // The default remains compatible with older/incomplete state textures. An
    // inactive slot has row 0 clear and is skipped above; a valid row 5 carries
    // both Planck RGB and the exact variant glow for the bloom path.
    vec4 strikeColorState = texelFetch(lightningRenderStateTex, ivec2(slot, 5), 0);
    vec4 look;
    if (strikeColorState.a > 0.0) {
      look = strikeColorState;
    } else {
      vec4 temperatureState = texelFetch(lightningRenderStateTex, ivec2(slot, 3), 0);
      float strikeKelvin = temperatureState.w > 0.0
        ? temperatureState.w : lightningStrikeTemperature(lightningData, lightningMeta);
      look = variantLook(strikeKelvin, isFlash, isPositiveIC, isCloudToCloud, isPositiveCC,
                         isGeneratorStrike, isExternalPositive, isSuperbolt, isHyperbolt);
    }
#endif
    vec3 lightningIlluminationTint = look.rgb;
    float strokeBrightnessMult = isHyperbolt ? 30.0 : 12.0;
    sampledStrikeCoverage = 0.0;
    sampledFork = false;
    sampledTrunkGain = 0.0;
    if (isFlash || isCloudToCloud || isGeneratorStrike) {
      lightningCloudShape = texelFetch(lightningRenderStateTex, ivec2(slot, 2), 0);
      lightningCloudCurve = texelFetch(lightningRenderStateTex, ivec2(slot, 3), 0);
    }
    if (!detailScene) {
    vec3 strikeChannel = vec3(0.0);
    if (isExternalPositive) {
      strikeChannel += displayExternalLightning(lightningPos, lightningMeta.x, effectiveLightningTime, extCurve,
                                                     upstreamLightningColor,
                                                     lightningTime);
      if (isSuperbolt)
        strikeChannel *= strokeBrightnessMult;
    } else if (isGeneratorStrike) {
      strikeChannel += displayGeneratorStrike(vec2(lightningPos.x, metaRawZ),
                                              vec2(lightningMeta.x, lightningPos.y),
                                              lightningTime, currentLightningIntensity);
    } else if (isCloudToCloud) {
      strikeChannel += displayCloudToCloudLightning(vec2(lightningPos.x, metaRawZ),
                                                         vec2(lightningMeta.x, lightningPos.y),
                                                         isPositiveCC,
                                                         lightningTime,
                                                         currentLightningIntensity * ccIntensityGain * ccTailFade);
    } else if (isPositiveIC) {
      strikeChannel += displayPositiveFlash(lightningPos, lightningTime, currentLightningIntensity);
    } else {
      strikeChannel += isFlash ? displayFlash(lightningPos, lightningTime, currentLightningIntensity)
                                    : displayLightning(lightningPos, lightningMeta.x, lightningTime, currentLightningIntensity);
    }
    if (!ordinaryCG) {
      // Negative intra-cloud (x1.5) and cloud-to-cloud (x1.5) channels read dim against
      // ordinary CG in captures. Positive variants keep their polarity-scaled gain, and
      // external CG and generator strikes keep 1.5.
      float classGain = isCloudToCloud ? (isPositiveCC ? 3.6 : 5.4)
                                       : ((isFlash && !isPositiveIC) ? 2.25 : 1.5);
      float leaderGain = lightningTime <= 0.65 ? mix(6.0, 1.0, smoothstep(0.42, 0.62, lightningTime)) : 1.0;
      strikeChannel *= classGain * leaderGain;
    }

    // Brighten the channel, with a uniform 2.5x polarity gain for +IC,
    // +CC and +CG (including superbolts and hyperbolts). Geometry and
    // coverage are unchanged; the existing HDR bloom receives the same light.
    // IC/CC already include a 1.5x positive gain in their variant paths.
    float polarityGain = isExternalPositive ? 2.5 : ((isPositiveIC || isPositiveCC) ? (2.5 / 1.5) : 1.0);
    strikeChannel *= 2.0 * polarityGain;

    // The artwork supplies HDR radiance with a unit-peak carrier colour. Replace
    // only that carrier with the strike's blackbody chromaticity; its peak and
    // all class/polarity gains remain unchanged.
    float strikePeak = max(strikeChannel.r, max(strikeChannel.g, strikeChannel.b));
    if (strikePeak > brightestStrike) {
      brightestStrike = strikePeak;
      lightningGlowGain = look.a;
    }
    // Thin channels read fuller the brighter they are. Boosting the ordinary CG trunk that
    // way would harden its anti-aliased edges, so it is shaped in boltTrunkCoverage instead;
    // its forks and every other strike take the boost.
    float boost = mix(1.0, 3.6, smoothstep(8.0, 1200.0, strikePeak / channelAttenuation));
    if (strikePeak > 0.0) {
      float added = ordinaryCG ? sampledStrikeCoverage : clamp(sampledStrikeCoverage * boost, 0.0, 1.0);
      lightningPixelCoverage = min(1.0, lightningPixelCoverage + added);
      if (ordinaryCG)
        lightningCoverageGain = max(lightningCoverageGain,
                                    sampledFork ? boost : min(sampledTrunkGain, max(boost, 1.1)));
    }
    if (ordinaryCG)
      upstreamGroundLight += look.rgb * max(strikePeak, 0.0);
    else
      lightningBoltLight += look.rgb * max(strikePeak, 0.0);
    }
    // Transparent, unobstructed air has no surface for this illumination to
    // light. Keep the channel and bloom above, and retain lighting anywhere a
    // later terrain, vegetation, powerline or rod overlay can make the pixel opaque.
    if (!lightningIlluminationEnabled) {
    if (!lightningDetailOnly) {
#if defined(DISABLE_RODS_DISPLAY) && defined(DISABLE_POWER_LINES_DISPLAY)
    if (opacity != 0.0 || wall[VERT_DISTANCE] < 10) {
#elif defined(DISABLE_RODS_DISPLAY)
    if (opacity != 0.0 || wall[VERT_DISTANCE] < 10 || powerLineCount > 0) {
#elif defined(DISABLE_POWER_LINES_DISPLAY)
    if (opacity != 0.0 || wall[VERT_DISTANCE] < 10 || rodCount > 0) {
#else
    if (opacity != 0.0 || wall[VERT_DISTANCE] < 10 || rodCount > 0 || powerLineCount > 0) {
#endif
      // The light a strike throws on the clouds around it. Squared distance
      // is dot(v, v): avoid a square root followed by a square for each lobe
      // of every active strike. Roundoff can differ by a few float32 ulps.
      float lightningOnLight;
      if (isFlash) {
        // A flash lights the whole slab it lives in, not a point below itself: its
        // lobe is centred on the strike, reaches twice as far and is twice as bright,
        // because what a player sees of an intra-cloud flash from outside the cloud is
        // mostly this - the deck glowing from the inside - with the network on top.
        vec2 flashDist = vec2((lightningPos.x - texCoord.x) * aspectRatios[0], texCoord.y - lightningPos.y);
        lightningOnLight = lightningOnLightBrightness * 2.0 / ((dot(flashDist, flashDist) * 0.25) + 0.03 * lightningHeightScale());
        if (isPositiveIC)
          lightningOnLight *= 1.5;
      } else if (isCloudToCloud || isGeneratorStrike) {
        vec2 ccTargetDist = vec2((lightningPos.x - texCoord.x) * aspectRatios[0],
                                 texCoord.y - metaRawZ);
        lightningOnLight = lightningOnLightBrightness * 0.55 / ((dot(ccTargetDist, ccTargetDist) * 0.25) + 0.03 * lightningHeightScale()) * ccIntensityGain * ccTailFade;
        float ccOriginDx = lightningMeta.x - texCoord.x;
        vec2 ccOriginDist = vec2(ccOriginDx * aspectRatios[0], texCoord.y - lightningPos.y);
        float ccMidDx = 0.5 * (lightningPos.x + lightningMeta.x) - texCoord.x;
        vec2 ccMidDist = vec2(ccMidDx * aspectRatios[0], texCoord.y - 0.5 * (lightningPos.y + metaRawZ));
        onLight += lightningIlluminationTint * (lightningOnLightBrightness * 0.55 / ((dot(ccOriginDist, ccOriginDist) * 0.25) + 0.03 * lightningHeightScale()) * ccIntensityGain * ccTailFade * currentLightningIntensity);
        onLight += lightningIlluminationTint * (lightningOnLightBrightness * 0.45 / ((dot(ccMidDist, ccMidDist) * 0.3025) + 0.035 * lightningHeightScale()) * ccIntensityGain * ccTailFade * currentLightningIntensity);
      } else {
        // The ground lobe remains in the same world tile as the strike.
        float cgDx = lightningPos.x - texCoord.x;
        vec2 dist = vec2(cgDx, max((abs(lightningPos.y / 2. - texCoord.y) - 0.1 * lightningHeightScale()), 0.));
        dist.x *= aspectRatios[0];
        lightningOnLight = lightningOnLightBrightness / (dot(dist, dist) + 0.03 * lightningHeightScale());
      }
      lightningOnLight *= isExternalPositive ? extCurve : currentLightningIntensity;
      if (isSuperbolt)
        lightningOnLight *= strokeBrightnessMult;
      onLight += lightningIlluminationTint * lightningOnLight;
      if (isExternalPositive) {
        onLight += lightningIlluminationTint * lightningOnLight;
        float originDx = lightningMeta.x - texCoord.x;
        vec2 originDist = vec2(originDx * aspectRatios[0], texCoord.y - lightningPos.y);
        onLight += lightningIlluminationTint * (lightningOnLightBrightness * 2.0 / ((dot(originDist, originDist) * 0.49) + 0.03 * lightningHeightScale()) * extCurve * (isSuperbolt ? strokeBrightnessMult : 1.0));
      }
    }
    }
    }
  }

  // The slow, spatially smooth cloud-light lobes are evaluated once at half
  // resolution in a dedicated pass. Sampling the screen-aligned field here
  // replaces their per-strike full-resolution divisions without changing the
  // bolt/channel path. Allocation failure keeps the exact shader fallback above.
  if (!lightningDetailOnly && lightningIlluminationEnabled && lightningStrikeActive) {
#if defined(DISABLE_RODS_DISPLAY) && defined(DISABLE_POWER_LINES_DISPLAY)
    if (opacity != 0.0 || wall[VERT_DISTANCE] < 10)
#elif defined(DISABLE_RODS_DISPLAY)
    if (opacity != 0.0 || wall[VERT_DISTANCE] < 10 || powerLineCount > 0)
#elif defined(DISABLE_POWER_LINES_DISPLAY)
    if (opacity != 0.0 || wall[VERT_DISTANCE] < 10 || rodCount > 0)
#else
    if (opacity != 0.0 || wall[VERT_DISTANCE] < 10 || rodCount > 0 || powerLineCount > 0)
#endif
      onLight += texture(lightningIlluminationTex,
                         gl_FragCoord.xy * lightningIlluminationSceneTexelSize).rgb;
  }

  vec3 visibleLightning = displayLightningRadiance(lightningBoltLight / channelAttenuation);
  vec3 visibleGroundLightning = upstreamGroundLight / channelAttenuation;
  lightningEmission = visibleLightning + visibleGroundLightning;
  emittedLight += visibleLightning + visibleGroundLightning;
#endif

  return vec4(color, opacity);
}

void prepareAirSample(vec2 fragCoordIn, out vec2 bndFragCoordOut)
{
  bndFragCoordOut = vec2(fragCoordIn.x, clamp(fragCoordIn.y, 0., resolution.y)); // bound y within range
  bilerpWallVisPair(baseTex, waterTex, wallTex, bndFragCoordOut, base, water, wall);
  lightSampleCoord = bndFragCoordOut * texelSize;
}

vec4 getAirColor(vec2 fragCoordIn)
{
  vec2 bndFragCoord;
  prepareAirSample(fragCoordIn, bndFragCoord);
  lightIntensityLoaded = false;
  return computeAirColor(bndFragCoord);
}

float rand(float n) { return fract(sin(n) * 43758.5453123); }

void main()
{
#ifdef SINGLE_MRT_DISPLAY
  vec4 lightningBloomOutput;
  vec4 lightningBackgroundOutput;
  vec4 lightningCoverageOutput;
#endif
#ifndef DISABLE_LIGHTNING_DISPLAY
  screenTexDx = dFdx(texCoord);
  screenTexDy = dFdy(texCoord);
#endif
#ifndef DISABLE_POWER_LINES_DISPLAY
  vec2 plScreenPx = vec2(
    max(length(vec2(dFdx(texCoord.x), dFdy(texCoord.x))), texelSize.x * 0.25),
    max(length(vec2(dFdx(texCoord.y), dFdy(texCoord.y))), texelSize.y * 0.25)
  );
#endif
  color = vec3(0.0);
  opacity = 1.0;
  emittedLight = vec3(0.0);
  lightningBloomOutput = vec4(0.0);
  lightningBackgroundOutput = vec4(0.0);
  lightningCoverageOutput = vec4(0.0);
  lightningPixelCoverage = 0.0;
  lightningCoverageGain = 0.0;
  lightningGlowGain = 1.0;
  lightningEmission = vec3(0.0);
  onLight = vec3(0.0);
  rodGlow = vec3(0.0);
  lightIntensity = 0.0;
  lightSampleCoord = texCoord;
  lightIntensityLoaded = false;
  lightningStrikeActive = false;
  // Precise per-pixel terrain coverage for the flash: how much solid geometry
  // stands in front of this fragment, from the same wall data the silhouette is
  // drawn from - 1 deep inside solid ground, 0 in open air, and the foliage/
  // building texture's alpha across the edges. The flash is multiplied by
  // (1 - coverage) at the composite, so it stops at the silhouette exactly.
  float terrainOcclusion = 0.0;
  bool skipAboveSky = false;
  bool clearAirCursorCheck = false;
  vec3 cursorBaseScene = vec3(0.0);

  if (lightningDetailOnly) {
    // The optional detail target is a channel/coverage pass, not another scene
    // render. Only clear open air is eligible here: solid terrain, water and
    // near-surface vegetation retain the ordinary pass so foregrounds and the
    // existing coverage fallback cannot be overwritten.
    fragmentColor = vec4(0.0);
    lightningBloomOutput = vec4(0.0);
    lightningBackgroundOutput = vec4(0.0);
    lightningCoverageOutput = vec4(0.0);
    if (!lightningDetailFragmentVisible())
      return;
    vec2 detailBndFragCoord = vec2(fragCoord.x, clamp(fragCoord.y, 0., resolution.y));
    vec2 nearestCellUV;
#ifdef DISABLE_VECTORS_DISPLAY
    bilerpWallVisScene(baseTex, waterTex, wallTex, detailBndFragCoord, false, base, water, wall, nearestCellUV);
#else
    bilerpWallVisScene(baseTex, waterTex, wallTex, detailBndFragCoord, displayVectorField != 0.0, base, water, wall, nearestCellUV);
#endif
    lightSampleCoord = detailBndFragCoord * texelSize;
    shadowLight = minShadowLight;
    bool detailOpenAir = texCoord.y >= 0.0 && texCoord.y <= 1.0 &&
                         wall[DISTANCE] != 0 &&
                         !(wall[VERT_DISTANCE] >= 0 && wall[VERT_DISTANCE] < 10);
    if (!detailOpenAir)
      return;

    vec2 detailGateState = texelFetch(lightningActiveTex, ivec2(0, 0), 0).rg;
    lightningStrikeActive = detailGateState.r > 0.5;
    lightningStrikeSlotLimit = int(round(detailGateState.g * 255.0));
    computeAirColor(detailBndFragCoord);

    float rawCoverage = lightningPixelCoverage;
    float detailCoverage = rawCoverage;
    if (rawCoverage > 0.0 && lightningCoverageGain > 0.0)
      detailCoverage = min(1.0, detailCoverage * lightningCoverageGain);
    // Store full channel radiance with separate coverage. Post-processing divides
    // by coverage only for the tone-mapped core resolve; bloom can use the same
    // high-resolution channel without a second low-resolution scene subtraction.
    vec3 detailChannel = softHdrClamp(min(lightningEmission, emittedLight));
    fragmentColor = vec4(detailChannel, detailCoverage);
    lightningCoverageOutput = vec4(detailCoverage, detailCoverage * lightningGlowGain, 0.0, 0.0);
    return;
  }

#ifdef SUBSURFACE_ONLY_DISPLAY
  if (texCoord.y >= 0.0) {
    fragmentColor = vec4(0.0);
    discard;
  }
  vec2 bndFragCoord = vec2(fragCoord.x, clamp(fragCoord.y, 0., resolution.y));
  wall = texture(wallTex, bndFragCoord * texelSize);
  shadowLight = minShadowLight;
  float depth = float(-wall[VERT_DISTANCE]) - fragCoord.y;
  if (depth >= 3.34) {
    color = vec3(0.70) * texture(noiseTex, vec2(texCoord.x * resolution.x, texCoord.y * resolution.y) * 0.2).rgb;
  } else {
    water = bilerpWallVis(waterTex, wallTex, bndFragCoord);
    color = getWallColor(depth);
  }
  if (fragCoord.y <= -127.0) {
    lightIntensity = 0.0;
  } else {
    lightIntensity = texture(lightTex, vec2(texCoord.x, texelSize.y))[0] / standardSunBrightness;
    lightIntensity *= exp2(fragCoord.y);
  }
  float scatering = clamp(map_range(abs(sunAngle), 75. * deg2rad, 90. * deg2rad, 0., 1.), 0., 1.);
  vec3 finalLight = sunColor(scatering) * lightIntensity;
  if (texCoord.y > -1.0 / 15.0) {
    vec3 ambientLight = texture(ambientLightTex, texCoord).rgb;
    float t = 1.0 + texCoord.y * 15.0;
    onLight += ambientLight * (t * t * sqrt(t));
  }
  finalLight += vec3(shadowLight) + onLight;
  fragmentColor = vec4(softHdrClamp(max(color * finalLight, 0.0)), 1.0);
  lightningBackgroundOutput = fragmentColor;
  lightningCoverageOutput = vec4(0.0);
  lightningBloomOutput = vec4(0.0);
  return;
#endif
  if (false) {
  }
#ifdef DISABLE_ABOVE_SKY_DISPLAY
  else if (texCoord.y > 1.0) {
    fragmentColor = vec4(0.0);
    discard;
  }
#else
  // above simulation area
  else if (texCoord.y > 1.0) {
    bool hasAboveSkyObject = false;
#ifndef DISABLE_RODS_DISPLAY
    if (rodCount == 0) {
      hasAboveSkyObject = false;
    } else {
      hasAboveSkyObject = true;
    }
#endif
#ifndef DISABLE_POWER_LINES_DISPLAY
    if (powerLineCount > 0) hasAboveSkyObject = true;
#endif
    if (!hasAboveSkyObject) {
      // Pure additive transient over the sky background: alpha 0 so a premultiplied
      // blend leaves the destination untouched and adds the emitted light on top.
      opacity = 0.0;
      fragmentColor = vec4(0.0);
      skipAboveSky = true;
    } else {
#ifndef DISABLE_LIGHTNING_DISPLAY
      vec2 lightningGateState = texelFetch(lightningActiveTex, ivec2(0, 0), 0).rg;
      lightningStrikeActive = lightningGateState.r > 0.5;
      lightningStrikeSlotLimit = int(round(lightningGateState.g * 255.0));
#endif
      opacity = 0.0;
      lightIntensity = 0.0;
      lightIntensityLoaded = true;
      shadowLight = minShadowLight;
    }
  }
#endif
#ifdef DISABLE_SUBSURFACE_DISPLAY
  else if (texCoord.y < 0.0) {
    fragmentColor = vec4(0.0);
    discard;
  }
#else
  else if (texCoord.y < 0.) { // < texelSize.y below simulation area
    terrainOcclusion = 1.0;
    vec2 bndFragCoord = vec2(fragCoord.x, clamp(fragCoord.y, 0., resolution.y)); // bound y within range
    wall = texture(wallTex, bndFragCoord * texelSize);                           // texCoord
    shadowLight = minShadowLight;

    float depth = float(-wall[VERT_DISTANCE]) - fragCoord.y; // -1.0?
    if (depth >= 3.34) {
      color = vec3(0.70) * texture(noiseTex, vec2(texCoord.x * resolution.x, texCoord.y * resolution.y) * 0.2).rgb;
    } else {
      water = bilerpWallVis(waterTex, wallTex, bndFragCoord);
      color = getWallColor(depth);
    }

    if (fragCoord.y <= -127.0) {
      lightIntensity = 0.0;
    } else {
      lightIntensity = texture(lightTex, vec2(texCoord.x, texelSize.y))[0] / standardSunBrightness; // sample lowest part of sim area
      lightIntensity *= exp2(fragCoord.y);                                                          // 0.5 should be same as in lightingshader deeper is darker
    }
    lightIntensityLoaded = true;

  }
#endif
  else {
#ifndef DISABLE_LIGHTNING_DISPLAY
    vec2 lightningGateState = texelFetch(lightningActiveTex, ivec2(0, 0), 0).rg;
      lightningStrikeActive = lightningGateState.r > 0.5;
      lightningStrikeSlotLimit = int(round(lightningGateState.g * 255.0));
#endif
    vec2 bndFragCoord = vec2(fragCoord.x, clamp(fragCoord.y, 0., resolution.y)); // bound y within range
    vec2 nearestCellUV;
#ifdef DISABLE_VECTORS_DISPLAY
    bilerpWallVisScene(baseTex, waterTex, wallTex, bndFragCoord, false, base, water, wall, nearestCellUV);
#else
    bilerpWallVisScene(baseTex, waterTex, wallTex, bndFragCoord, displayVectorField != 0.0, base, water, wall, nearestCellUV);
#endif
    lightSampleCoord = bndFragCoord * texelSize;

    shadowLight = minShadowLight;

    bool runAir = false;
    bool isOpenAir = false;
    bool waterSlopeLeft = false;
    bool waterSlopeRight = false;
    vec3 slopeColor = vec3(0.0);

    if (wall[DISTANCE] == 0) { // is wall
      terrainOcclusion = 1.0;

      switch (wall[TYPE]) {
      // case WALLTYPE_INERT:
      //   color = vec3(0, 0, 0);
      //   break;

#ifndef DISABLE_RUNWAY_DISPLAY
    case WALLTYPE_RUNWAY:

      if (wall[VERT_DISTANCE] == 0) {
        vec2 modTexCoord = mod(texCoord * resolution, 1.0);
        float runwayIntegrity = (base[TEMPERATURE] >= 99.0 && base[TEMPERATURE] <= 1000.0) ? clamp((base[TEMPERATURE] - 100.0) / 900.0, 0.0, 1.0) : 1.0;

        color = vec3(0.1);
        color *= texture(noiseTex, vec2(texCoord.x * resolution.x, texCoord.y * resolution.y) * 0.2).rgb; // add noise texture
        if (runwayIntegrity < 0.999) {
          float crack = step(0.55, texture(noiseTex, vec2(texCoord.x * resolution.x, texCoord.y * resolution.y) * 0.8).r);
          color = mix(color, color * mix(0.45, 0.75, crack) + vec3(0.03, 0.025, 0.02), 1.0 - runwayIntegrity);
        }
        if (water[GROUND_HAIL] > 0.0) {
          float runwayHail = clamp(water[GROUND_HAIL] / (fullWhiteSnowHeight * 0.6), 0.0, 0.85);
          color = mix(color, vec3(0.84, 0.93, 1.0), runwayHail);
        }

        float lightIntact = runwayIntegrity < 0.85 ? step(1.0 - runwayIntegrity, random2d(vec2(floor(texCoord.x * resolution.x), 7.1))) : 1.0;

        if (length(modTexCoord - vec2(0.7, 0.97)) < 0.03) {                                               // side lights
          onLight += vec3(1., 0.8, 0.3) * 300.0 * lightIntact;
        }

        if (abs(mod(-iterNum - floor(texCoord.x * resolution.x), 150.0)) < 1.0 && length(modTexCoord - vec2(0.2, 0.98)) < 0.02) {
          onLight += vec3(0., 1.0, 0.) * 5000.0 * lightIntact;
        }

        break;
      }
#endif

    case WALLTYPE_URBAN:
    case WALLTYPE_INDUSTRIAL:
    case WALLTYPE_FIRE:
    case WALLTYPE_SUPER_LAND:
    case WALLTYPE_LAND:
    {
      ivec4 wallXmY0 = texture(wallTex, texCoordXmY0);
      ivec4 wallXpY0 = texture(wallTex, texCoordXpY0);

      // horizontally interpolate depth value
      float interpDepth = mix(mix(float(-wallXmY0[VERT_DISTANCE]), float(-wall[VERT_DISTANCE]), clamp(fract(fragCoord.x) + 0.5, 0.5, 1.)), float(-wallXpY0[VERT_DISTANCE]), clamp(fract(fragCoord.x) - 0.5, 0., 0.5));
      float depth = interpDepth - fract(fragCoord.y); // - 1.0 ?

      if (depth >= 3.34) {
        color = vec3(0.70) * texture(noiseTex, vec2(texCoord.x * resolution.x, texCoord.y * resolution.y) * 0.2).rgb;
      } else {
        water = texture(waterTex, nearestCellUV);
        color = getWallColor(depth);
      }
      break;
    }
    case WALLTYPE_SUPER_LAKE: // super lake: same sea, noticeably deeper water color
    case WALLTYPE_WATER:

      // Waves only decide whether a surface cell is air. Deep water never
      // uses them, so avoid sine evaluations and the wind fetch there.
      bool aboveWaterSurface = false;
      if (wall[VERT_DISTANCE] == 0) {
        vec4 baseX0Yp = texture(baseTex, texCoordX0Yp);
        float windSpeed = baseX0Yp[VX] * 10.;

        // Precomputed values (tweak to taste)
        const int numWaveComp = 5;
        const float freqs[numWaveComp] = float[numWaveComp](2.3, 3.7, 5.1, 7.6, 21.7);
        const float amps[numWaveComp] = float[numWaveComp](0.05, 0.03, 0.02, 0.015, 0.004);
        const float speeds[numWaveComp] = float[numWaveComp](0.006, 0.011, 0.018, 0.025, 0.05);
        const float phases[numWaveComp] = float[numWaveComp](1.2, 3.9, 0.7, 5.1, 3.1);

        // Only evaluate the active wind direction (5 sin() calls instead of 10, or 0 in calm air).
        float waveOffset = 0.0;
        if (windSpeed < 0.0) {
          float waveSignalL = 0.0;
          for (int i = 0; i < numWaveComp; i++) {
            waveSignalL += sin(fragCoord.x * freqs[i] + iterNum * speeds[i] + phases[i]) * amps[i];
          }
          waveOffset = waveSignalL * (-windSpeed);
        } else if (windSpeed > 0.0) {
          float waveSignalR = 0.0;
          for (int i = 0; i < numWaveComp; i++) {
            waveSignalR += sin(fragCoord.x * freqs[i] - iterNum * speeds[i] + phases[i]) * amps[i];
          }
          waveOffset = waveSignalR * windSpeed;
        }

        aboveWaterSurface = fract(fragCoord.y) > (0.8 + waveOffset);
      }

      // draw 45° slopes under water
      ivec4 wallXmY0 = texture(wallTex, texCoordXmY0);
      ivec4 wallXpY0 = texture(wallTex, texCoordXpY0);
      bool leftSlopeWall = wallXmY0[DISTANCE] == 0 && wallXmY0[TYPE] != WALLTYPE_WATER && wallXmY0[TYPE] != WALLTYPE_SUPER_LAKE;
      bool rightSlopeWall = wallXpY0[DISTANCE] == 0 && wallXpY0[TYPE] != WALLTYPE_WATER && wallXpY0[TYPE] != WALLTYPE_SUPER_LAKE;
      if (leftSlopeWall || rightSlopeWall) {
        float localX = fract(fragCoord.x);
        float localY = fract(fragCoord.y);
        ivec4 wallX0Ym = texture(wallTex, texCoordX0Ym);
        bool nonWaterBelow = fragCoord.y < 1. || (wallX0Ym[TYPE] != WALLTYPE_WATER && wallX0Ym[TYPE] != WALLTYPE_SUPER_LAKE);

        waterSlopeLeft = leftSlopeWall && nonWaterBelow && localX + localY < 1.0;
        waterSlopeRight = rightSlopeWall && nonWaterBelow && localY - localX < 0.0;
        if (waterSlopeLeft || waterSlopeRight) {
          float slopeDepth = float(-wall[VERT_DISTANCE]) - localY;
          if (slopeDepth >= 3.34) {
            slopeColor = vec3(0.70) * texture(noiseTex, vec2(texCoord.x * resolution.x, texCoord.y * resolution.y) * 0.2).rgb;
          } else {
            water = texture(waterTex, nearestCellUV);
            slopeColor = getWallColor(slopeDepth);
          }
        }
      }

      if (aboveWaterSurface) { // air
        terrainOcclusion = 0.0;
#ifdef MERGE_WATER_AIR
        prepareAirSample(fragCoord + vec2(0., 0.5), bndFragCoord);
        lightIntensityLoaded = false;
        runAir = true;
#else
        vec4 airColor = getAirColor(fragCoord + vec2(0., 0.5));
        opacity = airColor.a;
        color = airColor.rgb;
#endif
      } else if (!waterSlopeLeft && !waterSlopeRight) {
        color = wall[TYPE] == WALLTYPE_SUPER_LAKE ? vec3(0.0, 0.13, 0.34) : vec3(0, 0.5, 1.0); // water; super lake runs a much deeper blue
      }

      break;
    }
  } else { // air
    runAir = true;
    isOpenAir = true;
  }

  if (runAir) {
    vec4 airColor = computeAirColor(bndFragCoord);

    opacity = airColor.a;
    color = airColor.rgb;
  }

  if (waterSlopeLeft) {
    opacity = 1.0;
    color = slopeColor;
    shadowLight = minShadowLight;
    emittedLight = vec3(0.0); // opaque terrain foreground: the flash may not shine through it
    terrainOcclusion = 1.0;
  }
  if (waterSlopeRight) {
    opacity = 1.0;
    color = slopeColor;
    shadowLight = minShadowLight;
    emittedLight = vec3(0.0); // opaque terrain foreground: the flash may not shine through it
    terrainOcclusion = 1.0;
  }

  if (isOpenAir) {
    if (water[PRECIPITATION] != 0.0) {
      ensureLightIntensity();
    }


    // The rainbow contribution is exactly zero without precipitation. Avoid
    // the per-pixel angle, spectral and temperature calculations in clear air.
    if (water[PRECIPITATION] != 0.0) {
      vec2 rainbowCenter = vec2(0.0, -1.5 + abs(sunAngle) * 0.60);

      float centerDist = length(onScreenUV - rainbowCenter) * 1.3;

      const float cameraHeight = 1.0;

      float angle = atan(centerDist / cameraHeight) * rad2deg;

      float waveLength = map_range(angle, 40.0, 42.0, 400., 700.);

      float realTemp = potentialToRealT(base[TEMPERATURE]);
      float rainSnowFactor = map_rangeC(KtoC(realTemp), 0.0, 5.0, 0.0, 1.0); // only rain if above freezing

      vec3 rainbowCol = spectral_zucconi(waveLength) * min(pow(max(lightIntensity, 0.0), 2.0) * 1.9, 1.0) * min(water[PRECIPITATION] * 3.0, 1.0) * rainSnowFactor * 0.7;

      emittedLight += rainbowCol;
      opacity = max(opacity - length(rainbowCol), 0.); // remove some white rain to prevent overbrightening and increase color saturation
    }

    if (wall[VERT_DISTANCE] >= 0 && wall[VERT_DISTANCE] < 10) { // near surface
      float localX = fract(fragCoord.x);
      float localY = fract(fragCoord.y);
      ivec4 wallX0Ym = texture(wallTex, texCoordX0Ym);

#define texAspect 2560. / 4096. // height / width of tree texture
#define maxTreeHeight 40.       // height in meters when vegetation max = 127
#define maxBuildingHeight 400.  // height in meters upto wich the urban texture reaches

#ifndef DISABLE_URBAN_INDUS_DISPLAY
      bool nightTime = abs(sunAngle) > 85.0 * deg2rad; // false = day time

      if (wallX0Ym[TYPE] == WALLTYPE_URBAN) {

        float heightAboveGround = localY + float(wall[VERT_DISTANCE] - 1);

        float urbanTexHeightNorm = maxBuildingHeight / cellHeight; // example: 200 / 40 = 5

        float urbanTexCoordX = mod(fragCoord.x, resolution.x) * texAspect / urbanTexHeightNorm;
        float urbanTexCoordY = heightAboveGround / urbanTexHeightNorm;

        // urbanTexCoordY += map_rangeC(float(wallX0Ym[VEGETATION]), 127., 50., 0., 1.0); // building height

        urbanTexCoordY = 1.0 - urbanTexCoordY;

        vec4 texCol = surfaceTexture(URBAN, vec2(urbanTexCoordX, urbanTexCoordY));
        float structTemp = texture(baseTex, vec2(texCoord.x, clamp(texCoord.y - float(wall[VERT_DISTANCE]) * texelSize.y, 0.0, 1.0)))[TEMPERATURE];
        float integrity = (structTemp >= 99.0 && structTemp <= 1000.0) ? clamp((structTemp - 100.0) / 900.0, 0.0, 1.0) : 1.0;
        float damage = 1.0 - integrity;
        if (damage > 0.15 && heightAboveGround > mix(0.6, maxBuildingHeight / cellHeight, integrity + 0.15 * random2d(vec2(floor(fragCoord.x), 3.7))))
          texCol.a = 0.0;
        if (texCol.a > 0.5) { // if not transparent

          if (nightTime) {
            float winHash = random2d(floor(vec2(urbanTexCoordX * 14.0, urbanTexCoordY * 24.0)));
            float intactWin = damage > 0.02 ? smoothstep(damage - 0.12, damage + 0.12, winHash) : 1.0;
            shadowLight = mix(minShadowLight, 1.0, intactWin); // power outage / broken windows when damaged
            texCol.rgb *= mix(vec3(0.22, 0.20, 0.20), vec3(1.0, 0.8, 0.5), intactWin);
          } else {                             // day time
            texCol.rgb *= vec3(0.8, 0.9, 1.0); // Blueish windows

            if (length(texCol.rgb) < 0.1)
              texCol.rgb = texture(noiseTex, fragCoord * 0.3).rgb * 0.3;
            if (damage > 0.02)
              texCol.rgb *= mix(1.0, 0.42, damage * 0.85);
          }
          color = texCol.rgb;
          opacity = texCol.a;
          emittedLight = vec3(0.0); // opaque terrain foreground: the flash may not shine through it
          terrainOcclusion = max(terrainOcclusion, texCol.a);
        }
      } else if (wallX0Ym[TYPE] == WALLTYPE_INDUSTRIAL) {

        float heightAboveGround = localY + float(wall[VERT_DISTANCE] - 1);

        float urbanTexHeightNorm = maxBuildingHeight / cellHeight; // example: 200 / 40 = 5

        float urbanTexCoordX = mod(fragCoord.x, resolution.x) * texAspect / urbanTexHeightNorm;
        float urbanTexCoordY = heightAboveGround / urbanTexHeightNorm;

        // urbanTexCoordY += map_rangeC(float(wallX0Ym[VEGETATION]), 127., 50., 0., 1.0); // building height

        urbanTexCoordY = 1.0 - urbanTexCoordY;

        vec4 texCol = surfaceTexture(INDUS, vec2(urbanTexCoordX, urbanTexCoordY));
        float structTemp = texture(baseTex, vec2(texCoord.x, clamp(texCoord.y - float(wall[VERT_DISTANCE]) * texelSize.y, 0.0, 1.0)))[TEMPERATURE];
        float integrity = (structTemp >= 99.0 && structTemp <= 1000.0) ? clamp((structTemp - 100.0) / 900.0, 0.0, 1.0) : 1.0;
        float damage = 1.0 - integrity;
        if (damage > 0.15 && heightAboveGround > mix(0.6, maxBuildingHeight / cellHeight, integrity + 0.15 * random2d(vec2(floor(fragCoord.x), 9.1))))
          texCol.a = 0.0;
        if (texCol.a > 0.5) { // if not transparent

          if (nightTime) {
            float winHash = random2d(floor(vec2(urbanTexCoordX * 14.0, urbanTexCoordY * 24.0)));
            float intactWin = damage > 0.02 ? smoothstep(damage - 0.12, damage + 0.12, winHash) : 1.0;
            shadowLight = mix(minShadowLight, 1.0, intactWin);
            texCol.rgb *= mix(vec3(0.22, 0.20, 0.20), vec3(1.0, 0.8, 0.5), intactWin);
          } else {                             // day time
            texCol.rgb *= vec3(0.8, 0.9, 1.0); // Blueish windows

            if (length(texCol.rgb) < 0.1)
              texCol.rgb = texture(noiseTex, fragCoord * 0.3).rgb * 0.3;
            if (damage > 0.02)
              texCol.rgb *= mix(1.0, 0.42, damage * 0.85);
          }
          color = texCol.rgb;
          opacity = texCol.a;
          emittedLight = vec3(0.0); // opaque terrain foreground: the flash may not shine through it
          terrainOcclusion = max(terrainOcclusion, texCol.a);
        }
      }
#endif

      if (wall[VERT_DISTANCE] == 1) {

        float treeTexHeightNorm = maxTreeHeight / cellHeight;                         // example: 40 / 120 = 0.333

        float treeTexCoordY = localY / treeTexHeightNorm;                             // full height trees

        treeTexCoordY += map_rangeC(float(wallX0Ym[VEGETATION]), 127., 50., 0., 1.0); // apply trees height depending on vegetation

        float treeTexCoordX = fragCoord.x * texAspect / treeTexHeightNorm;            // static scaled trees

        float heightAboveGround = localY / treeTexHeightNorm;

        treeTexCoordX -= base.x * heightAboveGround * 1.00; // 2.5  trees waving with the wind effect

        treeTexCoordX *= 0.72;                              // Trees only go up to 72% of the texture height
        treeTexCoordY *= 0.72;                              // Trees only go up to 72% of the texture height
        treeTexCoordY = 1. - treeTexCoordY;                 // texture is upside down

        vec4 texCol = vec4(0.0);
#ifndef DISABLE_URBAN_INDUS_DISPLAY
        if (isGroundWall(wallX0Ym[TYPE]) || wallX0Ym[TYPE] == WALLTYPE_URBAN) { // land below
#else
        if (isGroundWall(wallX0Ym[TYPE])) { // land below
#endif
          vec4 surfaceWater = texture(waterTex, texCoordX0Ym);                     // snow on land below
          float snow = surfaceWater[SNOW];
          float hail = surfaceWater[GROUND_HAIL];
          if (snow * 0.01 / cellHeight > heightAboveGround)
            texCol = vec4(vec3(1.), 1.);                                                                                                                          // show white snow layer above ground
          else if ((snow + hail) * 0.01 / cellHeight > heightAboveGround)
            texCol = vec4(vec3(0.84, 0.93, 1.0), 1.0);                                                                                                            // icy hail crust above ground
          else {                                                                                                                                                  // display vegetation
            vec4 treeColor = surfaceTexture(FOREST, vec2(treeTexCoordX, treeTexCoordY));
            vec4 vegetationCol = mix(treeColor, vec4(dryGrassCol, 1.), max(0.5 - surfaceWater[SOIL_MOISTURE] * (0.5 / fullGreenSoilMoisture), 0.) * treeColor.a); // green to brown
            texCol = snow > 0.0
              ? mix(vegetationCol, surfaceTexture(SNOW_FOREST, vec2(treeTexCoordX, treeTexCoordY)), min(snow / fullWhiteSnowHeight, 1.0))
              : vegetationCol;
          }
        } else if (wallX0Ym[TYPE] == WALLTYPE_FIRE) {
          texCol = surfaceTexture(FIRE_FOREST, vec2(treeTexCoordX, treeTexCoordY));
        }
        if (texCol.a > 0.5) {
          color = texCol.rgb;
          opacity = texCol.a;

          shadowLight = minShadowLight;        // make sure trees are dark at night

          if (wallX0Ym[TYPE] == WALLTYPE_FIRE) // fire below
            shadowLight = 1.0;

          emittedLight = vec3(0.0); // opaque terrain foreground: the flash may not shine through it
          terrainOcclusion = max(terrainOcclusion, texCol.a);
        }

        // draw 45° slopes
        ivec4 wallXmY0 = texture(wallTex, texCoordXmY0);
        ivec4 wallXpY0 = texture(wallTex, texCoordXpY0);

        if (wallXmY0[DISTANCE] == 0 && wall[TYPE] != WALLTYPE_WATER && wall[TYPE] != WALLTYPE_SUPER_LAKE) { // wall to the left and below
          if (localX + localY < 1.0) {
            opacity = 1.0;
            water = texture(waterTex, texCoordX0Ym);
            color = getWallColor(localY - 0.6);
            shadowLight = minShadowLight; // fire should not light ground
            emittedLight = vec3(0.0); // opaque terrain foreground: the flash may not shine through it
            terrainOcclusion = 1.0;
          }
        }
        if (wallXpY0[DISTANCE] == 0 && wall[TYPE] != WALLTYPE_WATER && wall[TYPE] != WALLTYPE_SUPER_LAKE) { // wall to the right and below
          if (localY - localX < 0.0) {
            opacity = 1.0;
            water = texture(waterTex, texCoordX0Ym);
            color = getWallColor(localY - 0.6);
            shadowLight = minShadowLight; // fire should not light ground
            emittedLight = vec3(0.0); // opaque terrain foreground: the flash may not shine through it
            terrainOcclusion = 1.0;
          }
        }
      }
    }
#ifndef DISABLE_VECTORS_DISPLAY
    float arrow = displayVectorField != 0.0 ? vectorField(base.xy, displayVectorField) : 0.0;

    if (arrow > 0.5) {
      fragmentColor = vec4(vec3(1., 1., 0.), 1.);
      return; // exit shader
    }
#endif

    // color.rg += vec2(arrow);
    // color.b -= arrow;
    // opacity += arrow;
    // lightIntensity += arrow;
    }
  }


  // ------------------------------------------------------------ lightning rods
  //
  // A rod is the one piece of scenery the player builds, so it is drawn as a real
  // air terminal instead of a stick: a wide pedestal where it is grounded, a mast
  // that tapers to a point, a cylindrical highlight down its length, and a corona
  // that lives at the tip. When a mast takes a strike the current is drawn down it
  // too - the light runs from the tip toward the ground - so a capture is
  // something to watch rather than something to infer from where the bolt landed.
  //
  // Drawn last so the mast stands in front of the terrain it is planted on, and
  // lit by the same sunlight / lightning light as everything else.
#ifndef DISABLE_RODS_DISPLAY
  if (rodCount > 0) {
  const float rodBaseCells = 1.9;   // height of the stepped grounding pedestal, in cells
  const float rodCoronaReach = 3.8; // how far the tip's ionized corona reaches, in cells
  // Cull by sorted x before any per-rod shading. The second interval handles
  // only the periodic seam, preserving repeated scenery without duplicates.
  float lastMetalRodOrder = -1.0;
  float rodX = fract(texCoord.x);
  float reach = min(0.5, max(rodThickness * 1.35 * 3.2, rodCoronaReach + 1.0) / resolution.x);
  for (int pass = 0; pass < 2; pass++) {
    float left = max(0.0, rodX - reach), right = min(1.0, rodX + reach);
    if (pass == 1) {
      if (reach >= 0.5) break;
      if (rodX - reach < 0.0) { left = rodX - reach + 1.0; right = 1.0; }
      else if (rodX + reach > 1.0) { left = 0.0; right = rodX + reach - 1.0; }
      else break;
    } else if (reach >= 0.5) { left = 0.0; right = 1.0; }
    for (int i = rodLowerBound(left); i < rodCount; i++) {
    vec4 rodInfo = rodDataAt(i);
    if (rodInfo.x > right) break;
    vec2 rod = rodInfo.xy;
    // z = 0 ordinary rod, 1 super rod, 2 lightning generator, 3 vapor generator
    bool isSuperRod = rodInfo.z > 0.5 && rodInfo.z < 1.5;
    bool isGeneratorRod = rodInfo.z > 1.5 && rodInfo.z < 2.5;   // domed copper air terminal
    bool isVaporRod = rodInfo.z > 2.5 && rodInfo.z < 3.5;       // banded vent stack: emits water vapour from the tip
    float thisRodHeight = rodHeight * (isSuperRod ? 1.8 : 1.0);
    float thisRodThickness = rodThickness * (isSuperRod ? 1.35 : (isVaporRod ? 1.75 : 1.0));
    float dyCells = (texCoord.y - rod.y) * resolution.y; // height above surface, in cells
    // Most pixels are nowhere near the mast vertically. Skip wrap arithmetic
    // and all subsequent rod shading/slot reads for those pixels.
    if (dyCells < -1.5 || dyCells > thisRodHeight + rodCoronaReach)
      continue;
    float dxCells = (mod(texCoord.x - rod.x + 0.5, 1.0) - 0.5) * resolution.x;
    if (abs(dxCells) > max(thisRodThickness * 3.2, rodCoronaReach + 1.0))
      continue;

    // A captured strike energizes only the canonical mast, never a repeated copy.
    float strikeGlow = 0.0;
#ifndef DISABLE_LIGHTNING_DISPLAY
    for (int slot = 0; lightningStrikeActive && slot < lightningStrikeSlotLimit; slot++) {
      if (!inLightningWorldTile() || abs(texCoord.x - rod.x) > 0.5)
        break;
      vec4 strikeData = texelFetch(lightningDataTex, ivec2(slot, 0), 0);
      if (strikeData[START_ITERNUM] <= 0.0 || abs(strikeData.x - rod.x) > 1e-5)
        continue;
      vec4 strikeMeta = texelFetch(lightningDataTex, ivec2(slot, 1), 0);
      // Only ground strokes can energize a mast; a cloud channel may happen
      // to share its x coordinate without ever touching it. A lightning
      // generator's own discharge ends at the tip, so it energizes too.
      if (strikeData[INTENSITY] <= LIGHTNING_IC_MAX_INTENSITY ||
          (abs(strikeMeta.y) >= 0.25 && abs(strikeMeta.y - 1.0) >= 0.25 && abs(strikeMeta.y - 7.0) >= 0.25))
        continue;
      if (iterNum < strikeData[START_ITERNUM] || (artificialMeta(strikeMeta.z)
          ? iterNum >= lightningSlotEnd(strikeData, strikeMeta)
          : iterNum >= parentStrikeAnimEnd(strikeData, strikeMeta)))
        continue; // this strike is not running
      float rodStrikeT = artificialMeta(strikeMeta.z)
        ? (iterNum - strikeData[START_ITERNUM]) / (abs(strikeMeta.y - 7.0) < 0.25 ? 120.0 : 20.0)
        : calcLightningTime(strikeData[START_ITERNUM]);
      bool rodOrdinaryCG = strikeData[INTENSITY] > LIGHTNING_IC_MAX_INTENSITY && abs(strikeMeta.y) < 0.25;
      float slotGlow = rodOrdinaryCG
        ? upstreamGroundIntensity(rodStrikeT, strikeData.xy, strikeData[INTENSITY])
        : lightningIntensityOverTime(rodStrikeT, strikeData.xy, strikeData[INTENSITY]);
      if (strikeData[INTENSITY] > LIGHTNING_IC_MAX_INTENSITY && abs(strikeMeta.y - 1.0) < 0.25 && strikeMeta.w >= 0.5) {
        bool rodStrikeIsHyperbolt = strikeMeta.w >= 1.5;
        float rodEndWindow = rodStrikeIsHyperbolt ? 0.3 : 2.824;
        float rodDurationShorten = rodStrikeIsHyperbolt ? 2.624 : 0.1;
        float rodBrightnessMult = rodStrikeIsHyperbolt ? 30.0 : 12.0;
        float rodRepeatPeriod = map_range(random2d(strikeData.xy), 0., 1., 1.5, 3.0);
        if (rodStrikeT >= rodRepeatPeriod * lightningFlickers(strikeData) + rodEndWindow)
          slotGlow = 0.0;
        else {
          slotGlow = lightningIntensityOverTime(rodStrikeT > 0.0 ? rodStrikeT + rodDurationShorten * smoothstep(0.0, 0.35, rodStrikeT) : 0.0,
                                                strikeData.xy, strikeData[INTENSITY]);
          if (rodStrikeIsHyperbolt)
            slotGlow = max(slotGlow, firstReturnIntensity(rodStrikeT, strikeData[INTENSITY], 0.10, 0.26));
          slotGlow *= rodBrightnessMult;
        }
      }
      strikeGlow = max(strikeGlow, slotGlow);
    }
#endif

    float alongRod = clamp(dyCells / max(thisRodHeight, 1.0), 0.0, 1.0);
    float tipTaper = isVaporRod ? 0.30 : 0.08; // vapor stacks flare, not needle
    float mastWidth = max(thisRodThickness * mix(0.92, tipTaper, pow(alongRod, 0.85)), isVaporRod ? 0.30 : 0.24);
    if (alongRod >= 0.80 && alongRod <= 0.835)
      mastWidth = max(mastWidth * 1.65, thisRodThickness * 0.72); // corona / arrester collar ring
    float plinthT = clamp(dyCells / rodBaseCells, 0.0, 1.0);
    float baseWidth = max(thisRodThickness * mix(2.75, 0.92, smoothstep(0.0, 1.0, plinthT)), 0.65);
    float halfWidth = dyCells < rodBaseCells ? baseWidth : mastWidth;
    bool onMetal = dyCells >= -0.75 && abs(dxCells) <= halfWidth;

      bool domePainted = false;
      if (isVaporRod && dyCells > thisRodHeight - 1.0) {
        // Open vent mouth: a dark bore with a thin bright rim, sized like a
        // real stack opening — much narrower than the mast's flare, flat-capped
        // by the branch clip rather than ballooning into a sphere.
        vec2 mouthVec = vec2(dxCells, (dyCells - thisRodHeight) * 1.9);
        float mouthR = max(thisRodThickness * 0.62, 1.15);
        float mouthDist = length(mouthVec);
        if (mouthDist < mouthR) {
          float bore = smoothstep(mouthR, mouthR * 0.40, mouthDist);
          vec3 mouthCol = mix(vec3(0.23, 0.24, 0.26), vec3(0.015, 0.015, 0.02), bore);
          mouthCol += vec3(0.80, 0.83, 0.86) * pow(smoothstep(mouthR * 0.82, mouthR, mouthDist), 3.4) * 0.55; // thin rim light
          color = mouthCol;
          shadowLight = max(shadowLight, 0.30);
          opacity = 1.0;
          domePainted = true;
        }
      }
      if (!domePainted && isGeneratorRod && dyCells > thisRodHeight - 2.6) {
        // Domed copper air terminal: the strike's target at the very top.
        float domeR = max(thisRodThickness * 2.9, 2.1);
        vec2 domeVec = vec2(dxCells, dyCells - thisRodHeight);
        if (length(domeVec) < domeR) {
          // normalize() of a zero vector is undefined: domeVec + offset is
          // exactly (0,0) on one scanline of the dome's interior. Guard the
          // length so the shading can never fall over there.
          vec2 domeLightVec = domeVec + vec2(0.0, 0.40 * domeR);
          float domeLightLen = max(length(domeLightVec), 1e-5);
          float domeShade = clamp(dot(domeLightVec / domeLightLen,
                                      vec2(-0.28735, 0.95783)), 0.0, 1.0);
          vec3 domeCol = mix(vec3(0.98, 0.56, 0.24), vec3(0.30, 0.14, 0.06), pow(1.0 - domeShade, 1.7));
          domeCol += vec3(0.55, 0.34, 0.12) * pow(domeShade, 5.0);
          if (strikeGlow > 0.0)
            domeCol = mix(domeCol, vec3(1.0, 0.93, 0.82), clamp(strikeGlow * 0.65, 0.0, 1.0));
          color = domeCol;
          shadowLight = max(shadowLight, 0.40);
          opacity = 1.0;
          domePainted = true;
        }
      }

      if (!domePainted && onMetal && !(isVaporRod && dyCells > thisRodHeight) && rodInfo.w > lastMetalRodOrder) {
      lastMetalRodOrder = rodInfo.w;
      float acrossRod = clamp(abs(dxCells) / max(halfWidth, 1e-4), 0.0, 1.0);
      vec3 matCol;
      if (dyCells < rodBaseCells * 0.72) {
        // Grounded masonry/steel mounting plinth
        matCol = mix(vec3(0.28, 0.30, 0.33), vec3(0.14, 0.15, 0.17), pow(acrossRod, 0.85));
      } else if (isVaporRod) {
        // Aviation warning bands: off-white over faded red-orange
        float bandPhase = step(0.5, fract(alongRod * 3.5 + 0.22));
        vec3 bandA = vec3(0.90, 0.88, 0.83);
        vec3 bandB = vec3(0.66, 0.22, 0.14);
        matCol = mix(bandA, bandB, bandPhase) * mix(1.08, 0.40, pow(acrossRod, 0.72));
        matCol += vec3(0.20, 0.20, 0.19) * pow(acrossRod, 4.5);
      } else if (alongRod >= 0.84 && !isVaporRod) {
        // Copper-bronze air terminal finial tip
        matCol = mix(vec3(0.92, 0.64, 0.36), vec3(0.30, 0.16, 0.08), pow(acrossRod, 0.80));
        matCol += vec3(0.32, 0.20, 0.10) * pow(acrossRod, 3.5);
      } else {
        // Brushed galvanized steel mast with subtle section bands
        float band = 0.94 + 0.06 * cos(alongRod * 28.0);
        matCol = mix(vec3(0.65, 0.71, 0.80), vec3(0.11, 0.12, 0.15), pow(acrossRod, 0.75)) * band;
        matCol += vec3(0.30, 0.35, 0.44) * pow(acrossRod, 4.0);
      }
      if (isSuperRod && alongRod > 0.08 && alongRod < 0.84)
        matCol = mix(matCol, vec3(0.55, 0.66, 0.82), 0.48);
      color = mix(matCol, vec3(1.0, 0.97, 0.90), clamp(strikeGlow * 0.55, 0.0, 1.0));
      shadowLight = max(shadowLight, 0.38);
      opacity = 1.0;
    }

    // Dynamic tip ionization: subtle St. Elmo's fire intensifies under overhead
    // storm clouds and erupts into a plasma arc when capturing a CG bolt.
    // Lightning generators hiss with warm amber fire; ordinary masts glow blue.
    float tipDistance = length(vec2(dxCells, dyCells - thisRodHeight));
    if (tipDistance < rodCoronaReach) {
      float stormCloud = texture(waterTex, vec2(rod.x, clamp(rod.y + 0.16, 0.0, 0.96)))[CLOUD];
      float ambientIon = clamp(stormCloud * 0.75, 0.0, 1.4) * (0.85 + 0.15 * sin(iterNum * 0.45 + rod.x * 40.0));
      float corona = exp(-tipDistance / max(rodThickness * 1.05, 1.3));
      if (isVaporRod) {
        // faint steam shimmer at the mouth; the real vapour is the cloud field itself.
        // Eased to zero well inside the clip radius so the glow never shows a hard rim,
        // and attenuated outside daylight so the vent is not self-lit in the dark.
        float steam = 0.42 + 0.26 * sin(iterNum * 2.1 + rod.x * 35.0 + sin(iterNum * 0.7 + rod.x * 90.0));
        float steamFade = 1.0 - smoothstep(rodCoronaReach * 0.35, rodCoronaReach * 0.95, tipDistance);
        ensureLightIntensity();
        float steamLight = clamp(lightIntensity * 2.0 + shadowLight, 0.15, 1.0);
        rodGlow += vec3(0.66, 0.72, 0.78) * corona * clamp(steam, 0.06, 1.0) * 0.55 * steamFade * steamLight;
      } else {
        vec3 coronaCol = isGeneratorRod ? vec3(1.00, 0.62, 0.22) : vec3(0.38, 0.50, 0.96);
        rodGlow += coronaCol * corona * (0.28 + 0.60 * ambientIon + strikeGlow * 55.0);
      }
    }

    // Captured return stroke conducts down the mast to the grounding plinth.
    if (strikeGlow > 0.0) {
      float surgeWave = 0.78 + 0.22 * sin(alongRod * 14.0 + iterNum * 2.1);
      float tipCore = smoothstep(0.78, 1.0, alongRod);
      float earthingFlash = smoothstep(0.18, 0.0, alongRod) * 0.35;
      rodGlow += vec3(0.58, 0.72, 1.0) * strikeGlow * surgeWave *
                      (tipCore * 200.0 + earthingFlash * 140.0 + 2600.0) * (onMetal ? 1.0 : 0.22);
    }
  }
  }
  }
#endif

  // Above-sky fragments normally skip the object/composition block. An active
  // firework is additive sky light too, so opt those fragments back in; with
  // no rods or power lines the object loops remain empty.
  if (!skipAboveSky || fireworkCount > 0) {
#ifndef DISABLE_POWER_LINES_DISPLAY
  if (powerLineCount > 0) {
    float worldScaleX = 1.0 / max(aspectRatios[0], 1e-4);
    float nightFactor = clamp(smoothstep(75.0 * deg2rad, 95.0 * deg2rad, abs(sunAngle)), 0.0, 1.0);
    for (int pi = 0; pi < powerLineCount; pi++) {
      vec4 p0 = texelFetch(powerLineDataTex, ivec2(pi, 0), 0);
      vec4 p1 = texelFetch(powerLineDataTex, ivec2(pi, 1), 0);
      // Row 2: x = far-end line index (-1 when unanchored), y/z = horizontal bounds of [x1, x2].
      vec4 p2 = texelFetch(powerLineDataTex, ivec2(pi, 2), 0);
      float sag = p1.x;
      float pH = max(p1.y, 4.0 * texelSize.y);
      float state = p1.z; // 0 = intact, 1 = tripped/arcing, 2 = torn apart / severed
      float arcGlow = p1.w;
      float baseHalf = max(pH * 0.28 * worldScaleX, plScreenPx.x * 2.5);
      // Pylons reach 2.2 * baseHalf, spans and sparks about 2 * baseHalf and a few pixels.
      // Pixels outside the line's bounds plus that reach contribute nothing from this line.
      float lineReach = 2.5 * baseHalf + 10.0 * plScreenPx.x;
      if (!cursorWrapHorizontally && (texCoord.x < p2.y - lineReach || texCoord.x > p2.z + lineReach))
        continue;
      float strutX = max(pH * 0.032 * worldScaleX, plScreenPx.x * 0.68);
      float strutY = max(pH * 0.032, plScreenPx.y * 0.68);
      float wireHalfY = max(pH * 0.022, plScreenPx.y * 0.72);
      float leanDir1 = fract(p0.x * 37.3 + 0.13) < 0.5 ? -1.0 : 1.0;
      float buckleTopX1 = (state >= 1.5) ? leanDir1 * baseHalf * 0.95 : 0.0;
      float armDrop1 = (state >= 1.5) ? pH * 0.10 : 0.0;
      // Draw steel lattice pylon + concrete foundation plinth at (p0.x, p0.y)
      {
        float dx = cursorWrapHorizontally ? (mod(texCoord.x - p0.x + 0.5, 1.0) - 0.5) : (texCoord.x - p0.x);
        float dy = texCoord.y - p0.y;
        if (dy >= -plScreenPx.y * 1.5 && dy <= pH * 1.45 && abs(dx) <= baseHalf * 2.2) {
          float t = clamp(dy / pH, 0.0, 1.0);
          float bendT = max(t - 0.38, 0.0) / 0.62;
          float buckleX = (state >= 1.5) ? leanDir1 * bendT * bendT * baseHalf * 0.95 : 0.0;
          float armDrop = (state >= 1.5) ? bendT * pH * 0.10 : 0.0;
          float dxTower = dx - buckleX;
          float legSpan = mix(baseHalf * 0.82, baseHalf * 0.20, t);
          float maxTowerH = pH * (state >= 1.5 ? 0.96 : 1.0);
          float inH = (dy >= -plScreenPx.y * 0.6 && dy <= maxTowerH) ? 1.0 : 0.0;
          float plinthHalf = mix(baseHalf * 1.05, baseHalf * 0.86, clamp(t / 0.09, 0.0, 1.0));
          float plinthMask = (dy >= -plScreenPx.y * 0.9 && dy <= pH * 0.09)
                             ? (1.0 - smoothstep(plinthHalf - strutX * 0.6, plinthHalf + strutX * 0.6, abs(dxTower))) : 0.0;
          float legMask = inH * (1.0 - smoothstep(strutX * 0.45, strutX * 1.45, abs(abs(dxTower) - legSpan)));
          float bracePhase = abs(fract(t * 4.5) * 2.0 - 1.0);
          float braceMask = (dy >= pH * 0.08 && dy <= pH * 0.86 && abs(dxTower) <= legSpan + strutX)
                            ? (1.0 - smoothstep(strutX * 0.35, strutX * 1.25, abs(abs(dxTower) - legSpan * bracePhase))) * 0.92 : 0.0;
          float armSlope = (state >= 1.5) ? leanDir1 * aspectRatios[0] * 0.18 : 0.0;
          float lowerArmY = pH * 0.68 - armDrop * 0.75 + dxTower * armSlope;
          float upperArmY = pH * 0.86 - armDrop + dxTower * armSlope * 1.3;
          float lowerArmMask = (abs(dxTower) <= baseHalf * 1.15)
                               ? (1.0 - smoothstep(strutY * 0.45, strutY * 1.45, abs(dy - lowerArmY))) : 0.0;
          float upperArmMask = (abs(dxTower) <= baseHalf * 0.88)
                               ? (1.0 - smoothstep(strutY * 0.45, strutY * 1.45, abs(dy - upperArmY))) : 0.0;
          float peakHalf = mix(baseHalf * 0.20, strutX * 0.4, clamp((t - 0.86) / 0.14, 0.0, 1.0));
          float peakMask = (dy > upperArmY && dy <= maxTowerH)
                           ? (1.0 - smoothstep(peakHalf * 0.5, peakHalf + strutX, abs(dxTower))) * 0.92 : 0.0;
          // Hanging ceramic insulator strings at lower (0.68) and upper (0.86) cross-arm ends
          float insMask = 0.0;
          for (int side = -1; side <= 1; side += 2) {
            float sx = float(side);
            float insLX = sx * baseHalf * 1.02;
            float insUX = sx * baseHalf * 0.78;
            float dInsL = length(vec2((dxTower - insLX) / max(strutX * 1.3, 1e-6),
                                      (dy - (lowerArmY - pH * 0.032)) / max(strutY * 1.8, 1e-6)));
            float dInsU = length(vec2((dxTower - insUX) / max(strutX * 1.3, 1e-6),
                                      (dy - (upperArmY - pH * 0.032)) / max(strutY * 1.8, 1e-6)));
            insMask = max(insMask, max(1.0 - smoothstep(0.65, 1.35, dInsL), 1.0 - smoothstep(0.65, 1.35, dInsU)));
          }
          float steelMask = max(max(legMask, braceMask), max(max(lowerArmMask, upperArmMask), peakMask));
          float structMask = max(max(steelMask, plinthMask), insMask);
          if (structMask > 0.02) {
            float shade = clamp(0.5 - dxTower / max(baseHalf * 1.6, 1e-6), 0.0, 1.0);
            vec3 steelCol = mix(vec3(0.28, 0.32, 0.39), vec3(0.66, 0.72, 0.80), shade);
            vec3 plinthCol = mix(vec3(0.32, 0.33, 0.35), vec3(0.50, 0.51, 0.52), shade);
            if (state >= 1.0)
              steelCol = mix(steelCol, vec3(0.08, 0.07, 0.08), clamp(t * (state >= 1.5 ? 0.92 : 0.65), 0.0, 0.88));
            vec3 insCol = (state >= 1.0) ? vec3(0.22, 0.19, 0.18) : vec3(0.74, 0.88, 0.96);
            vec3 pylonCol = mix(steelCol, plinthCol, plinthMask * (1.0 - steelMask * 0.7));
            pylonCol = mix(pylonCol, insCol, insMask * (1.0 - steelMask * 0.5));
            color = mix(color, pylonCol, structMask);
            shadowLight = max(shadowLight, minShadowLight);
            opacity = max(opacity, structMask);
          }
          // Pinpoint red aviation obstacle beacon at intact pylon apex at dusk/night
          if (state < 1.5 && nightFactor > 0.05) {
            float dBeaconPx = length(vec2(dxTower / plScreenPx.x, (dy - pH) / plScreenPx.y));
            if (dBeaconPx < 2.2) {
              float beaconPulse = 0.25 + 0.75 * pow(0.5 + 0.5 * sin(iterNum * 0.08 + p0.x * 19.0), 3.0);
              rodGlow += vec3(1.0, 0.12, 0.05) * nightFactor * beaconPulse * exp(-dBeaconPx * 1.55) * 1.6;
            }
          }
          // Electrical arc flashes, cross-arm arcs & hot sparks on struck/torn pylons
          if (arcGlow > 0.0 || state >= 1.0) {
            float flashStep = floor(iterNum * 0.6);
            vec2 arcCenter = vec2(buckleX, pH * 0.78 - armDrop);
            float dArcPx = length(vec2((dxTower - buckleX) / plScreenPx.x, (dy - arcCenter.y) / plScreenPx.y));
            if (arcGlow > 0.0) {
              float flashPulse = 0.60 + 0.40 * fract(sin(flashStep * 29.7 + p0.x * 91.3) * 43758.5453);
              float coreGlow = exp(-dArcPx * 0.72) * 32.0 + exp(-dArcPx * 0.30) * 3.5;
              rodGlow += mix(vec3(0.45, 0.85, 1.0), vec3(0.95, 0.97, 1.0), exp(-dArcPx * 0.9)) * arcGlow * flashPulse * coreGlow;
              // Crisp jagged plasma arc leaping across the cross-arms
              if (abs(dxTower) <= baseHalf * 1.35) {
                float uArm = dxTower / max(baseHalf, 1e-6);
                float jA = abs(fract(uArm * 1.7 + flashStep * 0.37 + p0.x * 11.0) * 2.0 - 1.0) - 0.5;
                float jB = abs(fract(uArm * 4.3 - flashStep * 0.61 + 0.25) * 2.0 - 1.0) - 0.5;
                float jag = (jA * 1.4 + jB * 0.65) * strutY * 3.8;
                float dJagPx = abs(dy - (lowerArmY + jag)) / plScreenPx.y;
                if (dJagPx < 2.0) {
                  float jagMask = exp(-dJagPx * 1.8);
                  rodGlow += vec3(0.65, 0.94, 1.0) * arcGlow * flashPulse * jagMask * 160.0;
                }
                float jU = abs(fract(uArm * 2.1 - flashStep * 0.53) * 2.0 - 1.0) - 0.5;
                float dJagUpPx = abs(dy - (upperArmY + jU * strutY * 3.2)) / plScreenPx.y;
                if (dJagUpPx < 1.8 && abs(uArm) <= 0.95) {
                  rodGlow += vec3(0.75, 0.96, 1.0) * arcGlow * flashPulse * exp(-dJagUpPx * 1.8) * 120.0;
                }
              }
              // Shower of distinct pinpoint hot sparks around damaged cross-arm
              for (int sk = 0; sk < 4; sk++) {
                float fk = float(sk);
                float spAge = fract(iterNum * 0.11 + fk * 0.27 + p0.x * 13.7);
                float spSide = fract(sin((flashStep + fk * 3.1) * 43.1 + p0.x * 19.0) * 43758.5) * 2.0 - 1.0;
                vec2 spPos = vec2(buckleX + spSide * baseHalf * (0.25 + spAge * 1.65),
                                  upperArmY - spAge * spAge * pH * 0.72 + (0.4 - fk * 0.22) * pH * 0.16);
                float dSpark = length(vec2((dx - spPos.x) / plScreenPx.x, (dy - spPos.y) / plScreenPx.y));
                if (dSpark < 1.8)
                  rodGlow += vec3(1.0, 0.56, 0.14) * arcGlow * (1.0 - spAge) * exp(-dSpark * 1.9) * 75.0;
              }
            } else {
              // Persistent live-fault sizzling sparks between arc surges
              float faultSeed = fract(sin(floor(iterNum * 0.4) * 19.3 + p0.x * 83.1) * 43758.5453);
              if (faultSeed > 0.62 && dArcPx < 3.2) {
                float faultEnv = (faultSeed - 0.62) / 0.38;
                rodGlow += vec3(1.0, 0.58, 0.18) * exp(-dArcPx * 1.35) * faultEnv * 28.0;
              }
            }
          }
        }
      }
      // Draw 3-phase + shield catenary spans or torn dangling wires attached to cross-arm insulators & buckled tips
      if (p0.w >= 0.0) {
        float x1Anchor = p0.x + buckleTopX1;
        float x2Anchor = p0.z;
        float endArmDrop = 0.0;
        // The far-end line was matched on the CPU (next line first, then the first
        // match in list order), so no per-pixel search over every line is needed.
        bool matchedEnd2 = false;
        if (p2.x >= 0.0) {
          vec4 pEnd1 = texelFetch(powerLineDataTex, ivec2(int(p2.x + 0.5), 1), 0);
          float endX1 = texelFetch(powerLineDataTex, ivec2(int(p2.x + 0.5), 0), 0).x;
          matchedEnd2 = true;
          if (pEnd1.z >= 1.5) {
            float leanDir2 = fract(endX1 * 37.3 + 0.13) < 0.5 ? -1.0 : 1.0;
            x2Anchor += leanDir2 * baseHalf * 0.95;
            endArmDrop = pH * 0.10;
          }
        }
        // The end-anchor search scans every line, so run it only where this span
        // can actually be drawn: the anchors sit within 0.95 * baseHalf of the
        // span's ends, and the drawn span and its tip sparks add a few screen
        // pixels. Pixels outside this window never reach the span code below.
        float spanSpanX = cursorWrapHorizontally ? (mod(p0.z - p0.x + 0.5, 1.0) - 0.5) : (p0.z - p0.x);
        float spanMidX0 = p0.x + 0.5 * spanSpanX;
        float dxSpanMid0 = cursorWrapHorizontally ? (mod(texCoord.x - spanMidX0 + 0.5, 1.0) - 0.5) : (texCoord.x - spanMidX0);
        bool spanNear = abs(dxSpanMid0) <= abs(0.5 * spanSpanX) + 2.0 * baseHalf + 8.0 * plScreenPx.x;
        if (!matchedEnd2 && spanNear) {
          if (state >= 1.5) {
            float leanDir2 = fract(p0.z * 37.3 + 0.13) < 0.5 ? -1.0 : 1.0;
            x2Anchor += leanDir2 * baseHalf * 0.95;
            endArmDrop = pH * 0.10;
          }
        }
        float spanDx = cursorWrapHorizontally ? (mod(x2Anchor - x1Anchor + 0.5, 1.0) - 0.5) : (x2Anchor - x1Anchor);
        if (abs(spanDx) > 1e-5) {
          float midX = cursorWrapHorizontally ? mod(x1Anchor + 0.5 * spanDx, 1.0) : (x1Anchor + 0.5 * spanDx);
          float dxFromMid = cursorWrapHorizontally ? (mod(texCoord.x - midX + 0.5, 1.0) - 0.5) : (texCoord.x - midX);
          if (abs(dxFromMid) <= abs(0.5 * spanDx) + plScreenPx.x * 2.0) {
            float uSpan = clamp(0.5 + dxFromMid / spanDx, 0.0, 1.0);
            if (state < 1.5) {
              float uNorm = 4.0 * uSpan * (1.0 - uSpan);
              float sway = sin(iterNum * 0.10 + p0.x * 55.0 + uSpan * PI) * max(pH * 0.016, plScreenPx.y * 0.25) * uNorm;
              // Conductor 0: apex earth/shield wire (0.99 * pH); 1 & 2: upper (0.828) & lower (0.648) phase conductors on insulators
              for (int c = 0; c < 3; c++) {
                float tierFrac = c == 0 ? 0.99 : (c == 1 ? 0.828 : 0.648);
                float sagScale = c == 0 ? 0.65 : (c == 1 ? 1.0 : 1.06);
                float y1Anchor = p0.y + pH * tierFrac - (c == 0 ? armDrop1 : armDrop1 * (c == 1 ? 1.0 : 0.75));
                float y2Anchor = p0.w + pH * tierFrac - (c == 0 ? endArmDrop : endArmDrop * (c == 1 ? 1.0 : 0.75));
                float tierY = mix(y1Anchor, y2Anchor, uSpan) - (sag * sagScale * uNorm + sway);
                float cHalf = c == 0 ? wireHalfY * 0.95 : wireHalfY * 1.35;
                float dWire = abs(texCoord.y - tierY);
                if (dWire <= cHalf) {
                  float wireMask = 1.0 - smoothstep(cHalf * 0.28, cHalf, dWire);
                  vec3 wireCol = texCoord.y > tierY ? vec3(0.62, 0.69, 0.79) : vec3(0.14, 0.17, 0.22);
                  color = mix(color, wireCol, wireMask * 0.95);
                  opacity = max(opacity, wireMask * 0.95);
                  shadowLight = max(shadowLight, minShadowLight);
                }
              }
              // High-visibility orange aviation marker spheres on wider spans (shield / upper conductor)
              if (abs(spanDx) > 0.035) {
                float markerR = max(pH * 0.065, plScreenPx.y * 1.25);
                float y1Upper = p0.y + pH * 0.815 - armDrop1;
                float y2Upper = p0.w + pH * 0.815 - endArmDrop;
                for (int mk = 0; mk < 2; mk++) {
                  float mkU = mk == 0 ? 0.33 : 0.67;
                  float mkY = mix(y1Upper, y2Upper, mkU) - sag * 4.0 * mkU * (1.0 - mkU);
                  float dMk = length(vec2((uSpan - mkU) * abs(spanDx) / max(markerR * worldScaleX, 1e-6),
                                          (texCoord.y - mkY) / max(markerR, 1e-6)));
                  if (dMk <= 1.25) {
                    float mkMask = 1.0 - smoothstep(0.75, 1.25, dMk);
                    color = mix(color, state >= 1.0 ? vec3(0.45, 0.22, 0.12) : vec3(0.95, 0.36, 0.10), mkMask);
                    opacity = max(opacity, mkMask);
                    shadowLight = max(shadowLight, minShadowLight);
                  }
                }
              }
            } else {
              // Torn apart (state >= 2): two frayed broken halves whipping dynamically downward from buckled cross-arm insulators
              float whipLeft = sin(iterNum * 0.24 + p0.x * 31.0) * pH * 0.12;
              float whipRight = cos(iterNum * 0.21 + p0.z * 29.0) * pH * 0.12;
              float y1Top = p0.y + pH * 0.828 - armDrop1;
              float y2Top = p0.w + pH * 0.828 - endArmDrop;
              for (int c = 0; c < 3; c++) {
                float tierFrac = c == 0 ? 0.99 : (c == 1 ? 0.828 : 0.648);
                float y1Tier = p0.y + pH * tierFrac - armDrop1 * (c == 2 ? 0.75 : 1.0);
                float y2Tier = p0.w + pH * tierFrac - endArmDrop * (c == 2 ? 0.75 : 1.0);
                if (uSpan < 0.32) {
                  float localU = uSpan / 0.32;
                  float hangY = y1Tier - pow(localU, 1.35) * pH * 0.72 + whipLeft * localU;
                  float dHang = abs(texCoord.y - hangY);
                  if (dHang <= wireHalfY * 1.4) {
                    float hangMask = 1.0 - smoothstep(wireHalfY * 0.35, wireHalfY * 1.4, dHang);
                    color = mix(color, vec3(0.14, 0.16, 0.20), hangMask * 0.92);
                    opacity = max(opacity, hangMask * 0.92);
                    shadowLight = max(shadowLight, minShadowLight);
                  }
                } else if (uSpan > 0.68) {
                  float localU = (1.0 - uSpan) / 0.32;
                  float hangY = y2Tier - pow(localU, 1.35) * pH * 0.72 + whipRight * localU;
                  float dHang = abs(texCoord.y - hangY);
                  if (dHang <= wireHalfY * 1.4) {
                    float hangMask = 1.0 - smoothstep(wireHalfY * 0.35, wireHalfY * 1.4, dHang);
                    color = mix(color, vec3(0.14, 0.16, 0.20), hangMask * 0.92);
                    opacity = max(opacity, hangMask * 0.92);
                    shadowLight = max(shadowLight, minShadowLight);
                  }
                }
              }
              // Continuous live sparks & ground-fault flash from both torn wire tips
              for (int endIdx = 0; endIdx < 2; endIdx++) {
                float tipU = endIdx == 0 ? 0.32 : 0.68;
                float whipEnd = endIdx == 0 ? whipLeft : whipRight;
                float tipY = (endIdx == 0 ? y1Top : y2Top) - pH * 0.72 + whipEnd;
                float dxTipPx = (uSpan - tipU) * abs(spanDx) / plScreenPx.x;
                float dyTipPx = (texCoord.y - tipY) / plScreenPx.y;
                float dTipPx = length(vec2(dxTipPx, dyTipPx));
                float sparkPulse = max(arcGlow, 0.45 * max(0.0, sin(iterNum * 0.75 + float(endIdx) * 2.4 + p0.x * 41.0)));
                if (sparkPulse > 0.02 && dTipPx < 4.5) {
                  float tipFlash = exp(-dTipPx * 1.45) * 28.0;
                  float tipFork = abs(dyTipPx + sin(dxTipPx * 0.9 + floor(iterNum * 0.5) * 3.7) * 1.8);
                  float forkMask = (abs(dxTipPx) < 4.0 && tipFork < 1.3) ? exp(-tipFork * 1.6) * 48.0 : 0.0;
                  rodGlow += mix(vec3(0.55, 0.90, 1.0), vec3(1.0, 0.58, 0.14), float(endIdx) * 0.25 + 0.15) * sparkPulse * (tipFlash + forkMask);
                }
              }
            }
            if (arcGlow > 0.0) {
              float flashStep = floor(iterNum * 0.6);
              float flashPos = (state >= 1.5)
                ? (fract(sin(flashStep * 17.3 + p0.x * 31.1) * 43758.5453) < 0.5 ? 0.32 : 0.68)
                : (0.12 + 0.76 * fract(sin(flashStep * 12.9898 + p0.x * 78.233) * 43758.5453));
              float y1Arc = p0.y + pH * 0.815 - armDrop1;
              float y2Arc = p0.w + pH * 0.815 - endArmDrop;
              float flashY = (state >= 1.5)
                ? ((flashPos < 0.5 ? y1Arc : y2Arc) - pH * 0.72)
                : (mix(y1Arc, y2Arc, flashPos) - sag * 4.0 * flashPos * (1.0 - flashPos));
              float spanLenPx = abs(spanDx) / plScreenPx.x;
              float arcBandPx = (uSpan - flashPos) * spanLenPx;
              if (abs(arcBandPx) < 16.0) {
                float segA = abs(fract(arcBandPx * 0.055 + flashStep * 0.31 + p0.x * 7.0) * 2.0 - 1.0) - 0.5;
                float segB = abs(fract(arcBandPx * 0.19 - flashStep * 0.57) * 2.0 - 1.0) - 0.5;
                float wireJag = (segA * 1.9 + segB * 0.65) * plScreenPx.y * 3.2;
                float dWireArcPx = abs(texCoord.y - (flashY + wireJag)) / plScreenPx.y;
                if (dWireArcPx < 1.8) {
                  float env = exp(-abs(arcBandPx) * 0.14) * exp(-dWireArcPx * 1.9);
                  rodGlow += mix(vec3(0.55, 0.90, 1.0), vec3(1.0, 0.75, 0.35), clamp(abs(arcBandPx) / 14.0, 0.0, 0.5)) * arcGlow * env * 125.0;
                }
              }
            }
          }
        }
      }
    }
  }
#endif
  // Additive display light only. It deliberately does not enter emittedLight:
  // emittedLight is the lightning channel used by the coverage resolve.
  rodGlow += fireworkRadiance();
  opacity = clamp(opacity, 0.0, 1.0);
  if (opacity == 0.0 && all(equal(emittedLight, vec3(0.0))) && all(equal(rodGlow, vec3(0.0)))) {
    // Transparent clear air: skip lightTex, ambientLightTex, softHdrClamp, and all three MRT framebuffer blends.
    fragmentColor = vec4(0.0);
#ifdef DISABLE_CURSOR_DISPLAY
    discard;
#else
    if (cursor.w < 1.0)
      discard;
    clearAirCursorCheck = true;
    lightningBackgroundOutput = vec4(0.0);
    lightningCoverageOutput = vec4(0.0);
#endif
  } else {

  float scatering = clamp(map_range(abs(sunAngle), 75. * deg2rad, 90. * deg2rad, 0., 1.), 0., 1.); // how red the sunlight is
  vec3 finalLight = vec3(0.0);
  if (opacity > 0.0) {
    ensureLightIntensity();
    finalLight = sunColor(scatering) * lightIntensity;

#ifndef DISABLE_CURSOR_DISPLAY
    if (fract(cursor.w) > 0.5) {                                               // enable flashlight
      vec2 vecFromMouse = cursor.xy - texCoord;
      vecFromMouse.x *= texelSize.y / texelSize.x;                             // aspect ratio correction to make it a circle
      shadowLight += max(cos(min(length(vecFromMouse) * 5.0, 2.)) * 1.0, 0.0); // smooth flashlight
    }
#endif

    if (texCoord.y > -1.0 / 15.0) {
      vec3 ambientLight = texture(ambientLightTex, texCoord).rgb;
      if (texCoord.y >= 0.0) {
        onLight += ambientLight;
      } else {
        float t = 1.0 + texCoord.y * 15.0;
        onLight += ambientLight * (t * t * sqrt(t));
      }
    }

    finalLight += vec3(shadowLight) + onLight;
  }

  /*
   * The light has to stay inside what the buffer can hold.
   *
   * The scene is rendered into an RGBA16F framebuffer, whose largest finite
   * value is 65504, and it is alpha blended. Bright overlapping return strokes
   * can still exceed that range (see displayLightning) and overflow to infinity. Both come back out of the
   * tonemap divided by itself: NaN, which the bloom, FXAA and temporal AA passes
   * then smear over the frame as dead pixels.
   *
   * Two things fix this together. softHdrClamp() (common.glsl) is not a clamp:
   * it compresses the top of the range instead of cutting it off, so a stroke
   * can still be written far past white and arrive in the bloom pass brighter
   * than one that only just overflowed. And this pass is drawn with premultiplied
   * blending (ONE, ONE_MINUS_SRC_ALPHA) instead of SRC_ALPHA/ONE_MINUS_SRC_ALPHA:
   * the surface colour is multiplied by its own coverage, while emittedLight is
   * added on top as pure additive light. Unpremultiplied alpha on a
   * SRC_ALPHA blend made every dim halo fragment multiply the destination by
   * (1 - a) without adding back light, so each bolt was ringed by a dark fringe -
   * the emitted light now simply adds to whatever is behind it.
   */

  // Precise terrain collision: the accumulated flash is scaled by how much
  // solid ground stands in front of this fragment. The rod's own light is not
  // attenuated - the mast stands in front of the terrain.
  vec3 sceneBeforeClamp = max(color * finalLight * opacity, 0.0)
                           + emittedLight * (1.0 - terrainOcclusion) + rodGlow;
  fragmentColor = vec4(softHdrClamp(max(color * finalLight * opacity, 0.0)
                                    + emittedLight * (1.0 - terrainOcclusion) + rodGlow), opacity);
  vec3 sceneWithLightning = fragmentColor.rgb;
  // Keep a bolt-free HDR scene, blended over the same sky with the same
  // opacity. Storing the background directly avoids catastrophic FP16
  // cancellation from subtracting two nearly equal, very bright values.
  vec3 sceneWithoutLightning = sceneWithLightning;
  if (lightningPixelCoverage > 0.0 && terrainOcclusion < 1.0) {
    // min(): opaque foregrounds clear emittedLight, and the bolt must not come back there.
    vec3 channel = min(lightningEmission, emittedLight) * (1.0 - terrainOcclusion);
    vec3 unlit = max(sceneBeforeClamp - channel, vec3(0.0));
    sceneWithoutLightning = softHdrClamp(unlit);
    // Weight by coverage after the HDR clamp, not before: clamping a fraction of the channel
    // keeps more than that fraction of its light, so anti-aliased edges widened the bloom.
    sceneWithLightning = mix(sceneWithoutLightning,
                             softHdrClamp(unlit + channel / lightningPixelCoverage), lightningPixelCoverage);
    fragmentColor.rgb = sceneWithLightning;
    if (lightningCoverageGain > 0.0)
      lightningPixelCoverage = min(1.0, lightningPixelCoverage * lightningCoverageGain);
  }
  lightningBackgroundOutput = vec4(sceneWithoutLightning, opacity);
  lightningCoverageOutput = vec4(lightningPixelCoverage * (1.0 - terrainOcclusion),
                                 lightningPixelCoverage * (1.0 - terrainOcclusion) * lightningGlowGain, 0.0, 0.0);

  cursorBaseScene = sceneWithLightning;
  }
  }
#ifndef DISABLE_CURSOR_DISPLAY
  drawCursor(cursor, view); // over everything else
  if (clearAirCursorCheck && fragmentColor.a == 0.0)
    discard;
  if (any(notEqual(fragmentColor, vec4(cursorBaseScene, opacity)))) {
    if (!skipAboveSky)
      lightningBackgroundOutput = fragmentColor;
    lightningCoverageOutput = vec4(0.0);
  }
#endif
}

#define PI 3.1415926535897932384626433832795
#define rad2deg 57.2958
#define deg2rad 0.0174533

uniform float wholeWidthBrushWidth;
uniform bool cursorWrapHorizontally;
uniform float windPushWidth;
uniform float windPushDepth;

const float GAMMA = 2.0;
const vec3 ONE_OVER_GAMMA = vec3(1. / GAMMA);

const vec3 tempColorPalette[] = vec3[](vec3(1., 0.7, 1.), vec3(1., 0.5, 1.), vec3(1., 0.3, 1.), vec3(0.8, 0., 0.8), vec3(0.65, 0., 0.6), vec3(0.5, 0., 0.5), vec3(0.35, 0., 0.6), vec3(0., 0., 0.7), vec3(0., 0., 1.), vec3(0., 0.30, 1.), vec3(0., 0.44, 1.), vec3(0., 0.62, 1.0), vec3(0., 0.80, 1.0), vec3(0., 1., 1.), vec3(0., 0.50, 0.), vec3(0., 0.61, 0.0), vec3(0., 0.72, 0.), vec3(0., 0.85, 0.),
                                       vec3(0., 1., 0.), vec3(0.5, 1., 0.), vec3(0.80, 1., 0.), vec3(1., 1., 0.), vec3(1., 0.8, 0.), vec3(1., 0.6, 0.), vec3(1., 0.4, 0.), vec3(1., 0., 0.), vec3(0.85, 0., 0.), vec3(0.72, 0., 0.), vec3(0.61, 0., 0.), vec3(0.52, 0., 0.));


// functions for display shaders
void drawCursor(vec4 cursor, vec3 view)            // OFF: cursor.w < 1       Normal round: cursor.w 1 to 2         WHOLE WIDTH: cursor.w >= 2         LIGHTNING ROD: cursor.w >= 4         VAPOR GENERATOR: cursor.w >= 6        TORNADO: cursor.w >= 7        POWER LINE: cursor.w >= 8
{
  if (cursor.w >= 1.) {                            // draw cursor enabled
    if (cursor.w >= 8.) {                          // power line pylon placement preview (cursor[2] = pylon height in cells)
      float dx = cursor.x - (cursorWrapHorizontally ? fract(texCoord.x) : texCoord.x);
      float horizontalDist = abs(dx);
      float edgeTolX = max(0.0016 / max(view[2], 0.25), texelSize.x * 0.35);
      float edgeTolY = edgeTolX * (resolution.x / max(resolution.y, 1.0));
      float pylonH = cursor[2] * texelSize.y;
      float worldAspect = resolution.x / max(resolution.y, 1.0);
      float baseHalf = max(pylonH * 0.28 / max(worldAspect, 1.0), edgeTolX * 3.0);
      float dy = texCoord.y - cursor.y;
      float t = clamp(dy / max(pylonH, texelSize.y), 0.0, 1.0);
      float halfLeg = mix(baseHalf * 0.82, baseHalf * 0.20, t);
      bool onLegs = dy >= 0.0 && dy <= pylonH && abs(horizontalDist - halfLeg) <= edgeTolX * 0.95;
      bool onBase = abs(dy) < edgeTolY * 0.95 && horizontalDist <= baseHalf * 1.05;
      bool onLowerArm = abs(dy - pylonH * 0.68) <= edgeTolY * 0.95 && horizontalDist <= baseHalf * 1.15;
      bool onUpperArm = abs(dy - pylonH * 0.86) <= edgeTolY * 0.95 && horizontalDist <= baseHalf * 0.88;
      bool onPeak = dy > pylonH * 0.86 && dy <= pylonH && horizontalDist <= edgeTolX * 0.95;
      if (onLegs || onBase || onLowerArm || onUpperArm || onPeak)
        fragmentColor = vec4(0.75, 0.92, 1.0, 1.0);
    } else if (cursor.w >= 7.) {                          // tornado placement preview: tapered funnel outline (cursor[2] = cloud-base radius in cells)
      float dx = cursor.x - (cursorWrapHorizontally ? fract(texCoord.x) : texCoord.x);
      float horizontalDist = abs(dx);
      float edgeTolX = max(0.0016 / max(view[2], 0.25), texelSize.x * 0.35);
      float edgeTolY = edgeTolX * (resolution.x / max(resolution.y, 1.0));
      float columnHeight = 22.0 * texelSize.y;
      float dy = texCoord.y - cursor.y;            // 0 at the debris tip, positive toward the cloud base
      float t = clamp(dy / columnHeight, 0.0, 1.0);
      float halfWidth = mix(1.6, cursor[2], pow(t, 1.55)) * texelSize.y;   // matches the in-sim taper
      bool onFlank = dy >= 0.0 && dy <= columnHeight &&
                     abs(horizontalDist - halfWidth) < edgeTolX * 1.35;
      bool onBase = abs(dy) < edgeTolY * 0.9 && horizontalDist <= halfWidth * 1.5;
      bool onCloudBase = dy > columnHeight - edgeTolY * 2.5 && dy <= columnHeight + edgeTolY * 1.5 &&
                         horizontalDist <= cursor[2] * 1.6 * texelSize.y && fract(horizontalDist * resolution.x * 0.35) < 0.6; // dashed low deck line
      if (onFlank || onBase || onCloudBase) {
        fragmentColor = vec4(0.87, 0.91, 0.97, 1.0);
      }
    } else if (cursor.w >= 6.) {                          // vapor generator placement preview (cursor[2] = tip production radius in cells)
      float dx = cursor.x - (cursorWrapHorizontally ? fract(texCoord.x) : texCoord.x);
      float horizontalDist = abs(dx);
      float edgeTolX = max(0.0016 / max(view[2], 0.25), texelSize.x * 0.35);
      float edgeTolY = edgeTolX * (resolution.x / max(resolution.y, 1.0));
      float mastHeight = 18.0 * texelSize.y;
      float dy = texCoord.y - cursor.y;
      bool onMast = horizontalDist < edgeTolX * 1.7 && dy >= 0.0 && dy <= mastHeight;
      bool onBase = horizontalDist <= edgeTolX * 5.0 && abs(dy) < edgeTolY * 0.9;
      if (onMast || onBase) {
        fragmentColor = vec4(0.93, 0.95, 0.97, 1.0);
      } else {
        // dotted production disc edge, centred on the tip (~12 px)
        vec2 fromTip = vec2(dx, texCoord.y - (cursor.y + mastHeight));
        fromTip.x *= texelSize.y / texelSize.x; // circle in cell units
        float radial = length(fromTip);
        float radius = cursor[2] * texelSize.y;
        if (abs(radial - radius) < max(edgeTolX, edgeTolY) && fract(atan(fromTip.y, fromTip.x) * 2.5465 + 0.5) < 0.58)
          fragmentColor = vec4(0.82, 0.96, 1.0, 1.0);
      }
    } else if (cursor.w >= 4.) {                   // lightning rod placement preview (cursor[2] = rodAttractRadius)
      // Each displayed tile has its own rod preview; the reach clips at its seam.
      float dx = cursor.x - (cursorWrapHorizontally ? fract(texCoord.x) : texCoord.x);
      float horizontalDist = abs(dx);
      float edgeTolX = max(0.0016 / max(view[2], 0.25), texelSize.x * 0.35);
      float edgeTolY = edgeTolX * (resolution.x / max(resolution.y, 1.0));
      float mastHeight = (cursor.w >= 5.0 ? 32.4 : 18.0) * texelSize.y;
      float dy = texCoord.y - cursor.y;
      bool onMast = horizontalDist < edgeTolX * 0.85 && dy >= 0.0 && dy <= mastHeight;
      bool onBase = horizontalDist <= edgeTolX * 4.5 && abs(dy) < edgeTolY * 0.9;
      bool onReachLine = abs(dy) < edgeTolY * 0.65 && horizontalDist <= cursor[2] &&
                         fract(horizontalDist * 140.0) < 0.45;
      bool onReachTick = abs(horizontalDist - cursor[2]) < edgeTolX * 0.85 && abs(dy) <= edgeTolY * 3.0;
      if (onMast || onBase)
        fragmentColor = cursor.w >= 5.0 ? vec4(0.35, 1.0, 1.0, 1.0) : vec4(0.75, 0.90, 1.0, 1.0);
      else if (onReachLine || onReachTick)
        fragmentColor = vec4(0.45, 0.72, 1.0, 1.0);
    } else if (cursor.w >= 3.) {                   // wind push area
      float horizontalDist = abs(cursor.x - texCoord.x);
      if (cursorWrapHorizontally)
        horizontalDist = min(horizontalDist, 1.0 - horizontalDist);

      float halfWidth = windPushWidth * 0.5;
      float halfDepth = windPushDepth * 0.5;
      float edgeTolerance = 0.000005 * resolution.x / view[2];
      bool onHorizontalEdge = horizontalDist <= halfWidth && abs(abs(cursor.y - texCoord.y) - halfDepth) < edgeTolerance;
      bool onVerticalEdge = abs(cursor.y - texCoord.y) <= halfDepth && abs(horizontalDist - halfWidth) < edgeTolerance;
      if (onHorizontalEdge || onVerticalEdge)
        fragmentColor = vec4(0.5, 0.5, 0.5, 1.0);
    } else if (cursor.w >= 2.) {                   // whole width brush
      float verticalDist = abs(cursor.y - texCoord.y);
      float halfHeight = cursor[2] * texelSize.y;
      float edgeTolerance = 0.000005 * resolution.x / view[2];

      if (wholeWidthBrushWidth >= 1.0) {
        if (abs(verticalDist - halfHeight) < edgeTolerance)
          fragmentColor = vec4(0.5, 0.5, 0.5, 1.0);
      } else {
        float horizontalDist = abs(cursor.x - texCoord.x);
        if (cursorWrapHorizontally)
          horizontalDist = min(horizontalDist, 1.0 - horizontalDist);

        float halfWidth = wholeWidthBrushWidth * 0.5;
        bool onHorizontalEdge = horizontalDist <= halfWidth && abs(verticalDist - halfHeight) < edgeTolerance;
        bool onVerticalEdge = verticalDist <= halfHeight && abs(horizontalDist - halfWidth) < edgeTolerance;
        if (onHorizontalEdge || onVerticalEdge)
          fragmentColor = vec4(0.5, 0.5, 0.5, 1.0);
      }
    } else {
      vec2 vecFromMouse = cursor.xy - texCoord;
      vecFromMouse.x *= texelSize.y / texelSize.x; // aspect ratio correction to make it a circle
      float distFromMouseF = length(vecFromMouse);
      if (abs(distFromMouseF - cursor[2] * texelSize.y) < 0.000005 * resolution.x / view[2]) {
        fragmentColor = vec4(0.5, 0.5, 0.5, 1.0);
      }
    }
  }
}

// Derived from etale_cohomology on shadertoy: https://www.shadertoy.com/view/4tXyDn
float m_stretch(float point, float stretch) { return (sign(point) * stretch - point) * (sign(abs(point) - stretch) + 1.); }

float sdf_arrow(vec2 uv, float len, float angle, float head_height, float stem_width)
{
  uv = vec2(cos(angle) * uv.x + sin(angle) * uv.y, -sin(angle) * uv.x + cos(angle) * uv.y);

  len -= head_height; // Make sure the norm INCLUDES the arrow head
  uv.x -= len;        // Place the arrow's origin at the stem's base!

  uv.y = abs(uv.y);
  float head = max(dot(uv, vec2(1., 1.)) - head_height, -uv.x);

  uv.x = m_stretch(2. * uv.x + len, len);
  uv.y = m_stretch(2. * uv.y, stem_width);
  float stem = length(uv);

  return min(head, stem); // Join head and stem!
}

/*
void drawDirLines(vec2 vel)
{
  vec2 localcoord = vec2(-1.0, 0.0);
  float centerDist = length(localcoord); // distance from center of cell
  float velMag = length(vel);

  float relAngle = acos(dot(vel, localcoord) / (velMag * centerDist)); // angle between velocity and line from center of cell to this pixel

  float velMagSqrt = sqrt(velMag);

  float sizeMult = 3.952 / velMagSqrt;

  if (mod(relAngle, 0.50) < 0.01)
    fragmentColor = vec4(vec3(0), 1.);
}
*/

void drawIsoBars(float press)
{
  if (abs(mod(press, 0.001)) < 0.0001)
    fragmentColor = vec4(vec3(0), 1.);
}

float vectorField(vec2 vel, float intensity)
{
#define sizeMult 2.00

  float velMag = length(vel);
  if (velMag < 0.000001)
    return 0.0;

  velMag = min(velMag, 0.10);            // limit to prevent arrows becoming to large

  vec2 limvel = normalize(vel) * velMag; // velocity vector with limited magnitude

  vec2 localcoord = mod(fragCoord, 1.0) - vec2(0.5);

  localcoord += limvel * 2.0; // keep the arrow centered

  localcoord /= sqrt(velMag) * sizeMult;

  const float size = 1.0;

  float velAngle = atan(vel.y, vel.x);

  float arrow = sdf_arrow(localcoord, size, velAngle, 0.2 * size, 0.1 * size);
  return smoothstep(0.1, 0.0, arrow) * intensity;
}

void drawVectorField(vec2 vel, float intensity)
{
  float arrow = vectorField(vel, intensity);
  fragmentColor.xyz -= vec3(arrow);
  fragmentColor.w += arrow; // make it not transparent
}


// prevents sampling from wall cell unless nearest is wall cell
// fixes visual quirks such as fog near walls
vec4 bilerpWallVis(sampler2D tex, isampler2D wallTex, vec2 pos)
{
  // return texture(tex, pos / resolution); // direct sample for debugging

  vec2 st = pos - vec2(0.5); // calc pixel coordinats

  vec2 ipos = vec2(floor(st));
  vec2 fpos = fract(st);

  vec4 a = texture(tex, (ipos + vec2(0.5, 0.5)) / resolution);
  vec4 b = texture(tex, (ipos + vec2(1.5, 0.5)) / resolution);
  vec4 c = texture(tex, (ipos + vec2(0.5, 1.5)) / resolution);
  vec4 d = texture(tex, (ipos + vec2(1.5, 1.5)) / resolution);

  ivec4 wa = texture(wallTex, (ipos + vec2(0.5, 0.5)) / resolution);
  ivec4 wb = texture(wallTex, (ipos + vec2(1.5, 0.5)) / resolution);
  ivec4 wc = texture(wallTex, (ipos + vec2(0.5, 1.5)) / resolution);
  ivec4 wd = texture(wallTex, (ipos + vec2(1.5, 1.5)) / resolution);

  float mixAB = fpos.x;
  float mixCD = fpos.x;
  float mixAB_CD = fpos.y;

  bool isWall = false;

  // find nearest cell and check if it's wall
  if (mixAB_CD < 0.5) {
    if (mixAB < 0.5) { // A
      if (wa[1] == 0) {
        mixAB_CD = 0.;
        mixAB = 0.;
        isWall = true;
      }
    } else { // B
      if (wb[1] == 0) {
        mixAB_CD = 0.;
        mixAB = 1.;
        isWall = true;
      }
    }
  } else {
    if (mixCD < 0.5) { // C
      if (wc[1] == 0) {
        mixAB_CD = 1.;
        mixCD = 0.;
        isWall = true;
      }
    } else { // D
      if (wd[1] == 0) {
        mixAB_CD = 1.;
        mixCD = 1.;
        isWall = true;
      }
    }
  }

  if (!isWall) { // prevent mixing from wall
    if (wa[1] == 0)
      mixAB = 1.;
    else if (wb[1] == 0)
      mixAB = 0.;

    if (wc[1] == 0)
      mixCD = 1.;
    else if (wd[1] == 0)
      mixCD = 0.;

    if (wa[1] == 0 && wb[1] == 0)
      mixAB_CD = 1.;
    else if (wc[1] == 0 && wd[1] == 0)
      mixAB_CD = 0.;
  }

  return mix(mix(a, b, mixAB), mix(c, d, mixCD), mixAB_CD);
}

// Both fields share the same wall mask and coordinates. `nearestWall` receives
// the wall cell a NEAREST fetch at `pos` would return (texel floor of the
// position, wrap modes applied to the four taps), so callers do not need their
// own isampler2D fetch for it.
void bilerpWallVisPair(sampler2D firstTex, sampler2D secondTex, isampler2D wallTex, vec2 pos,
                    out vec4 first, out vec4 second, out ivec4 nearestWall)
{
  vec2 st = pos - vec2(0.5); // calc pixel coordinats

  vec2 ipos = vec2(floor(st));
  vec2 fpos = fract(st);

  vec4 a = texture(firstTex, (ipos + vec2(0.5, 0.5)) / resolution);
  vec4 b = texture(firstTex, (ipos + vec2(1.5, 0.5)) / resolution);
  vec4 c = texture(firstTex, (ipos + vec2(0.5, 1.5)) / resolution);
  vec4 d = texture(firstTex, (ipos + vec2(1.5, 1.5)) / resolution);
  vec4 a2 = texture(secondTex, (ipos + vec2(0.5, 0.5)) / resolution);
  vec4 b2 = texture(secondTex, (ipos + vec2(1.5, 0.5)) / resolution);
  vec4 c2 = texture(secondTex, (ipos + vec2(0.5, 1.5)) / resolution);
  vec4 d2 = texture(secondTex, (ipos + vec2(1.5, 1.5)) / resolution);

  ivec4 wa = texture(wallTex, (ipos + vec2(0.5, 0.5)) / resolution);
  ivec4 wb = texture(wallTex, (ipos + vec2(1.5, 0.5)) / resolution);
  ivec4 wc = texture(wallTex, (ipos + vec2(0.5, 1.5)) / resolution);
  ivec4 wd = texture(wallTex, (ipos + vec2(1.5, 1.5)) / resolution);

  float mixAB = fpos.x;
  float mixCD = fpos.x;
  float mixAB_CD = fpos.y;

  bool isWall = false;

  // find nearest cell and check if it's wall
  if (mixAB_CD < 0.5) {
    if (mixAB < 0.5) { // A
      if (wa[1] == 0) {
        mixAB_CD = 0.;
        mixAB = 0.;
        isWall = true;
      }
    } else { // B
      if (wb[1] == 0) {
        mixAB_CD = 0.;
        mixAB = 1.;
        isWall = true;
      }
    }
  } else {
    if (mixCD < 0.5) { // C
      if (wc[1] == 0) {
        mixAB_CD = 1.;
        mixCD = 0.;
        isWall = true;
      }
    } else { // D
      if (wd[1] == 0) {
        mixAB_CD = 1.;
        mixCD = 1.;
        isWall = true;
      }
    }
  }

  if (!isWall) { // prevent mixing from wall
    if (wa[1] == 0)
      mixAB = 1.;
    else if (wb[1] == 0)
      mixAB = 0.;

    if (wc[1] == 0)
      mixCD = 1.;
    else if (wd[1] == 0)
      mixCD = 0.;

    if (wa[1] == 0 && wb[1] == 0)
      mixAB_CD = 1.;
    else if (wc[1] == 0 && wd[1] == 0)
      mixAB_CD = 0.;
  }

  first = mix(mix(a, b, mixAB), mix(c, d, mixCD), mixAB_CD);
  second = mix(mix(a2, b2, mixAB), mix(c2, d2, mixCD), mixAB_CD);
  nearestWall = fpos.x < 0.5 ? (fpos.y < 0.5 ? wa : wc)
                             : (fpos.y < 0.5 ? wb : wd);
}


// Scene-only lazy base/water sampling; the generic pair remains available to other displays.
void bilerpWallVisScene(sampler2D firstTex, sampler2D secondTex, isampler2D wallTex, vec2 pos,
                    bool vectorsEnabled, out vec4 first, out vec4 second, out ivec4 nearestWall,
                    out vec2 nearestCellUV)
{
  vec2 st = pos - vec2(0.5); // calc pixel coordinates

  vec2 ipos = vec2(floor(st));
  vec2 fpos = fract(st);

  vec2 uv00 = (ipos + vec2(0.5, 0.5)) * texelSize;
  vec2 uv10 = uv00 + vec2(texelSize.x, 0.0);
  vec2 uv01 = uv00 + vec2(0.0, texelSize.y);
  vec2 uv11 = uv00 + texelSize;

  nearestCellUV = fpos.x < 0.5 ? (fpos.y < 0.5 ? uv00 : uv01)
                               : (fpos.y < 0.5 ? uv10 : uv11);
  nearestWall = texture(wallTex, nearestCellUV);

  first = vec4(0.0);
  second = vec4(0.0);
  if (nearestWall[1] == 0) {
    // Wall pixels snap every interpolation weight onto the nearest cell.
    // Defer the single waterTex fetch to the display shader, which skips it
    // completely for deep rock, runway surface, and deep water.
    return;
  }

  // Open air (>= 3 cells from any wall): all 4 stencil cells are fluid, so skip
  // the remaining 3 wallTex taps and fetch baseTex only if smoke/vectors need it.
  if (nearestWall[1] >= 3) {
    vec4 row0_2 = mix(texture(secondTex, uv00), texture(secondTex, uv10), fpos.x);
    vec4 row1_2 = mix(texture(secondTex, uv01), texture(secondTex, uv11), fpos.x);
    second = mix(row0_2, row1_2, fpos.y);
    if (vectorsEnabled || second[2] != 0.0) {
      vec4 row0_1 = mix(texture(firstTex, uv00), texture(firstTex, uv10), fpos.x);
      vec4 row1_1 = mix(texture(firstTex, uv01), texture(firstTex, uv11), fpos.x);
      first = mix(row0_1, row1_1, fpos.y);
    }
    return;
  }

  ivec4 wa = texture(wallTex, uv00);
  ivec4 wb = texture(wallTex, uv10);
  ivec4 wc = texture(wallTex, uv01);
  ivec4 wd = texture(wallTex, uv11);

  float mixAB = fpos.x;
  float mixCD = fpos.x;
  float mixAB_CD = fpos.y;

  if (wa[1] == 0)
    mixAB = 1.;
  else if (wb[1] == 0)
    mixAB = 0.;

  if (wc[1] == 0)
    mixCD = 1.;
  else if (wd[1] == 0)
    mixCD = 0.;

  if (wa[1] == 0 && wb[1] == 0)
    mixAB_CD = 1.;
  else if (wc[1] == 0 && wd[1] == 0)
    mixAB_CD = 0.;

  // Skip waterTex taps whose effective bilinear weight is 0 or 1 (saves 2-3 RGBA32F fetches near ground).
  if (mixAB_CD <= 0.0) {
    if (mixAB <= 0.0) second = texture(secondTex, uv00);
    else if (mixAB >= 1.0) second = texture(secondTex, uv10);
    else second = mix(texture(secondTex, uv00), texture(secondTex, uv10), mixAB);
  } else if (mixAB_CD >= 1.0) {
    if (mixCD <= 0.0) second = texture(secondTex, uv01);
    else if (mixCD >= 1.0) second = texture(secondTex, uv11);
    else second = mix(texture(secondTex, uv01), texture(secondTex, uv11), mixCD);
  } else {
    vec4 ab2 = mixAB <= 0.0 ? texture(secondTex, uv00)
             : (mixAB >= 1.0 ? texture(secondTex, uv10)
             : mix(texture(secondTex, uv00), texture(secondTex, uv10), mixAB));
    vec4 cd2 = mixCD <= 0.0 ? texture(secondTex, uv01)
             : (mixCD >= 1.0 ? texture(secondTex, uv11)
             : mix(texture(secondTex, uv01), texture(secondTex, uv11), mixCD));
    second = mix(ab2, cd2, mixAB_CD);
  }

  // Air needs the base field only for rainbows, tree wind lean (1 cell above ground)
  // and optional velocity arrows. Keep the exact same interpolation weights.
  bool needsBase = nearestWall[1] != 0 &&
    (vectorsEnabled || second[2] != 0.0 || nearestWall[2] == 1);
  if (needsBase) {
    if (mixAB_CD <= 0.0) {
      if (mixAB <= 0.0) first = texture(firstTex, uv00);
      else if (mixAB >= 1.0) first = texture(firstTex, uv10);
      else first = mix(texture(firstTex, uv00), texture(firstTex, uv10), mixAB);
    } else if (mixAB_CD >= 1.0) {
      if (mixCD <= 0.0) first = texture(firstTex, uv01);
      else if (mixCD >= 1.0) first = texture(firstTex, uv11);
      else first = mix(texture(firstTex, uv01), texture(firstTex, uv11), mixCD);
    } else {
      vec4 a = mixAB <= 0.0 ? texture(firstTex, uv00)
             : (mixAB >= 1.0 ? texture(firstTex, uv10)
             : mix(texture(firstTex, uv00), texture(firstTex, uv10), mixAB));
      vec4 c = mixCD <= 0.0 ? texture(firstTex, uv01)
             : (mixCD >= 1.0 ? texture(firstTex, uv11)
             : mix(texture(firstTex, uv01), texture(firstTex, uv11), mixCD));
      first = mix(a, c, mixAB_CD);
    }
  }
}

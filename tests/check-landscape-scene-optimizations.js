// Output-exact scene & sky GPU optimization invariants for landscape and mobile.
//
// Landscape viewports cover ~100% of the simulation rectangle in
// realisticDisplayShader.frag (vs ~28-60% in portrait), so redundant per-pixel
// RGBA32F/RGBA16F texture fetches, transcendentals, and 3-MRT framebuffer
// blends hurt landscape frame times disproportionately without changing output.
// This suite pins those exact fast paths and verifies no quality regressions.
//
// Usage: node tests/check-landscape-scene-optimizations.js

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

const commonDisplay = read('shaders/commonDisplay.glsl');
const realistic = read('shaders/fragment/realisticDisplayShader.frag');
const sky = read('shaders/fragment/skyBackgroundDisplayShader.frag');
const appSource = read('app.js');

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (detail ? '\n     ' + detail : '')); }
}

/* ------------------------------------------- bilerpWallVisScene & waterTex */

const sceneBilerp = commonDisplay.slice(commonDisplay.indexOf('void bilerpWallVisScene('));
check('bilerpWallVisScene checks wallTex first and returns early on solid cells without fetching waterTex',
  /if \(nearestWall\[1\] == 0\)[\s\S]{0,250}return;/.test(sceneBilerp) &&
  sceneBilerp.indexOf('texture(wallTex,') < sceneBilerp.indexOf('texture(secondTex,'));

check('bilerpWallVisScene uses texelSize multiply instead of per-tap divisions',
  /\* texelSize;/.test(sceneBilerp) &&
  !/\/\s*resolution/.test(sceneBilerp));

check('bilerpWallVisScene only fetches baseTex for 1-cell tree layer (nearestWall[2] == 1)',
  /bool needsBase = nearestWall\[1\] != 0 &&\s*\n\s*\(vectorsEnabled \|\| second\[2\] != 0\.0 \|\| nearestWall\[2\] == 1\);/.test(sceneBilerp));

check('bilerpWallVisScene skips zero-weight waterTex/baseTex taps along terrain boundaries',
  /if \(mixAB_CD <= 0\.0\)/.test(sceneBilerp) &&
  /else if \(mixAB_CD >= 1\.0\)/.test(sceneBilerp));

/* ------------------------------------------- realisticDisplayShader.frag */

check('realisticDisplayShader skips waterTex for deep rock (depth >= 3.34) underground and in surface walls',
  (realistic.match(/if \(depth >= 3\.34\)/g) || []).length >= 2 &&
  /water = texture\(waterTex, nearestCellUV\);/.test(realistic));

check('realisticDisplayShader lazy-loads lightTex only when read',
  /void ensureLightIntensity\(\)/.test(realistic) &&
  !/lightIntensity = texture\(lightTex, bndFragCoord \* texelSize\)/.test(realistic) &&
  /if \(water\[PRECIPITATION\] != 0\.0\) \{\s*\n\s*ensureLightIntensity\(\);/.test(realistic));

check('getAirColor above water defers lightTex until needed',
  /vec4 getAirColor\(vec2 fragCoordIn\)[\s\S]{0,300}lightIntensityLoaded = false;/.test(realistic) &&
  !/vec4 getAirColor\(vec2 fragCoordIn\)[\s\S]{0,300}texture\(lightTex/.test(realistic));

check('computeAirColor fast-paths clear air and pure cloud/precipitation without smoke',
  /if \(cloudDensity > 0\.0 \|\| precip > 0\.0 \|\| smoke > 0\.0\)/.test(realistic) &&
  /if \(smoke <= 0\.0\)/.test(realistic));

check('water wave synthesis fetches wind first and evaluates only the active wind sign (0 or 5 sines)',
  /if \(windSpeed < 0\.0\)[\s\S]{0,350}else if \(windSpeed > 0\.0\)/.test(realistic) &&
  realistic.indexOf('vec4 baseX0Yp = texture(baseTex, texCoordX0Yp);') < realistic.indexOf('waveSignalL'));

check('underwater 45-degree slope check skips wallX0Ym unless an adjacent rock neighbor exists',
  /if \(leftSlopeWall \|\| rightSlopeWall\)[\s\S]{0,350}ivec4 wallX0Ym = texture\(wallTex, texCoordX0Ym\);/.test(realistic));

check('lightning-rod pass is guarded by rodCount > 0',
  /if \(rodCount > 0\) \{\s*\n\s*const float rodBaseCells/.test(realistic));

check('final composite skips sunlight, ambientLightTex, flashlight, and softHdrClamp in transparent air and discards',
  /if \(opacity > 0\.0\)/.test(realistic) &&
  /if \(texCoord\.y > -1\.0 \/ 15\.0\)/.test(realistic) &&
  /if \(texCoord\.y >= 0\.0\) \{\s*\n\s*onLight \+= ambientLight;/.test(realistic) &&
  /if \(opacity == 0\.0 && all\(equal\(emittedLight, vec3\(0\.0\)\)\) && all\(equal\(rodGlow, vec3\(0\.0\)\)\) && all\(equal\(lightningBloomLight, vec3\(0\.0\)\)\)\)[\s\S]{0,300}discard;/.test(realistic));

check('transcendental pow() replaced by exact algebraic forms in soil, deep rock, ambient decay, and sky',
  !/pow\(vec3\(0\.85/.test(realistic) &&
  !/pow\(0\.5, -fragCoord\.y\)/.test(realistic) &&
  /exp2\(fragCoord\.y\)/.test(realistic) &&
  !/pow\(1\. - clamp\(-texCoord\.y/.test(realistic) &&
  !/pow\(map_rangeC\(texCoord\.y/.test(sky) &&
  /skyVal2 \* skyVal2 \* skyValBase/.test(sky));

/* ------------------------------------------- quality preserved */

check('HDR and bloom defaults preserve the existing native full-quality configuration',
  /performancePreset\s*:\s*'Custom'/.test(appSource) &&
  /hdrQuality\s*:\s*'100%'/.test(appSource) &&
  /bloomEnabled\s*:\s*true/.test(appSource) &&
  /bloomQuality\s*:\s*'100%'/.test(appSource));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

// Taller trees with vegetation footprints, lit by lightning.
//
// Trees are the VEGETATION tier of the wall data: vegetation 51..127 is the
// tree band, 0..50 is grass. They are drawn by the realistic display shader
// as a stretched sprite from the FOREST band of the surface texture map, and
// they react to the weather like everything else in the scene. This suite
// pins the contract for the December 2026 "2x taller trees" rework:
//
//   - Trees span TWO cells of vertical resolution, twice the original
//     maxTreeHeight (80 m, was 40 m). The horizontal footprint is pinned to
//     the original one-cell sprite, so only the silhouette stretches.
//   - The wind lean doubles with the extra height, so a crown in a gale
//     sweeps twice the original arc per unit of height.
//   - A cloud-to-ground stroke whose channel lands in the tree's column ALWAYS
//     consumes the crown (vegetation zeroed — a direct strike destroys the
//     tree). Only about 1 strike in 10 also sets the cell alight, via a stable
//     per-strike hash lottery (ordinary land only); a superbolt or hyperbolt —
//     the intense, sudden energy bursts — NEVER ignites: it blows the tree
//     apart, vegetation zeroed, and the cells at and above the stump take a
//     debris/heat burst.
//   - Intra-cloud flashes, cloud-to-cloud arcs, charge-particle discharges
//     and the lightning generator never touch the forest (they never reach
//     the ground).
//   - The canopy composites as coverage (its alpha acts as the fraction of
//     the ground line the foliage covers) rather than a hard alpha>0.5 test,
//     and the surface map uploads with a full mip chain — at minified,
//     sub-pixel scales the hard threshold dithered every screen pixel on
//     both sides of the test and the distant forest rendered invisible.
//
// Usage: node tests/check-trees.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const display = read('shaders/fragment/realisticDisplayShader.frag');
const boundary = read('shaders/fragment/boundaryShader.frag');
const common = read('shaders/common.glsl');
const appSource = read('app.js');
const location = read('shaders/fragment/lightningLocationShader.frag');

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (detail ? '\n     ' + detail : '')); }
}

/* --------------------------------------------------- the taller trees */

check('maxTreeHeight is 80 m (twice the original 40 m)',
  /#define maxTreeHeight 80\.\s*\/\/ height in meters when vegetation max = 127/.test(display));
check('the tree pass covers the two cells above the surface',
  /if \(wall\[VERT_DISTANCE\] >= 1 && wall\[VERT_DISTANCE\] <= 2\)/.test(display) &&
  !/if \(wall\[VERT_DISTANCE\] == 1\) \{\s*\n\s*\/\/  if \(wallX0Ym\[VERT_DISTANCE\] == 0\) \{/.test(display));
check('the sprite stretches over the full two cells (heightNorm)',
  /float heightNorm = heightAboveGround \/ treeTexHeightNorm;/.test(display) &&
  /float treeTexCoordY = 1\. - heightNorm \* treeHeightFrac \* \(1\.0 - treeTipsPos\);/.test(display));
check('the horizontal footprint stays the original one-cell sprite',
  /float treeTexFootprintNorm = 40\.0 \/ cellHeight;/.test(display) &&
  /float treeTexCoordX = fragCoord\.x \* texAspect \/ treeTexFootprintNorm;/.test(display));
check('height above ground counts both cells',
  /float heightAboveGround = localY \+ float\(wall\[VERT_DISTANCE\] - 1\);/.test(display));
check('the wind lean doubles with the taller crown',
  /treeTexCoordX -= base\.x \* heightNorm \* 2\.0;/.test(display));
check('vegetation-scaled tree height is anchored to the root strip (51..127 band)',
  /float treeHeightFrac = map_rangeC\(float\(wallX0Ym\[VEGETATION\]\), 50\., 127\., 0\.45, 1\.0\);/.test(display));
check('the crown never samples the transparent sky rows (silhouette boundary anchor)',
  /treeTexCoordY = 1\. - heightNorm \* treeHeightFrac \* \(1\.0 - treeTipsPos\);/.test(display) &&
  !/treeTexCoordY \+= map_rangeC/.test(display));
check('snow caps measure against the stretched height',
  /if \(snow \* 0\.01 \/ cellHeight > heightAboveGround\)/.test(display));
check('the 45-degree shore slopes above trees stay in the first cell only',
  (display.match(/if \(wall\[VERT_DISTANCE\] == 1 && wallXmY0\[DISTANCE\] == 0/g) || []).length === 1 &&
  (display.match(/if \(wall\[VERT_DISTANCE\] == 1 && wallXpY0\[DISTANCE\] == 0/g) || []).length === 1);
check('burning trees still draw from the FIRE_FOREST band',
  /else if \(wallX0Ym\[TYPE\] == WALLTYPE_FIRE\) \{\s*\n\s*texCol = surfaceTexture\(FIRE_FOREST/.test(display));
check('the tree sprite still comes from the FOREST band',
  /surfaceTexture\(FOREST, vec2\(treeTexCoordX, treeTexCoordY\)\)/.test(display));
check('the display still clears the flash behind the tree canopy',
  (display.match(/\/\/ opaque terrain foreground/g) || []).length === 7);

/* ------------------------------------- lightning: ignite vs explosion */

check('the boundary pass binds the lightning slot array',
  /uniform\s+sampler2D\s+lightningDataTex;/.test(boundary) &&
  /gl\.activeTexture\(gl\.TEXTURE7\);[^\n]*\n\s*gl\.bindTexture\(gl\.TEXTURE_2D, lightningDataTextures\[lightningDataSrc\]\);/.test(appSource));
check('the boundary program samples lightningDataTex from unit 7',
  /gl\.uniform1i\(getUniformLoc\(boundaryProgram, 'lightningDataTex'\), 7\)/.test(appSource));
check('only strokes that started last iteration are seen once',
  /abs\(iterNum - strike\[START_ITERNUM\] - 1\.0\) >= 0\.5/.test(boundary));
check('intra-cloud flashes never reach the ground gate (intensity ceiling)',
  /strike\[INTENSITY\] > LIGHTNING_IC_MAX_INTENSITY/.test(boundary) &&
  /#define LIGHTNING_IC_MAX_INTENSITY 1\.0/.test(common));
check('ground-reaching strokes are ordinary (0) and positive (1) CG only',
  /abs\(meta\.y\) < 0\.25 \|\| abs\(meta\.y - 1\.0\) < 0\.25/.test(boundary));
check('cloud-to-cloud arcs (2/3), charge particles (6) and the generator (7) are excluded',
  !/abs\(meta\.y - 2\.0\)/.test(boundary) && // no CC acceptance anywhere
  /the lightning generator \(which lands on a mast, not on/.test(boundary));
check('superbolts and hyperbolts are classified by the meta.w class field',
  /if \(meta\.w >= 0\.5\) \{\s*\/\/ superbolt \(0\.5\) or hyperbolt \(1\.5\)/.test(boundary) &&
  /burstHeat = max\(burstHeat, meta\.w >= 1\.5 \? 4\.0 : 2\.0\)/.test(boundary));
check('the strike x matches the column it lands in (wrapped cell distance)',
  /mod\(texCoord\.x - strike\.x \+ 0\.5, 1\.0\) - 0\.5/.test(boundary) &&
  /if \(abs\(strikeDxCells\) >= 0\.5\)/.test(boundary));
check('the fire lottery hashes the strike itself, stably (no frame-order flicker)',
  /strikeFireHash = random2d\(strike\.xy \* 3\.317 \+ vec2\(0\.13, 0\.71\)\);/.test(boundary));
check('a direct strike only rarely also sets a land tree crown alight (about 1 in 10)',
  /if \(!treeBurst && wall\[TYPE\] == WALLTYPE_LAND && strikeFireHash < 0\.1\)\s*\n\s*wall\[TYPE\] = WALLTYPE_FIRE;/.test(boundary));
check('a direct strike destroys the crown by default — no fire',
  /else\s*\n\s*wall\[VEGETATION\] = 0;\s*\/\/ the crown is consumed outright/.test(boundary));
check('an intense burst never ignites — the only fire branch is guarded by !treeBurst',
  !/if \(treeBurst\)[\s\S]{0,300}WALLTYPE_FIRE/.test(boundary));
check('intense bursts destroy the crown outright (vegetation zeroed)',
  /treeStruck && wall\[VERT_DISTANCE\] == 0 && wall\[VEGETATION\] >= 51/.test(boundary));
check('only the tree tier ignites or explodes (vegetation >= 51)',
  /wall\[VERT_DISTANCE\] == 0 && wall\[VEGETATION\] >= 51/.test(boundary));
check('the surface cell keeps the stump/bare-ground bookkeeping',
  /wall\[VEGETATION\] = 0;\s*\/\/ the crown is consumed outright — no crown, no fire/.test(boundary));
check('the cell above a consumed tree takes a debris, heat and shockwave burst',
  /if \(treeBurst && wall\[VERT_DISTANCE\] == 1\) \{\s*\n\s*water\[SMOKE\] = min\(water\[SMOKE\] \+ 1\.2 \* burstHeat, 3\.5\);\s*\n\s*base\[VY\] \+= 0\.06 \* burstHeat;\s*\n\s*base\[TEMPERATURE\] \+= burstHeat;/.test(boundary));
check('the foliage cell takes fireball heat and soot',
  /if \(treeBurst && wall\[VERT_DISTANCE\] == 2\) \{\s*\n\s*base\[TEMPERATURE\] \+= 0\.6 \* burstHeat;/.test(boundary));
check('burst smoke stays below the display fire threshold (it is debris, not a fire)',
  /water\[SMOKE\] = min\(water\[SMOKE\] \+ 1\.2 \* burstHeat, 3\.5\);/.test(boundary));

/* ------------------------------------------ vegetation channel stays in range */

check('the Int8 vegetation channel is clamped at generation so trees always render',
  /wall\[VEGETATION\] = int\(clamp\(110\.0 - fragCoord\.y \* 2\. \+ noise/.test(read('shaders/fragment/setupShader.frag')));
check('dynamic vegetation growth stays inside the Int8 channel',
  /wall\[VEGETATION\] = min\(wall\[VEGETATION\] \+ 1, 127\);/.test(boundary));
check('the advection pass keeps vegetation in the Int8 channel',
  /wall\[VEGETATION\] = min\(max\(wall\[VEGETATION\], 0\), 127\);/.test(read('shaders/fragment/advectionShader.frag')));
check('the boundary lightning scan only runs for the near-surface cells that can be struck',
  /if \(wall\[VERT_DISTANCE\] >= 0 && wall\[VERT_DISTANCE\] <= 2\)\s*\n\s*for \(int i = 0; i < LIGHTNING_SLOTS; i\+\+\) \{/.test(boundary));
check('the canopy composites as coverage, not behind a hard alpha threshold',
  /float blendedOpacity = texCol\.a \+ opacity \* \(1\.0 - texCol\.a\);/.test(display) &&
  !/if \(texCol\.a > 0\.5\) \{[^}]*surfaceTexture\(FOREST/.test(display));
check('the surface texture map builds a mip chain so minified canopies sample a stable footprint',
  /gl\.generateMipmap\(gl\.TEXTURE_2D\);\s*\n\s*gl\.texParameteri\(gl\.TEXTURE_2D, gl\.TEXTURE_MIN_FILTER, gl\.LINEAR_MIPMAP_LINEAR\);\s*\n\s*gl\.texParameteri\(gl\.TEXTURE_2D, gl\.TEXTURE_MAG_FILTER, gl\.LINEAR\);/.test(appSource));

/* ------------------------------------------------------- app consistency */

check('the boundary include path binds the slot array before drawing',
  appSource.indexOf('gl.activeTexture(gl.TEXTURE7)') < appSource.indexOf('uploadTornadoUniforms(boundaryProgram, 11)'));
check('the slot manager still runs after the boundary pass in an iteration',
  appSource.indexOf('uniform1f(uniformLocation_boundaryProgram_iterNum, iterNum)') <
    appSource.indexOf("gpuProfiler.begin('lightning slots')"));
check('the strike class doc (0 ordinary, 1 superbolt, 2 hyperbolt) is intact',
  /0 ordinary, 1 superbolt, 2 hyperbolt/.test(location));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

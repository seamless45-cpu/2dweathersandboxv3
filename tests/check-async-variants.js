// Verification harness for the lag fixes: variant compiles and the terrain read on a tornado click.
//
// Spec:
//  - a shader variant that is not built yet never stalls a frame: the lazy lookups return null
//    until the driver reports the link done (KHR_parallel_shader_compile, non-blocking query),
//    and the frame draws with its full-feature program meanwhile;
//  - a realistic-display fallback keeps the attachment layout (SINGLE_MRT) of the frame;
//  - every boundary, advection and sky variant is built at load time, so play never compiles one;
//  - a tornado click reads the ground without waiting for the GPU (fenced column read) and roots
//    the funnel when the read lands.
// Usage: node tests/check-async-variants.js

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log('PASS ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (detail ? '\n     ' + detail : ''));
  }
}

check('the parallel shader compile extension is requested and its completion status is polled without blocking',
  /gl\.getExtension\('KHR_parallel_shader_compile'\)/.test(app) &&
  /if \(parallelShaderCompileExt && !gl\.getProgramParameter\(rec\.program, parallelShaderCompileExt\.COMPLETION_STATUS_KHR\)\)\s*\n\s*return false;/.test(app));

check('a variant is only finished (status queries, init, store) once it reports complete',
  /function pollFragmentVariant\(rec\)[\s\S]*?return finishFragmentVariant\(rec\);/.test(app) &&
  /function commitLazyVariant\(entry\)\s*\n\s*\{\s*\n\s*if \(entry\.rec\.state === 'failed' \|\| !pollFragmentVariant\(entry\.rec\)\)\s*\n\s*return null;/.test(app));

check('init may bind its own program, so the committed program state is restored afterwards',
  /const bound = gl\.getParameter\(gl\.CURRENT_PROGRAM\);\s*\n\s*entry\.init\(entry\.rec\.program\);\s*\n\s*gl\.useProgram\(bound\);/.test(app));

check('advection, sky and boundary lookups fall back to their full-feature base program while compiling',
  /return lazyFragmentVariant\('adv:' \+ key[\s\S]*?\|\| baseAdvectionProgram;/.test(app) &&
  /return lazyFragmentVariant\('sky:' \+ key[\s\S]*?\|\| baseSkyBackgroundDisplayProgram;/.test(app) &&
  /return lazyFragmentVariant\('bnd:' \+ key[\s\S]*?\|\| baseBoundaryProgram;/.test(app));

check('the lazy queue is pumped every frame, so a queued variant finishes even if no frame asks for it again',
  /pumpLazyFragmentVariants\(\);/.test(app) && !/realisticVariantQueue/.test(app));

check('unbuilt realistic band keys are queued, never compiled inside a frame; builds start two per frame',
  /if \(!starting && !lazyFragmentVariants\.has\('real:' \+ key\)\) \{\s*queueRealisticBuild\(defs, true\);\s*return null;\s*\}/.test(app) &&
  /const REALISTIC_BUILDS_PER_FRAME = 2;/.test(app) &&
  /while \(realisticBuildQueue\.length && started < REALISTIC_BUILDS_PER_FRAME\)/.test(app) &&
  /pumpLazyFragmentVariants\(\);\s*pumpRealisticBuildQueue\(\);/.test(app));

check('the unused 48-key display matrix is not compiled during startup; variants build on demand',
  !/for \(let mask = 0; mask < 16; mask\+\+\)/.test(app) &&
  /if \(!starting && !lazyFragmentVariants\.has\('real:' \+ key\)\) \{\s*queueRealisticBuild\(defs, true\);/.test(app) &&
  /getRealisticDisplayVariant\(bandDefs, false\) \|\| realisticFallbackProgram\(bandDefs\)/.test(app));

check('the eight structural realistic layouts are queued at load, and draw() starts one per frame',
  /for \(const singleMrt of \[false, true\]\)\s*for \(const canSplit of \[false, true\]\)\s*for \(const disableAboveSky of \[false, true\]\)\s*loadPrecompileQueue\.push\(\(\) => getRealisticDisplayVariant\(/.test(app) &&
  /function pumpLoadPrecompile\(\)\s*\{\s*const job = loadPrecompileQueue\.shift\(\);\s*if \(job\) job\(\);\s*\}/.test(app) &&
  /pumpRealisticBuildQueue\(\);\s*\n\s*pumpLoadPrecompile\(\);/.test(app));

check('the terrain chooser key is queued before the structural layouts, so it is the first load-time build',
  (() => {
    const chooser = app.indexOf('loadPrecompileQueue.push(() => getRealisticDisplayVariant(realisticBandDefs({\n    singleMrt: true, lightning: false, rods: false, cursor: false, power: false');
    const structural = app.indexOf('for (const singleMrt of [false, true])', chooser);
    return chooser > 0 && structural > chooser;
  })());

check('the realistic fallback keeps the attachment layout: SINGLE_MRT and the structural flags must match the frame',
  /const STRUCTURAL_REALISTIC_DEFS = \['SINGLE_MRT_DISPLAY', 'SUBSURFACE_ONLY_DISPLAY', 'DISABLE_SUBSURFACE_DISPLAY', 'DISABLE_ABOVE_SKY_DISPLAY'\];/.test(app) &&
  /if \(STRUCTURAL_REALISTIC_DEFS\.some\(x => d\.includes\(x\) !== defs\.includes\(x\)\)\)\s*\n\s*continue;/.test(app));

check('the frame never waits on a realistic band compile: lazy lookup, then the layout-safe fallback',
  /\(getRealisticDisplayVariant\(bandDefs, false\) \|\| realisticFallbackProgram\(bandDefs\) \|\| getRealisticDisplayVariant\(bandDefs, true\)\)/.test(app));

check('the subsurface startup programs are still built synchronously (they are used directly)',
  /const subsurfaceDisplayProgram = getRealisticDisplayVariant\(\['SUBSURFACE_ONLY_DISPLAY', 'SINGLE_MRT_DISPLAY'\], true\);/.test(app) &&
  /const subsurfaceDisplayCoverageProgram = getRealisticDisplayVariant\(\['SUBSURFACE_ONLY_DISPLAY'\], true\);/.test(app));

check('every boundary variant (1-31) is queued at load, one started per frame (key 0 is the base program)',
  /for \(let key = 1; key < 32; key\+\+\)\s*\n\s*loadPrecompileQueue\.push\(\(\) => selectBoundaryProgram\(/.test(app));

check('the load-time queue is drained under the loading bar, before draw() is first requested (draw reads state declared later)',
  (() => {
    const drain = app.indexOf('await drainLoadPrecompile(loadingBar);');
    const done = app.indexOf("await loadingBar.set(100, 'Simulation ready');");
    const firstDraw = app.indexOf('requestAnimationFrame(draw);');
    return drain > 0 && done > drain && firstDraw > drain && /async function drainLoadPrecompile\(bar\)/.test(app) &&
      /await Promise\.race\(\[new Promise\(r => requestAnimationFrame\(r\)\), new Promise\(r => setTimeout\(r, 250\)\)\]\);/.test(app);
  })());

check('advection variant (16) and sky variant (4) are still built at load time',
  /for \(let key = 0; key < 16; key\+\+\) \/\/ every advection variant, at load time\s*\n\s*selectAdvectionProgram\(/.test(app) &&
  /for \(let key = 0; key < 4; key\+\+\)\s*\n\s*selectSkyBackgroundDisplayProgram\(/.test(app));

check('a tornado click reads the ground through the fenced column read, not the blocking one',
  (() => {
    const start = app.indexOf('function placeTornadoAtClientPoint(clientX, clientY)');
    const end = app.indexOf('function removeTornadoAtClientPoint', start);
    const body = app.slice(start, end);
    return start > 0 && end > start &&
      /requestTerrainColumn\(cellX, \(surfaceCell, column\) => \{/.test(body) &&
      !/findTerrainSurfaceCell\(/.test(body);
  })());

check('the fenced column read is polled from the frame and from a timer while paused',
  /function pollPendingGpuReadbacks\(\)[\s\S]*?if \(pendingTerrainColumnReads\.length\)\s*\n\s*pollTerrainColumnReads\(\);/.test(app) &&
  /function scheduleTerrainColumnPoll\(delayMs\)\s*\{\s*if \(terrainColumnPollScheduled\)\s*return;/.test(app) &&
  /scheduleTerrainColumnPoll\(8\);/.test(app));

check('the fenced column read has one timer chain: the poll never re-arms itself directly',
  !/setTimeout\(pollTerrainColumnReads/.test(app));

check('a fenced column read flushes its commands so the fence can signal',
  /const sync = gl\.fenceSync\(gl\.SYNC_GPU_COMMANDS_COMPLETE, 0\);[\s\S]{0,400}?gl\.flush\(\);/.test(app));

check('the fenced column read falls back to the synchronous read only without fences or pack buffers',
  /if \(!gl\.fenceSync \|\| !gl\.getBufferSubData \|\| !gl\.PIXEL_PACK_BUFFER\) \{\s*\n\s*const surfaceCell = findTerrainSurfaceCell\(cellX\);/.test(app));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;

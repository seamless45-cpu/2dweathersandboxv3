// The per-stage GPU breakdown is only useful next to a total. On build .57 a phone
// reported a 67 ms frame whose fifteen profiled stages summed to 25 ms - a 42 ms gap
// that no field in the report could name, because nothing timed the whole frame and
// the droplet display pass was the one full-screen draw outside every timer. This
// check keeps three things true: the frame span is sampled, the report adds the stages
// up against it, and a stage that is selected but never submitted is reported as
// missed instead of silently reading as "this pass is free".
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('app.js', 'utf8');
const profiler = source.slice(source.indexOf('function createGpuPerformanceProfiler('),
                              source.indexOf('// global framebuffers for measurements'));

// 1. The frame timer is wired around the whole draw, not around one pass.
assert.ok(/gpuProfiler\.frame\(frameNum\);\s*\n(?:\s*\/\/[^\n]*\n)*\s*gpuProfiler\.begin\('frame'\);/.test(source),
          'the whole-frame GPU query must start right after the profiler cycles the frame');
assert.ok(/'post', 'precipitation display'\]/.test(source),
          'the droplet display pass must be a profiled stage');
assert.ok(/gpuProfiler\.begin\('precipitation display'\);/.test(source), 'droplet display begin');
assert.ok(/gl\.disable\(gl\.BLEND\);\s*\n\s*gpuProfiler\.end\('precipitation display'\);/.test(source),
          'the droplet display query must close after the droplet draw is submitted');
// The two that were already there must not have been dropped in the reshuffle.
for (const name of ['velocity', 'boundary', 'advection', 'scene', 'post', 'bloom', 'sky'])
  assert.ok(source.includes(`gpuProfiler.begin('${name}')`), name);

// 2. Drive the profiler the way draw() does: the frame span on even frames, the stage
//    rotation on odd ones, and one stage that never submits (a hidden pass).
let now = 0, active = false, queries = 0, deleted = 0;
const ext = {TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2};
const gl = {QUERY_RESULT_AVAILABLE: 3, QUERY_RESULT: 4, getExtension: () => ext,
  createQuery: () => ({}), beginQuery: () => { assert(!active); active = true; queries++; },
  endQuery: () => { assert(active); active = false; },
  getQueryParameter: (q, k) => k === 3 ? true : 5000000,
  getParameter: () => false, deleteQuery: () => deleted++};
const context = {performance: {now: () => now}, Object, Number};
vm.createContext(context);
vm.runInContext(profiler, context);
const p = context.createGpuPerformanceProfiler(gl, true);
for (let frame = 0; frame < 120; frame++) {
  now = frame * 16;
  p.frame(frame);
  p.begin('frame');                       // no-op unless the frame span was selected
  // A paused scene submits a few passes and never the simulation's or the droplets'.
  for (const name of ['angular', 'lightning render state', 'sky', 'scene', 'bloom', 'post', 'velocity', 'boundary'])
    if (name !== 'angular') { p.begin(name); p.end(name); }
  now += 12;
  p.finish();
}
const report = p.report();
assert(report.gpu.frame && report.gpu.frame.samples >= 20, 'the frame span must be sampled on half the frames');
assert.equal(report.gpu.frame.medianMs, 5, 'the frame span must cover the whole frame, not one pass');
assert(report.gpu.scene && report.gpu.scene.samples >= 2, 'stage rotation must still sample');
assert(!active, 'no query may be left open');

// 3. The report does the arithmetic, so a gap cannot be read as "nothing to fix".
assert(report.gpuBudget, 'the report must reconcile the stages against the frame');
assert.equal(report.gpuBudget.gpuFrameMs, 5);
let stageSum = 0;
for (const [name, stage] of Object.entries(report.gpu)) {
  if (name === 'frame' || name === 'simulation batch' || !stage) continue;
  stageSum += stage.medianMs;
}
assert.equal(report.gpuBudget.stageSumMs, Math.round(stageSum * 100) / 100);
assert.equal(report.gpuBudget.unaccountedMs, Math.round((report.gpu.frame.medianMs - stageSum) * 100) / 100);
assert(report.gpuBudget.stagesMeasured >= 5, 'every measured stage counts toward the sum');

// 4. A selection that never submits is a miss, not a free pass.
assert.equal(report.gpu['precipitation display'], null);
assert(report.gpuMissed && report.gpuMissed['precipitation display'] >= 1,
       'a hidden pass that never submits has to be distinguishable from a cheap one');
assert(!report.gpuMissed['scene'], 'a sampled stage must not also be counted as missed');

// 5. Without the timer extension nothing changes: no queries, no fabricated numbers.
const noTimer = context.createGpuPerformanceProfiler({...gl, getExtension: () => null}, true);
noTimer.frame(0); noTimer.begin('frame'); noTimer.finish();
assert.equal(noTimer.report().gpuTimerSupported, false);
assert.equal(noTimer.report().gpu.frame, null);
assert.equal(noTimer.report().gpuBudget, null);

console.log('GPU profiler times the whole frame, reports the unaccounted remainder, and names stages that never submit.');

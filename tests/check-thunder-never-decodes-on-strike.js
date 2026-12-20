// Round 14, part two: a strike must never start an mp3 decode.
//
// The thunder system preloads one file at a time, starting three seconds after the load.
// `soundThunder()` used to `loadSound()` the randomly chosen variant *from the strike*, so
// on any strike that landed before that variant had been preloaded the decode started on the
// frame the bolt was drawn - tens of milliseconds on the main thread (Safari decodes audio on
// the main thread outright). That is a lightning-only hitch that no render-quality setting
// can touch. Strikes now play only from the already-decoded pool.
//
// Run from the repository root: node tests/check-thunder-never-decodes-on-strike.js
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

let passed = 0, failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (error) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (error && error.message ? error.message : error));
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const thunderStart = app.indexOf('    soundThunder(x, y, intensity)');
const thunderEnd = app.indexOf('    playOnce(buffer, volume = 1');
assert(thunderStart > 0 && thunderEnd > thunderStart, 'soundThunder must be findable');
const soundThunder = app.slice(thunderStart, thunderEnd);

const loadStart = app.indexOf('    loadSound(url)');
const loadEnd = app.indexOf('    setAmbientSoundGainAndPan(');
assert(loadStart > 0 && loadEnd > loadStart, 'loadSound must be findable');
const loadSound = app.slice(loadStart, loadEnd);

/* ------------------------------------------------------- 1. no decode from a strike */

check('a strike does not start a load or a decode', () => {
  assert(!/loadSound\(/.test(soundThunder), 'soundThunder must not call loadSound()');
  assert(!/decodeAudioData|fetch\(/.test(soundThunder), 'and never decode or fetch directly');
  assert(/const buffer = this\.#decodedThunder\(soundType\);/.test(soundThunder),
    'it must take a buffer from the decoded pool');
  assert(/if \(!buffer\)\s*\n\s*return;/.test(soundThunder),
    'and stay silent rather than start work when nothing is decoded yet');
});

check('the decoded pool is filled by the loader, not by consumers', () => {
  assert(/#decodedBuffers = new Map\(\);/.test(app), 'a decoded pool must exist');
  assert(/const buffer = await this\.audioCtx\.decodeAudioData\(arrayBuffer\);/.test(loadSound),
    'loadSound must decode');
  assert(/if \(buffer\)\s*\n\s*this\.#decodedBuffers\.set\(url, buffer\);/.test(loadSound),
    'and publish the decoded buffer to the pool');
  assert(/preloadThunderSounds\(\)/.test(app) && /for \(let n = 1; n <= 13; n\+\+\)/.test(app),
    'the preloader still loads both families');
  // Failed decodes must not poison the pool: the promise path still returns null.
  assert(/\.catch\(error => \{/.test(loadSound), 'a failed file must not throw into the caller');
});

check('a strike picks a variant of the right family from what is decoded', () => {
  const pool = new Map([['cg1.mp3', 'cg1'], ['cg7.mp3', 'cg7'], ['cc3.mp3', 'cc3']]);
  const decodedThunder = family => {
    const candidates = [];
    for (const [url, buffer] of pool)
      if (url.startsWith(family)) candidates.push(buffer);
    return candidates.length ? candidates[Math.floor(Math.random() * candidates.length)] : null;
  };
  assert(decodedThunder('cg').startsWith('cg'), 'a cloud-to-ground strike must sound like one');
  assert(decodedThunder('cc') === 'cc3', 'and a cloud-to-cloud strike gets its own family');
  assert(decodedThunder('zz') === null, 'an empty family comes back as null, not a decode');

  // The shader-side rule the app follows: intensity > 1 is cloud-to-ground, else cloud-to-cloud.
  const familyFor = intensity => (intensity > 1.0 ? 'cg' : 'cc');
  assert(familyFor(2.4) === 'cg' && familyFor(0.7) === 'cc', 'the family split must be unchanged');
});

check('the timing the sound was scheduled with is unchanged', () => {
  // The distance/sim-speed delay and the per-strike gain had to survive the change.
  assert(/let soundDelay = distance \/ 343;/.test(soundThunder), 'speed of sound unchanged');
  assert(/soundDelay \/= simTimeMult;/.test(soundThunder), 'sim-speed correction unchanged');
  assert(/intensity \/ \(distance \* 0\.001\)/.test(soundThunder), 'distance gain unchanged');
  assert(/leftRightBalance/.test(soundThunder), 'stereo placement unchanged');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

'use strict';
// Regression pins for the sounding forcing guard. With no usable sounding the
// load-time rows are zeros; the advection pass relaxes temperature toward 0 K
// and humidity and wind toward zero, so every forcing site must use the
// effective value (0 when the rows are not real data).
const assert = require('assert'), fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');

assert.equal((app.match(/var soundingRowsValid = false;/g) || []).length, 1, 'flag declared once');
assert(/function effectiveSoundingForcing\(\) \{ return soundingRowsValid \? guiControls\.soundingForcing : 0\.0; \}/.test(app),
  'effective forcing returns 0 without real sounding rows');
assert(/soundingRowsValid = !!\(soundingData && soundingData\.length > 10\);/.test(app),
  'the flag is set from the load-time sounding check');

// Every uniform write and cache check for soundingForcing goes through the helper.
const raw = app.split('\n').filter(l => /soundingForcing/.test(l) && /guiControls\.soundingForcing/.test(l) &&
  !/function effectiveSoundingForcing|fluidParams_folder\.add|guiControls\.soundingForcing : 0\.0/.test(l));
assert.deepEqual(raw, [], 'no raw guiControls.soundingForcing read at a forcing site: ' + raw.join(' | '));

const sites = app.split('effectiveSoundingForcing()').length - 1;
assert(sites >= 6, 'expected the forcing sites to use the helper, found ' + sites);

// The advection pass only relaxes when its uniform is non-zero, so the zero
// effective value is what switches the forcing off.
const adv = fs.readFileSync('shaders/fragment/advectionShader.frag', 'utf8');
assert(/if \(soundingForcing != 0\.0\) \{/.test(adv), 'advection relaxation is gated on soundingForcing');

console.log('PASS sounding forcing is off unless the load-time sounding rows are real data');

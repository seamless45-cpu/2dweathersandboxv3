// Setup preview exposure: the terrain HDR reaches about 6 on the tallest hills. A 50x setup exposure
// pushed those crests to clipped white with a red fringe on a phone GPU. Pins the single setup constant.
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

assert.match(app, /const SETUP_POST_EXPOSURE = 8\.0;/, 'setup exposure constant is 8.0');
assert.match(app, /const targetPostExposure = SETUP_MODE \? SETUP_POST_EXPOSURE :/, 'cached setup exposure uses the constant');
assert.match(app, /gl\.uniform1f\(getUniformLoc\(postProcessingProgram, 'exposure'\), SETUP_POST_EXPOSURE\);/, 'setup branch writes the constant');
assert.doesNotMatch(app, /'exposure'\), 50\.0\)/, 'no 50x exposure write remains');
assert.doesNotMatch(app, /SETUP_MODE \? 50\.0/, 'no 50x setup target remains');

console.log('Setup preview exposure is one 8.0 constant; no 50x write remains.');

'use strict';
const assert = require('assert');
const fs = require('fs');
const shader = fs.readFileSync('shaders/fragment/setupShader.frag', 'utf8');
const app = fs.readFileSync('app.js', 'utf8');
const main = shader.slice(shader.indexOf('void main()'));
assert.match(main, /wall = ivec4\(WALLTYPE_INERT, 127, 100, 0\);/,
  'all RGBA8I wall outputs are defined before any branch');
assert.match(main, /float safeSeed = \(isnan\(seed\) \|\| isinf\(seed\)\)/);
assert.match(main, /float safeHeightMult = \(isnan\(heightMult\) \|\| isinf\(heightMult\)\)/);
assert.match(main, /float safeSimHeight = \(isnan\(simHeight\) \|\| isinf\(simHeight\)\)/);
assert.match(main, /rand\(safeSeed \+ i\)/);
assert.match(main, /rand\(safeSeed\)/);
assert.match(main, /\(isnan\(profileT\) \|\| isinf\(profileT\)\) \? 280\.0 : clamp\(profileT, 100\.0, 1000\.0\)/);
assert.match(app, /const setupSeed = Number\.isFinite\(mouseXinSim\) \? mouseXinSim : sim_res_x \* 0\.5/);
assert.match(app, /Number\.isFinite\(mouseY\) && Number\.isFinite\(displayHeight\) && displayHeight > 0/);
assert.match(app, /gl\.uniform1f\(getUniformLoc\(setupProgram, 'heightMult'\), setupHeightMult\)/);
console.log('Setup terrain initializes every wall channel and sanitizes non-finite terrain inputs.');

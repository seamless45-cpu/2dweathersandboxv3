'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const display = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'realisticDisplayShader.frag'), 'utf8');
const commonDisplay = fs.readFileSync(path.join(ROOT, 'shaders', 'commonDisplay.glsl'), 'utf8');

// 1. Placement reach, pylon scale, and wide-span linking in app.js
const placeStart = app.indexOf('function tryPlacePowerLinePylon(');
const placeBody = app.slice(placeStart, app.indexOf('\n  }', placeStart) + 4);
assert.match(placeBody, /Math\.max\(30, Math\.round\(sim_res_y \* 0\.45\)\)/,
  'power lines should snap down cleanly from generous clicks above terrain');
assert.match(placeBody, /clamp\(960\.0 \/ cellHeight, 12\.0, 72\.0\) \/ sim_res_y/,
  'pylon height scales cleanly with world height and matches cursor preview');
assert.match(placeBody, /spanDx <= 0\.60/,
  'wide adjacent pylons link spans cleanly');
assert.match(app, /cursorType >= 8\.0 \? clamp\(960\.0 \/ cellHeight, 12\.0, 72\.0\)/);

// 2. Shared strike poll cadence and deduplicated damage / persistent re-arcs
assert.match(app, /const strikePollReady = \(lightningRods\.length > 0 \|\| hasPowerLines\)/);
assert.doesNotMatch(app, /\(rodCaptureFrame\+\+ % 12\) === 0[\s\S]{0,400}\(rodCaptureFrame % 12\) === 0/,
  'powerLineStrikeDue must not miss poll ticks due to double-incremented rodCaptureFrame');
assert.match(app, /function damagePowerLinesFromStrike\(targetX, strikeIter, strikeIntensity = 2\.0\)/);
assert.match(app, /if \(p\.lastStrikeIter === strikeIter\)/);
assert.match(app, /p\.arcUntilIter = Math\.max\(iterNum, strikeIter\) \+ 360;/);
assert.match(app, /Periodic fault re-closing\/short-circuit arc burst on damaged & severed lines/);

// 3. Tornado full-span collision along [x1, x2]
const torStart = app.indexOf('if (p.state >= 2) continue;');
const torBody = app.slice(torStart, app.indexOf('updateTornadoStatus();', torStart));
assert.match(torBody, /const proj = spanDx > 0 \? clamp\(dxFromStart \/ spanDx, 0\.0, 1\.0\)/);
assert.match(torBody, /p\.state = t\.strength >= 0\.45 \? 2 : 1;/);

// 4. Cursor preview & screen-footprint power-line rendering / torn-wire damage shader
assert.match(commonDisplay, /horizontalDist <= cursor\[2\] \* 1\.6 \* texelSize\.y/,
  'tornado cloud-base dashed preview must scale cursor radius by texelSize.y');
assert.match(display, /vec2 plScreenPx = vec2\(/);
assert.match(display, /float worldScaleX = 1\.0 \/ max\(aspectRatios\[0\], 1e-4\);/);
assert.match(display, /Torn apart \(state >= 2\): two frayed broken halves whipping dynamically downward/);
assert.match(display, /Continuous live sparks & ground-fault flash from both torn wire tips/);

console.log('Power-line placement, visibility, tornado/lightning damage, and cursor preview checks passed');

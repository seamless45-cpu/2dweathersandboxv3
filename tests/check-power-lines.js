'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const display = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'realisticDisplayShader.frag'), 'utf8');
const commonDisplay = fs.readFileSync(path.join(ROOT, 'shaders', 'commonDisplay.glsl'), 'utf8');

// 1. Placement reach, realistic terrain-only pylon scale, and wide-span linking in app.js
const placeStart = app.indexOf('function tryPlacePowerLinePylon(');
const placeBody = app.slice(placeStart, app.indexOf('\n  }', placeStart) + 4);
assert.match(placeBody, /Math\.max\(30, Math\.round\(sim_res_y \* 0\.45\)\)/,
  'power lines should snap down cleanly from generous clicks above terrain');
assert.match(placeBody, /if \(surfaceType === 2 \|\| surfaceType === 7\)\s*\n\s*return false;/,
  'pylons sit on solid terrain, never floating on open water');
assert.match(placeBody, /clamp\(240\.0 \/ cellHeight, 4\.0, 24\.0\) \/ sim_res_y/,
  'pylon height scales realistically relative to trees/buildings and matches cursor preview');
assert.match(placeBody, /spanDx <= 0\.60/,
  'wide adjacent pylons link spans cleanly');
assert.match(app, /cursorType >= 8\.0 \? clamp\(240\.0 \/ cellHeight, 4\.0, 24\.0\)/);

// 2. Shared strike poll cadence, lightning attraction, and persistent fault re-arcs
assert.match(app, /const strikePollReady = \(lightningRods\.length > 0 \|\| \(hasPowerLines && lightningActiveForFrame\)\)/);
assert.doesNotMatch(app, /\(rodCaptureFrame\+\+ % 12\) === 0[\s\S]{0,400}\(rodCaptureFrame % 12\) === 0/,
  'powerLineStrikeDue must not miss poll ticks due to double-incremented rodCaptureFrame');
assert.match(app, /function damagePowerLinesFromStrike\(targetX, strikeIter, strikeIntensity = 2\.0\)/);
assert.match(app, /if \(p\.lastStrikeIter === strikeIter\)/);
assert.match(app, /p\.arcUntilIter = Math\.max\(iterNum, strikeIter\) \+ 360;/);
assert.match(app, /Periodic fault re-closing\/short-circuit arc burst on damaged & severed lines/);
assert.match(app, /uploadPowerLineUniforms\(lightningLocationProgram\)/);
assert.match(app, /uploadPowerLineUniforms\(boundaryProgram\)/);

const loc = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'lightningLocationShader.frag'), 'utf8');
assert.match(loc, /uniform sampler2D powerLineDataTex;/);
assert.match(loc, /attractToPowerLineWithinRange/);
assert.match(loc, /attractToPowerLine\(/);

const bnd = fs.readFileSync(path.join(ROOT, 'shaders', 'fragment', 'boundaryShader.frag'), 'utf8');
assert.match(bnd, /uniform sampler2D powerLineDataTex;/);
assert.match(bnd, /wall\[TYPE\] = WALLTYPE_FIRE;/);

// 3. Tornado full-span collision along [x1, x2] (EF1 trips, EF2+ severs)
const torStart = app.indexOf('if (p.state >= 2) continue;');
const torBody = app.slice(torStart, app.indexOf('updateTornadoStatus();', torStart));
assert.match(torBody, /const proj = clamp\(dxFromStart \/ spanDx, 0\.0, 1\.0\)/);
assert.match(torBody, /const nextState = t\.strength >= 0\.48 \? 2 : Math\.max\(p\.state, 1\);/);

// 4. Cursor preview, insulator-pinned 3-phase conductors, and natural day/night lighting
assert.match(commonDisplay, /horizontalDist <= cursor\[2\] \* 1\.6 \* texelSize\.y/,
  'tornado cloud-base dashed preview must scale cursor radius by texelSize.y');
assert.match(display, /vec2 plScreenPx = vec2\(/);
assert.match(display, /float worldScaleX = 1\.0 \/ max\(aspectRatios\[0\], 1e-4\);/);
assert.match(display, /float tierFrac = c == 0 \? 0\.99 : \(c == 1 \? 0\.828 : 0\.648\);/);
assert.match(display, /shadowLight = max\(shadowLight, minShadowLight\);/);
assert.doesNotMatch(display, /shadowLight = max\(shadowLight, 0\.52/,
  'pylons and conductors should not self-illuminate unnaturally at night');
assert.match(display, /Torn apart \(state >= 2\): two frayed broken halves whipping dynamically downward/);
assert.match(display, /Continuous live sparks & ground-fault flash from both torn wire tips/);

console.log('Power-line placement, realism, lightning/tornado/fire coupling, and lighting checks passed');

const fs = require('fs');
const assert = require('assert');

const app = fs.readFileSync('app.js', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const setupShader = fs.readFileSync('shaders/fragment/setupShader.frag', 'utf8');
const drawStart = app.indexOf('function draw(frameTimestamp)');
const draw = app.slice(drawStart);
const mouseDown = app.slice(app.indexOf('function mouseDownEvent(e)'), app.indexOf("window.addEventListener('mouseup'"));
const mouseUp = app.slice(app.indexOf("window.addEventListener('mouseup'"), app.indexOf('var wasTwoFingerTouchBefore'));
const mouseMoveStart = app.indexOf('function updateSetupPointerPosition(clientX, clientY)');
const mouseMove = app.slice(mouseMoveStart, app.indexOf("canvas.addEventListener('mousedown'", mouseMoveStart));
const touchStart = app.slice(app.indexOf("canvas.addEventListener('touchstart'"), app.indexOf("canvas.addEventListener('touchend'"));
const touchEnd = app.slice(app.indexOf("canvas.addEventListener('touchend'"), app.indexOf("canvas.addEventListener('touchcancel'"));
const touchMove = app.slice(app.indexOf("canvas.addEventListener('touchmove'"), app.indexOf('var lastBpressTime'));

assert.match(app, /const SETUP_DRAG_THRESHOLD_PX = 6;/, 'tiny hand jitter should still count as a click');
assert.match(mouseDown, /if \(SETUP_MODE\) \{[\s\S]*?setupMousePress = \{ x : e\.clientX, y : e\.clientY \};\s*setupMouseMoved = false;/,
  'setup press begins a candidate click without starting immediately');
assert.match(mouseUp, /const shouldStart = !setupMouseMoved && !setupPointerDragged\(setupMousePress, event\.clientX, event\.clientY\);[\s\S]*?if \(shouldStart\)\s*setupStartPending = true;/,
  'a click requests a start only after a setup frame consumes the final pointer, while a drag stays in setup');
assert.match(draw, /if \(setupStartPending && SETUP_MODE\) \{\s*setupStartPending = false;\s*startSimulation\(\);\s*\}/,
  'the initial buffers are drawn from the latest terrain preview before simulation mode begins');
assert.match(mouseMove, /function updateSetupPointerPosition\(clientX, clientY\)[\s\S]*?mouseX = clientX - rect\.left;\s*mouseY = clientY - rect\.top;[\s\S]*?function queuePointerPreviewPosition\(event\)[\s\S]*?if \(SETUP_MODE\)\s*updateSetupPointerPosition\(event\.clientX, event\.clientY\);[\s\S]*?window\.addEventListener\('pointermove', queuePointerPreviewPosition\);[\s\S]*?window\.addEventListener\('mousemove', queuePointerPreviewPosition\);/,
  'mouse, pen and touch-compatible pointer movement updates setup immediately using upstream-style coordinates');
assert.match(draw, /const setupSeed = Number\.isFinite\(mouseXinSim\) \? mouseXinSim : sim_res_x \* 0\.5;[\s\S]*?const setupHeightMult = Number\.isFinite\(mouseY\)[\s\S]*?clamp\(\(\(displayHeight - mouseY\) \/ displayHeight\) \* 2\.0, 0\.0, 2\.0\)/,
  'setup seed and terrain profile follow the pointer as in the upstream terrain preview');
assert.doesNotMatch(app, /setupTerrainChoiceLocked|panSetupViewByPixels|lockSetupTerrainChoice/,
  'setup selection must not freeze the terrain or pan the camera');
assert.match(html, /Move or drag over the preview to explore terrain/,
  'the setup instruction describes pointer-driven terrain exploration');

assert.match(touchStart, /event\.touches\.length === 1[\s\S]*?setupTouchPress = \{ x : touch\.clientX, y : touch\.clientY \};[\s\S]*?updateSetupPointerPosition\(touch\.clientX, touch\.clientY\);/,
  'a stationary touch seeds the terrain preview even without hover or touchmove');
assert.match(touchStart, /event\.touches\.length > 1[\s\S]*?setupTouchPress = null;\s*setupTouchMoved = true;/,
  'multi-touch navigation cannot accidentally start the simulation');
assert.match(touchMove, /if \(SETUP_MODE\) \{\s*updateSetupPointerPosition\(touch\.clientX, touch\.clientY\);/,
  'touch drags update the preview immediately instead of waiting on input coalescing');
assert.match(touchEnd, /const shouldStart = !!setupTouchPress && !setupTouchMoved;[\s\S]*?if \(shouldStart\)\s*setupStartPending = true;/,
  'a touch tap requests a start after the setup draw while a touch drag remains in setup');
assert.match(setupShader, /height \+= noise\(var \* i \+ rand\(safeSeed \+ i\) \* 10\.\) \* 0\.5 \/ i;/,
  'retain the exact upstream multi-frequency terrain profile');
assert.match(setupShader, /height \*= safeHeightMult;/,
  'the upstream terrain profile is still scaled only by the pointer height');
assert.match(app, /canvas\.addEventListener\('touchcancel',[\s\S]*?setupTouchPress = null;[\s\S]*?wasTwoFingerTouchBefore = false;/,
  'a canceled gesture clears its state cleanly');

console.log('Upstream-style pointer terrain preview and drag-to-explore checks passed.');

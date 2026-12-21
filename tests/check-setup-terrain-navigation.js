const fs = require('fs');
const assert = require('assert');

const app = fs.readFileSync('app.js', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const draw = app.slice(app.indexOf('function draw(frameTimestamp)'));
const mouseDown = app.slice(app.indexOf('function mouseDownEvent(e)'), app.indexOf("window.addEventListener('mouseup'"));
const mouseUp = app.slice(app.indexOf("window.addEventListener('mouseup'"), app.indexOf('var wasTwoFingerTouchBefore'));
const mouseMoveStart = app.indexOf("window.addEventListener('mousemove'");
const mouseMove = app.slice(mouseMoveStart, app.indexOf("canvas.addEventListener('mousedown'", mouseMoveStart));
const touchStart = app.slice(app.indexOf("canvas.addEventListener('touchstart'"), app.indexOf("canvas.addEventListener('touchend'"));
const touchEnd = app.slice(app.indexOf("canvas.addEventListener('touchend'"), app.indexOf("canvas.addEventListener('touchcancel'"));
const touchMove = app.slice(app.indexOf("canvas.addEventListener('touchmove'"), app.indexOf('var lastBpressTime'));

assert.match(app, /const SETUP_DRAG_THRESHOLD_PX = 6;/, 'tiny hand jitter should still count as a click');
assert.match(mouseDown, /if \(SETUP_MODE\) \{[\s\S]*?setupMousePress = \{ x : e\.clientX, y : e\.clientY \};\s*setupMouseMoved = false;/,
  'setup press begins a candidate click without starting immediately');
assert.match(mouseUp, /const shouldStart = !setupMouseMoved && !setupPointerDragged\(setupMousePress, event\.clientX, event\.clientY\);[\s\S]*?if \(shouldStart\)\s*requestAnimationFrame\(\(\) => \{ if \(SETUP_MODE\) startSimulation\(\); \}\);/,
  'a click starts after the queued setup draw consumes its final position, while a drag keeps setup open');
assert.match(mouseMove, /pendingPointerClientX = event\.clientX;\s*pendingPointerClientY = event\.clientY;[\s\S]*?if \(SETUP_MODE && setupMousePress && setupPointerDragged[\s\S]*?setupMouseMoved = true;/,
  'the pointer continues to update terrain while dragging');
assert.match(draw, /const setupSeed = Number\.isFinite\(mouseXinSim\) \? mouseXinSim : sim_res_x \* 0\.5;[\s\S]*?const setupHeightMult = Number\.isFinite\(mouseY\)[\s\S]*?clamp\(\(\(displayHeight - mouseY\) \/ displayHeight\) \* 2\.0, 0\.0, 2\.0\)/,
  'setup seed and terrain profile follow the pointer as in the upstream terrain preview');
assert.doesNotMatch(app, /setupTerrainChoiceLocked|panSetupViewByPixels|lockSetupTerrainChoice/,
  'setup selection must not freeze the terrain or pan the camera');
assert.match(html, /Move or drag over the preview to explore terrain/,
  'the setup instruction describes pointer-driven terrain exploration');

assert.match(touchStart, /event\.touches\.length === 1[\s\S]*?setupTouchPress = \{ x : touch\.clientX, y : touch\.clientY \};[\s\S]*?pendingPointerClientX = touch\.clientX;\s*pendingPointerClientY = touch\.clientY;\s*pendingPointerForcesY = true;/,
  'one-finger touch begins a candidate tap and selects its position even without touchmove');
assert.match(touchStart, /event\.touches\.length > 1[\s\S]*?setupTouchPress = null;\s*setupTouchMoved = true;/,
  'multi-touch navigation cannot accidentally start the simulation');
assert.match(touchMove, /pendingPointerClientX = touch\.clientX;\s*pendingPointerClientY = touch\.clientY;\s*pendingPointerForcesY = true;[\s\S]*?if \(SETUP_MODE && setupTouchPress && setupPointerDragged\(setupTouchPress, touch\.clientX, touch\.clientY\)\)\s*setupTouchMoved = true;/,
  'touch drags update the preview through frame-coalesced pointer coordinates without camera panning');
assert.match(touchEnd, /const shouldStart = !!setupTouchPress && !setupTouchMoved;[\s\S]*?if \(shouldStart\)\s*requestAnimationFrame\(\(\) => \{ if \(SETUP_MODE\) startSimulation\(\); \}\);/,
  'a touch tap starts after one setup draw but a touch drag remains in setup');
assert.match(app, /canvas\.addEventListener\('touchcancel',[\s\S]*?setupTouchPress = null;[\s\S]*?wasTwoFingerTouchBefore = false;/,
  'a canceled gesture clears its state cleanly');

console.log('Upstream-style pointer terrain preview and drag-to-explore checks passed.');

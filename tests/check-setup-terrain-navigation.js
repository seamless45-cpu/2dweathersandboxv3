const fs = require('fs');
const assert = require('assert');

const app = fs.readFileSync('app.js', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const draw = app.slice(app.indexOf('function draw(frameTimestamp)'));
const mouseDown = app.slice(app.indexOf('function mouseDownEvent(e)'), app.indexOf("window.addEventListener('mouseup'"));
const mouseUp = app.slice(app.indexOf("window.addEventListener('mouseup'"), app.indexOf('var wasTwoFingerTouchBefore'));
const touchStart = app.slice(app.indexOf("canvas.addEventListener('touchstart'"), app.indexOf("canvas.addEventListener('touchend'"));
const touchEnd = app.slice(app.indexOf("canvas.addEventListener('touchend'"), app.indexOf("canvas.addEventListener('touchcancel'"));
const touchMove = app.slice(app.indexOf("canvas.addEventListener('touchmove'"), app.indexOf('var lastBpressTime'));

assert.match(app, /const SETUP_DRAG_THRESHOLD_PX = 6;/, 'tiny hand jitter should still count as a click');
assert.match(mouseDown, /if \(SETUP_MODE\) \{\s*\/\/[\s\S]*?setupMousePress = \{ x : e\.clientX, y : e\.clientY \};\s*setupMouseMoved = false;/,
  'setup mousedown should begin a candidate tap, not leave setup immediately');
assert.doesNotMatch(mouseDown, /if \(SETUP_MODE\) \{\s*startSimulation\(\);/,
  'mousedown must not start the sim before a terrain-preview drag can happen');
assert.match(mouseUp, /const shouldStart = !setupMouseMoved && !setupPointerDragged\(setupMousePress, event\.clientX, event\.clientY\);[\s\S]*?if \(shouldStart\)\s*startSimulation\(\);/,
  'a mouse click starts the sim, while a drag leaves setup preview active');
assert.match(app, /if \(SETUP_MODE && setupMousePress && setupPointerDragged\(setupMousePress, event\.clientX, event\.clientY\)\) \{[\s\S]*?lockSetupTerrainChoice\(setupMousePress\.x, setupMousePress\.y\);[\s\S]*?middleMousePressed = true;/,
  'a mouse drag locks the chosen terrain and starts panning the preview');
assert.match(draw, /const setupSeed = setupTerrainChoiceLocked \? setupTerrainSeed[\s\S]*?const setupHeightMult = setupTerrainChoiceLocked \? setupTerrainHeightMult/,
  'the seed and terrain profile stay fixed while panning around the selected world');
assert.match(app, /function panSetupViewByPixels\(deltaX, deltaY\)[\s\S]*?cam\.changeViewXpos\(\(deltaX \/ cam\.curZoom \/ displayWidth\) \* 2\.0\);[\s\S]*?cam\.changeViewYpos\(-\(deltaY \/ cam\.curZoom \/ displayWidth\) \* 2\.0\);/,
  'setup panning uses the same zoom-corrected camera scale as simulation panning');
assert.match(app, /if \(middleMousePressed\) \{[\s\S]*?cam\.changeViewXpos\(\(\(mouseX - prevMouseX\) \/ cam\.curZoom \/ displayWidth\) \* 2\.0\);/,
  'mouse drag deltas are consumed by the existing camera pan path');
assert.match(html, /Move the pointer to preview terrain, then drag the screen to pan around it/,
  'the setup UI explains preview selection versus panning');

assert.match(touchStart, /event\.touches\.length === 1[\s\S]*?setupTouchPress = \{ x : touch\.clientX, y : touch\.clientY \};/,
  'one-finger touch begins a candidate tap');
assert.match(touchStart, /event\.touches\.length > 1[\s\S]*?setupTouchPress = null;\s*setupTouchLast = null;\s*setupTouchMoved = true;/,
  'multi-touch navigation cannot accidentally start the simulation');
assert.match(touchMove, /if \(SETUP_MODE && setupTouchPress && setupPointerDragged\(setupTouchPress, touch\.clientX, touch\.clientY\)\) \{[\s\S]*?lockSetupTerrainChoice\(setupTouchPress\.x, setupTouchPress\.y\);[\s\S]*?panSetupViewByPixels\(touch\.clientX - setupTouchLast\.x, touch\.clientY - setupTouchLast\.y\);/,
  'a touch drag locks the selected terrain and pans it under the finger');
assert.match(touchEnd, /const shouldStart = !!setupTouchPress && !setupTouchMoved;[\s\S]*?if \(shouldStart\)\s*startSimulation\(\);/,
  'a touch tap starts the sim but a touch drag does not');
assert.match(app, /canvas\.addEventListener\('touchcancel',[\s\S]*?setupTouchPress = null;[\s\S]*?wasTwoFingerTouchBefore = false;/,
  'a canceled gesture clears its state cleanly');

console.log('Setup terrain drag-to-select-and-pan and tap-to-start checks passed.');

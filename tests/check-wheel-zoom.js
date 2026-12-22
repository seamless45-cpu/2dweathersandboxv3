// The wheel handler must not lose scroll input when frames are slow: the browser then delivers
// wheel events late, back-to-back and merged, with several notches in one deltaY.
const fs = require('fs');
const assert = require('assert');

const source = fs.readFileSync('app.js', 'utf8');
const head = "window.addEventListener('wheel', function(event) {";
const start = source.indexOf(head);
assert(start >= 0, 'wheel handler missing');
const body = source.slice(start + head.length, source.indexOf('}, {passive : false});', start));

function makeHandler() {
  const steps = [];
  const canvas = {};
  const cam = { zoomAtMousePos: d => steps.push(d) };
  const scope = { lastWheel: undefined };
  const run = new Function('event', 'canvas', 'cam', 'guiControls', 'bPressed', 'Element', 'scope',
    'with (scope) {' + body + '}');
  return { steps, wheel: (deltaY, timeStamp, deltaMode = 0) =>
    run({ target: canvas, deltaY, deltaMode, timeStamp, preventDefault() {} }, canvas, cam, {}, false, class {}, scope) };
}

let h = makeHandler();
for (let i = 1; i <= 5; i++) h.wheel(-100, i * 120);
assert.strictEqual(h.steps.length, 5, 'five separate notches zoom five steps');
assert(h.steps.every(d => d === 0.1), 'scrolling up zooms in');

h = makeHandler(); // what Chrome delivers for the same five notches while a frame is busy
h.wheel(-100, 1000); h.wheel(-200, 1240); h.wheel(-200, 1480);
assert.strictEqual(h.steps.length, 5, 'merged notches are all applied, however fast the events are handled');

h = makeHandler();
for (let i = 0; i < 6; i++) h.wheel(4, 1000 + i * 8);
assert.strictEqual(h.steps.length, 2, 'a touchpad stream is still limited to one step per 20 ms');
assert(h.steps.every(d => d === -0.1), 'scrolling down zooms out');

h = makeHandler();
h.wheel(-3, 100, 1); h.wheel(-9, 200, 1); h.wheel(-125, 300); h.wheel(-5000, 400);
assert.strictEqual(h.steps.length, 1 + 3 + 1 + 8, 'line mode, a scaled notch and the cap');

assert(!/new Date|Date\.now|performance\.now/.test(body), 'the rate limit uses event times only');
console.log('PASS wheel zoom keeps every notch when frames are slow');

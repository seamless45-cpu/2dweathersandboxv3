// Camera reset/framing regression checks.
//
// Executes the real Camera class from app.js with a small VM context. The
// realistic display vertex transform uses a 45x mesh with texel-centering
// adjustment. The simulation's bottom/top edges are consequently at vertex
// Y=-1/45 and Y=+1/45; multiplying by the mesh height gives the usual -1/+1.
// A centered reset must put that simulation bottom edge at NDC -1, while
// retaining the upstream full-width zoom except when a wide/short viewport
// needs to fit height.

'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const app = fs.readFileSync('app.js', 'utf8');
const classStart = app.indexOf('  class Camera\n');
const classEnd = app.indexOf('\n  cam = new Camera();', classStart);
assert(classStart >= 0 && classEnd > classStart, 'Camera class must be present');

const context = {
  sim_res_x: 1000,
  sim_res_y: 150,
  sim_aspect: 1000 / 150,
  canvas_aspect: 1000 / 700,
  clamp: (value, min, max) => Math.min(Math.max(value, min), max),
  mod: (value, divisor) => ((value % divisor) + divisor) % divisor,
  guiControls: {sound: false},
  soundSystem: null
};
vm.createContext(context);
vm.runInContext(app.slice(classStart, classEnd) + '\nthis.Camera = Camera;', context);

function centeredCamera(width, height) {
  context.canvas_aspect = width / height;
  const camera = new context.Camera();
  camera.center();
  return camera;
}

function simulationEdgeNdc(camera, normalizedY) {
  const displayYmult = 45;
  const vertexY = (2 * normalizedY - 1) / displayYmult;
  const displayY = vertexY * displayYmult;
  return (displayY + camera.curYpos * context.sim_aspect) *
    camera.curZoom * context.canvas_aspect / context.sim_aspect;
}

function close(actual, expected, message) {
  assert(Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, got ${actual}`);
}

for (const [width, height] of [[1000, 700], [2000, 1000], [390, 844], [3440, 400]]) {
  const camera = centeredCamera(width, height);
  close(camera.curXpos, 0, `${width}x${height} x center`);
  close(camera.tarXpos, 0, `${width}x${height} target x center`);
  close(camera.curYpos, camera.tarYpos, `${width}x${height} current/target Y`);
  close(camera.curZoom, camera.tarZoom, `${width}x${height} current/target zoom`);
  close(simulationEdgeNdc(camera, 0), -1, `${width}x${height} simulation bottom`);
}

const landscape = centeredCamera(1000, 700);
close(landscape.curZoom, 1.0001, 'ordinary landscape keeps the upstream full-width zoom');

const wide = centeredCamera(3440, 400);
close(wide.curZoom, context.sim_aspect / (3440 / 400), 'wide/short viewport zooms out to fit height');
close(simulationEdgeNdc(wide, 1), 1, 'wide/short viewport simulation top');

console.log('Camera framing regression checks passed.');

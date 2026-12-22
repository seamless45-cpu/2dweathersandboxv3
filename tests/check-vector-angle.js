'use strict';
// Vec2D.angle() is read as the slope of a vector whichever way it points along x.
// Built on atan2 it was off by half a turn for x > 0: tail and main-gear torques
// flipped (the plane pitched up until it flipped over), thunder and jet noise
// panned hard to the wrong side, and the autoland saw a runway below as ~177 deg.
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');

function block(opening) {
  const start = app.indexOf(opening);
  assert(start >= 0, opening + ' not found');
  let depth = 0;
  for (let i = app.indexOf('{', start); i < app.length; i++) {
    if (app[i] === '{') depth++;
    else if (app[i] === '}' && --depth === 0) return app.slice(start, i + 1);
  }
  throw new Error('unbalanced braces after ' + opening);
}
const { Vec2D, PhysicsObject } = new Function('dt', 'mod', 'sim_res_x', 'cellHeight',
  block('class Vec2D') + block('class PhysicsObject') + 'return {Vec2D, PhysicsObject};')(
  1 / 60, (a, b) => ((a % b) + b) % b, 300, 40);

// Positive aVel is nose up. The nose points to -x, so x > 0 is behind the centre of mass.
function spin(force, at, pitch = 0) {
  const body = new PhysicsObject(1, 1);
  body.applyForce(new Vec2D(...force), new Vec2D(...at).rotate(pitch));
  return body.aVel;
}
for (const pitch of [-0.4, 0, 0.4]) {
  assert(spin([0, -100], [35, 0], pitch) > 0, 'a down-force on the tail raises the nose');
  assert(spin([0, 100], [35, 0], pitch) < 0, 'an up-force on the tail lowers the nose');
}
assert(spin([0, 100], [1, 0]) < 0, 'the main gear, behind the centre of mass, lowers the nose');
assert(spin([0, -100], [-36, 0]) > 0, 'the front gear force (applied downwards) raises the nose');

// Stereo pan, as computed for thunder and for the jet engine: x is the camera distance.
const pan = offset => -new Vec2D(1000, offset).angle() / (Math.PI / 2);
assert(pan(10) > 0 && pan(10) < 0.1, 'a source just right of the camera pans slightly right, got ' + pan(10));
assert(pan(-10) < 0 && pan(-10) > -0.1, 'a source just left of the camera pans slightly left, got ' + pan(-10));

// Autoland: the runway lies ahead (distance >= 0) and below, a negative glideslope.
const slope = new Vec2D(3000, 157).angle() * 180 / Math.PI;
assert(slope < 0 && slope > -5, 'a runway below reads as a small negative slope, got ' + slope);

// A stationary plane: autoland takes the angle of its zero velocity, and NaN would
// stick in the glideslope PID. Negative zeros appear once forces have cancelled.
for (const [x, y] of [[0, 0], [-0, 0], [0, -0], [-0, -0]])
  assert.strictEqual(new Vec2D(x, y).angle(), 0, 'a zero vector has no slope');

// The airflow alone needs the full circle: with a tailwind it comes from behind.
assert(app.includes('this.#relVelAngle = Math.atan2(relVel.y, -relVel.x);'), 'relative airflow uses atan2');

console.log('PASS: torque, stereo pan and glideslope signs from Vec2D.angle()');

'use strict';
// Weather stations read the simulation textures into persistent pack buffers.
// The buffers are sized in one order and filled in another, so each read has to
// use the buffer that belongs to its array. When it used the read position
// instead, light, overhead-cloud and wall data ended up in the wrong arrays.
// The rain gauge is an RGBA float (or RGBA fixed-point) texture, which WebGL2
// only lets you read back as RGBA.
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
const source = ['function resetStationReadbackPool()', 'function acquireStationSlot(index, ArrayCtor, length)',
                'function abortStationBatch(batch)', 'function tryEnqueueWeatherStationReadback(geometry)',
                'function pollWeatherStationReadback()'].map(block).join('\n');

const errors = [];
let bound = null, framebuffer = null, attachment = null;
const gl = {
  PIXEL_PACK_BUFFER : 'pack', STREAM_READ : 'read', FRAMEBUFFER : 'fb', FLOAT : 4, SHORT : 2, BYTE : 1,
  RGBA : 4, RGBA_INTEGER : 4, RED : 1, COLOR_ATTACHMENT0 : 0, COLOR_ATTACHMENT1 : 1, COLOR_ATTACHMENT2 : 2,
  SYNC_GPU_COMMANDS_COMPLETE : 'sync', ALREADY_SIGNALED : 'signaled', CONDITION_SATISFIED : 'satisfied',
  WAIT_FAILED : 'failed',
  createBuffer : () => ({ size : 0, contents : null }),
  deleteBuffer() {},
  bindBuffer(_, buffer) { bound = buffer; },
  bufferData(_, size) { bound.size = size; },
  bindFramebuffer(_, fb) { framebuffer = fb; },
  readBuffer(att) { attachment = att; },
  readPixels(x, y, w, h, format, type) {
    // format and type stand in for their channel count and bytes per channel
    if (format === gl.RED) return errors.push('RED read of a float colour buffer');
    if (w * h * format * type > bound.size) return errors.push(`pack buffer too small for ${framebuffer}:${attachment}`);
    bound.contents = `${framebuffer}:${attachment} ${x},${y} ${w}x${h}`;
  },
  getBufferSubData(_, offset, array) { array.contents = bound.contents; },
  fenceSync : () => ({}),
  clientWaitSync : () => 'signaled',
  deleteSync() {},
};

const sample = new Function('gl', `
  const sim_res_y = 50;
  const frameBuff_0 = 'fluid', lightFrameBuff_0 = 'light', wallFrameBuff = 'wall', precipitationFeedbackFrameBuff = 'precip';
  const fixedPointPrecipitationFeedback = false, compactPrecipitationFeedback = false, precipitationFixed = null;
  let stationReadbackPool = null, harvested = null;
  const weatherStationReadback = { batch : null, syncCapable : true };
  const clearRainGaugeAccumulation = () => {};
  const processWeatherStationSample = batch => { harvested = batch; };
  ${source}
  return geometry => {
    if (!tryEnqueueWeatherStationReadback(geometry)) throw new Error('the sample was not queued');
    pollWeatherStationReadback();
    return harvested;
  };
`)(gl);

// Two different sizes, so the second sample reuses buffers from the first.
for (const [xStart, width, cloudWidth] of [[10, 5, 20], [3, 12, 40]]) {
  const got = sample({ xStart, yStart : 0, width, height : 3, cloudXStart : 0, cloudWidth,
                       rainRegions : [{ xStart : 8, xEnd : 14, yStart : 0, yEnd : 4 }] });
  assert.deepStrictEqual(errors, []);
  const station = `${xStart},0 ${width}x3`, cloud = `0,0 ${cloudWidth}x50`;
  assert.strictEqual(got.baseData.contents, 'fluid:0 ' + station);
  assert.strictEqual(got.waterData.contents, 'fluid:1 ' + station);
  assert.strictEqual(got.lightData.contents, 'light:0 ' + station);
  assert.strictEqual(got.cloudWaterData.contents, 'fluid:1 ' + cloud);
  assert.strictEqual(got.cloudWallData.contents, 'wall:2 ' + cloud);
  assert.strictEqual(got.rainRegions[0].data.contents, 'precip:2 8,0 7x5');
  assert.strictEqual(got.rainRegions[0].data.length, 7 * 5 * 4, 'the gauge is read as RGBA');
}

console.log('Weather station readback checks passed');

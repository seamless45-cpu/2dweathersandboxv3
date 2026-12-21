/*
 * Inflate saved simulations away from the UI thread. pako is already part of
 * the offline app shell; the worker does not need a separate payload bundle.
 */
'use strict';

try {
  importScripts('../libraries/pako.min.js');
} catch (error) {
  self.postMessage({error: error && error.message ? error.message : String(error)});
}

function summarizeWorldWalls(data)
{
  if (data.byteLength < 4)
    return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const width = view.getUint16(0, true);
  const height = view.getUint16(2, true);
  const cells = width * height;
  const wallOffset = 4 + cells * 32; // four floats per cell for base and water
  const wallBytes = cells * 4;
  if (!Number.isSafeInteger(wallBytes) || wallOffset + wallBytes > data.byteLength)
    return null;

  const wall = new Int8Array(data.buffer, data.byteOffset + wallOffset, wallBytes);
  let hasFireOrBuiltWalls = false;
  let hasUrbanIndusWalls = false;
  let hasRunwayWalls = false;
  for (let k = 0; k < wall.length; k += 4) {
    if (wall[k + 1] !== 0)
      continue;
    const type = wall[k];
    if (type === 3) {
      hasFireOrBuiltWalls = true;
    } else if (type === 4 || type === 6) {
      hasFireOrBuiltWalls = true;
      hasUrbanIndusWalls = true;
    } else if (type === 5) {
      hasFireOrBuiltWalls = true;
      hasRunwayWalls = true;
    }
    if (hasFireOrBuiltWalls && hasUrbanIndusWalls && hasRunwayWalls)
      break;
  }
  return {hasFireOrBuiltWalls, hasUrbanIndusWalls, hasRunwayWalls};
}

self.onmessage = event => {
  try {
    if (!self.pako || typeof self.pako.inflate !== 'function')
      throw new Error('The decompression library is unavailable in the worker.');
    const inflated = self.pako.inflate(new Uint8Array(event.data));
    const wallFlags = summarizeWorldWalls(inflated);
    const output = inflated.byteOffset === 0 && inflated.byteLength === inflated.buffer.byteLength
      ? inflated.buffer : inflated.slice().buffer;
    self.postMessage({buffer: output, wallFlags}, [output]);
  } catch (error) {
    self.postMessage({error: error && error.message ? error.message : String(error)});
  }
};

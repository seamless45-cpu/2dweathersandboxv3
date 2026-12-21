'use strict';
// Save-file inflation moves off the UI thread where supported, and large
// decoded arrays are views into one transferred buffer instead of copies.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const app = fs.readFileSync('app.js', 'utf8');
const worker = fs.readFileSync('workers/inflateSaveFile.worker.js', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');

assert.match(app, /await inflateSaveData\(compressedData\)/,
  'save loading must await the worker-capable inflater');
assert.match(app, /new Worker\(new URL\('\.\/workers\/inflateSaveFile\.worker\.js\?/,
  'save loading must use the dedicated inflater worker');
assert.match(app, /await new Promise\(resolve => requestAnimationFrame\(resolve\)\);\s*\n\s*const inflatedSave = await inflateSaveData/,
  'the loading state must get a paint before decompression begins');
assert.match(worker, /importScripts\('\.\.\/libraries\/pako\.min\.js'\)/,
  'the worker must use the app-shell pako asset');
assert.match(worker, /postMessage\(\{buffer: output, wallFlags\}, \[output\]\)/,
  'the decompressed buffer and wall summary must be transferred back');
assert.match(app, /mainScript\(baseTexture, waterTexture, wallTexture, precipitation\.slice\(\), inflatedSave\.wallFlags\)/,
  'only the retained precipitation seed may be copied away from the shared inflate buffer');
assert.match(app, /if \(initialWorldFlags\) \{\s*hasFireOrBuiltWalls = initialWorldFlags\.hasFireOrBuiltWalls;/,
  'saved wall summaries must bypass the main-thread full-array scan');
assert.match(sw, /'\.\/workers\/inflateSaveFile\.worker\.js'/,
  'the worker must be included in the offline app shell');
assert.match(app, /new ArrayType\(data\.buffer, byteOffset, count\)/,
  'save fields must be views into the inflated buffer');
assert.doesNotMatch(app, /new ArrayType\(data\.slice\(offset, offset \+ byteLength\)\.buffer\)/,
  'save fields must not be copied one by one');

const helper = app.match(/function createSaveDataArrayView\([\s\S]*?\n\}/);
assert(helper, 'the bounded typed-array view helper must exist');
const context = {Number, Error, Float32Array, Int8Array, Uint16Array};
vm.createContext(context);
vm.runInContext(helper[0] + '\nthis.createSaveDataArrayView = createSaveDataArrayView;', context);
const backing = new Uint8Array(4 + 3 * Float32Array.BYTES_PER_ELEMENT + 8);
const data = backing.subarray(4, backing.length - 2);
const values = context.createSaveDataArrayView(data, 4, Float32Array, 3, 'sample');
assert.strictEqual(values.buffer, data.buffer, 'typed array should share the inflated save buffer');
assert.strictEqual(values.byteOffset, data.byteOffset + 4, 'typed array should begin at the requested byte');
assert.strictEqual(values.length, 3);
assert.throws(() => context.createSaveDataArrayView(data, data.byteLength, Float32Array, 1, 'truncated'), /incomplete or invalid/);
assert.throws(() => context.createSaveDataArrayView(data, 1, Float32Array, 1, 'misaligned'), /misaligned/);

const wallMessages = [];
const saveBytes = new Uint8Array(4 + 3 * 32 + 3 * 4);
const saveHeader = new DataView(saveBytes.buffer);
saveHeader.setUint16(0, 3, true);
saveHeader.setUint16(2, 1, true);
const walls = new Int8Array(saveBytes.buffer, 4 + 3 * 32, 3 * 4);
walls[0] = 4; walls[1] = 0; // urban/industrial wall
walls[4] = 5; walls[5] = 0; // runway
walls[8] = 3; walls[9] = 1; // buried fire wall is ignored
const workerContext = {
  self: {postMessage: message => wallMessages.push(message)},
  importScripts() {},
  Uint8Array, Int8Array, DataView, ArrayBuffer, Number, Error, String,
};
vm.createContext(workerContext);
vm.runInContext(worker, workerContext);
workerContext.self.pako = {inflate: () => saveBytes};
workerContext.self.onmessage({data: new ArrayBuffer(0)});
assert.deepStrictEqual(JSON.parse(JSON.stringify(wallMessages[0].wallFlags)), {
  hasFireOrBuiltWalls: true, hasUrbanIndusWalls: true, hasRunwayWalls: true,
}, 'worker derives the existing bloom/world flags while decoding');

console.log('Save-file loading uses worker inflation, wall summaries and zero-copy typed-array views.');

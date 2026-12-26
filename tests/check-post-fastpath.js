'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const app = fs.readFileSync('app.js', 'utf8');
const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
const mainStart = post.indexOf('void main()');
assert(mainStart >= 0, 'the full post main must exist');

// Execute the actual source generator rather than checking only for a string.
const functionStart = app.indexOf('  function makePostProcessingFastSource(source)');
const functionEnd = app.indexOf('\n  const postProcessingFastProgram', functionStart);
assert(functionStart >= 0 && functionEnd > functionStart, 'fast-source generator is missing');
const context = {};
vm.createContext(context);
vm.runInContext(app.slice(functionStart, functionEnd) +
  '\nthis.makeFast = makePostProcessingFastSource;', context);
const fast = context.makeFast(post);
assert.strictEqual(fast.slice(0, mainStart), post.slice(0, mainStart),
  'the fast path must share all source-mapping functions verbatim');
const fastMain = fast.slice(fast.indexOf('void main()'));
assert.match(fastMain, /vec3 outputCol = mappedColor\(texCoord\);/);
assert.strictEqual((fastMain.match(/mappedColor\(/g) || []).length, 1,
  'the fast main must evaluate the mapped scene once');
assert.doesNotMatch(fastMain, /if\s*\(/, 'the fast main must not evaluate optional effect branches');

assert.match(app, /const fullPostProcessingProgram = createProgram\(postProcessingVertexShader, postProcessingShader\);/);
assert.match(app, /let postProcessingProgram = fullPostProcessingProgram;/);
assert.match(app, /const postProcessingFastProgram = compileFragmentVariant\(/);
assert.match(app, /initPostProcessingProgram\(postProcessingFastProgram\);/);

const selectionStart = app.indexOf('const useFastPostProcessing');
const selectionEnd = app.indexOf('gl.useProgram(postProcessingProgram);', selectionStart);
assert(selectionStart >= 0 && selectionEnd > selectionStart, 'post program selection is missing');
const selection = app.slice(selectionStart, selectionEnd);
for (const guard of ['!zoomSupersampleActive', '!guiControls.temporalAAEnabled',
                     '!guiControls.fxaaEnabled', '!motionBlurConsuming'])
  assert(selection.includes(guard), 'fast path must be disabled by ' + guard);
assert.match(selection, /postProcessingProgram = useFastPostProcessing \? postProcessingFastProgram : fullPostProcessingProgram;/);

const postDrawStart = app.indexOf('const targetPostExposure');
const postDrawEnd = app.indexOf("gpuProfiler.end('post');", postDrawStart);
assert(postDrawStart >= 0 && postDrawEnd > postDrawStart, 'post draw region is missing');
const postDraw = app.slice(postDrawStart, postDrawEnd);
assert.doesNotMatch(postDraw, /compileShader|compileFragmentVariant|startFragmentVariant|createProgram\(/,
  'the frame must not compile or link a post program');

console.log('Post fast path shares source mapping, evaluates once, and falls back for every optional main effect');

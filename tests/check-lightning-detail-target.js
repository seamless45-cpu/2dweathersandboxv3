'use strict';
// Lightning-only detail target lifecycle and composite contracts.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const app = fs.readFileSync('app.js', 'utf8');

const selectorStart = app.indexOf('let lightningDetailFBO = null;');
const selectorEnd = app.indexOf('\n// Query a sim_res_x x 1 GPU predicate', selectorStart);
const coverageStart = app.indexOf('function ensureLightningDetailCoverageTarget');
const coverageEnd = app.indexOf('\n// A low-resolution scalar field', coverageStart);
assert(selectorStart >= 0 && selectorEnd > selectorStart && coverageStart >= 0 && coverageEnd > coverageStart);
const source = app.slice(selectorStart, selectorEnd) + '\n' + app.slice(coverageStart, coverageEnd);

let made = 0, disposed = 0, complete = true, maxSize = 4096;
const attachments = [], images = [];
class FakeFBO {
  constructor(width, height) {
    made++; this.width = width; this.height = height; this.frameBuffer = {};
  }
  dispose() { disposed++; if (this.lightningCoverageTexture) this.lightningCoverageTexture.deleted = true; }
}
const gl = {
  MAX_TEXTURE_SIZE: 1, FRAMEBUFFER: 2, FRAMEBUFFER_COMPLETE: 3,
  RGBA16F: 4, RGBA: 5, HALF_FLOAT: 6, LINEAR: 7, RG16F: 8, RG: 9,
  TEXTURE0: 10, TEXTURE_2D: 11, TEXTURE_MIN_FILTER: 12, TEXTURE_MAG_FILTER: 13,
  TEXTURE_WRAP_S: 14, TEXTURE_WRAP_T: 15, CLAMP_TO_EDGE: 16, COLOR_ATTACHMENT3: 17,
  getParameter: () => maxSize,
  bindFramebuffer: () => {}, checkFramebufferStatus: () => complete ? 3 : 9,
  createTexture: () => ({}), activeTexture: () => {}, bindTexture: () => {},
  texParameteri: () => {}, deleteTexture: texture => { texture.deleted = true; },
  texImage2D: (...args) => images.push(args),
  framebufferTexture2D: (...args) => attachments.push(args)
};
const canvas = {width: 400, height: 300};
const context = {FBO: FakeFBO, gl, canvas, console: {warn: () => {}}};
vm.createContext(context);
vm.runInContext(source, context);

assert.strictEqual(context.selectLightningDetailFBO(false, true), null);
assert.strictEqual(context.selectLightningDetailFBO(true, false), null);
assert.strictEqual(made, 0, 'disabled or unavailable bounds must not allocate');
const first = context.selectLightningDetailFBO(true, true);
assert(first && first.width === 400 && first.height === 300, 'detail target follows the scene resolution without supersampling');
assert.strictEqual(made, 1);
assert.strictEqual(context.selectLightningDetailFBO(true, true), first);
assert.strictEqual(made, 1, 'cached target is reused');
assert(attachments.some(args => args[1] === gl.COLOR_ATTACHMENT3), 'coverage uses attachment 3');
assert(images.some(args => args[2] === gl.RG16F), 'coverage is RG16F, not a second scene plane');
assert.strictEqual(context.selectLightningDetailFBO(false, true), null);
assert.strictEqual(context.selectLightningDetailFBO(true, true), first, 'quiet frames retain the cache');

canvas.width = 500;
const resized = context.selectLightningDetailFBO(true, true);
assert(resized && resized.width === 500 && resized.height === 300);
assert.strictEqual(disposed, 1, 'resize disposes the old detail target');
assert.strictEqual(made, 2);

complete = false;
canvas.width = 400;
assert.strictEqual(context.selectLightningDetailFBO(true, true), null);
assert.strictEqual(made, 3);
assert.strictEqual(context.selectLightningDetailFBO(true, true), null);
assert.strictEqual(made, 3, 'failed size is not reallocated every frame');
complete = true;
canvas.width = 450;
assert(context.selectLightningDetailFBO(true, true), 'a new size can retry after failure');
assert.strictEqual(made, 4);

maxSize = 100;
canvas.width = 500;
assert.strictEqual(context.selectLightningDetailFBO(true, true), null);
assert.strictEqual(made, 4, 'texture-size limit falls back without allocation');
maxSize = 10000;
canvas.width = 3000; canvas.height = 3000;
assert.strictEqual(context.selectLightningDetailFBO(true, true), null);
assert.strictEqual(made, 4, 'memory cap falls back without allocation');

// A low HDR scene shrinks the detail pass too; a zoom supersample never makes
// it larger than the canvas. These are the two costs that used to ignore HDR.
canvas.width = 400; canvas.height = 300;
const lowResolution = context.selectLightningDetailFBO(true, true, {width: 100, height: 75});
assert(lowResolution && lowResolution.width === 100 && lowResolution.height === 75,
  'HDR 25% must also reduce lightning-detail fill');
const canvasCapped = context.selectLightningDetailFBO(true, true, {width: 800, height: 600});
assert(canvasCapped && canvasCapped.width === 400 && canvasCapped.height === 300,
  'detail resolution is capped at canvas size');
assert.strictEqual(made, 6);

const display = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const vertex = fs.readFileSync('shaders/vertex/realDispShader.vert', 'utf8');
const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
assert.match(display, /if \(lightningDetailOnly\)/);
assert.match(display, /lightningDetailBoundsTex/);
assert.match(display, /vec3 detailChannel = softHdrClamp\(min\(lightningEmission, emittedLight\)\)/);
assert.match(display, /lightningSceneDetailEnabled/);
assert.match(display, /lightningDetailSceneEligible/);
assert.match(display, /lightningDetailSceneEligible\(\) &&\s*lightningDetailBoundsContain\(/,
  'the ordinary scene may skip only pixels covered by the detail draw');
assert.match(display, /texCoord\.x >= 0\.0 && texCoord\.x < 1\.0/,
  'detail ownership must not replicate into wrapped tiles');
assert.match(vertex, /if \(lightningDetailOnly\)/);
assert.match(vertex, /texelFetch\(lightningDetailBoundsTex/);
assert.match(post, /uniform bool lightningDetailEnabled/);
assert.match(post, /texture\(lightningDetailCoverageTex, uv\)/);
assert.match(post, /detailChannel \/ detailCoverage/);
assert.match(app, /selectLightningDetailFBO\(true, true, hdrFBO\)/,
  'the quiet-frame cache must follow the ordinary HDR target used for strikes');
assert.match(app, /selectLightningDetailFBO\(true, lightningDetailBoundsReady, hdrFBO\)/,
  'the strike pass must use the same HDR-following target, not a temporary zoom target');
assert.doesNotMatch(app, /LIGHTNING_DETAIL_SCALE\s*=\s*2/);
const bright = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8');
assert.match(bright, /uniform bool lightningDetailEnabled/);
assert.match(bright, /lightning = detailChannel/);
assert.doesNotMatch(app + display + vertex + post + bright, /lightningBloomParity/);
assert.doesNotMatch(bright, /if \(lightningDetailEnabled\)\s*\n\s*lightningDetailEnabled = 0/);
console.log('Lightning-only detail target lifecycle, bounds gate, composite and fallback checks passed');

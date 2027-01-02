// Focused regressions for the two initialization diagnostics reported on
// Android Chrome. These execute the real functions from app.js with a small
// fake GL implementation; they do not claim to reproduce a physical GPU.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');

function section(start, end) {
  const from = app.indexOf(start);
  assert(from >= 0, 'missing source section: ' + start);
  const to = app.indexOf(end, from);
  assert(to > from, 'missing source section end: ' + end);
  return app.slice(from, to);
}

const hdrSource = section('function createHdrFBO()', '// A transient 2x HDR target');
const diagnosticSource = section('const SHADER_SOURCE_NAMES', '/*\n * The build this page was booted with');
const programSource = section('  function createPostProcessingCompatibilityProgram(', '  async function loadSourceFile');

function hdrHarness(options = {}) {
  const gl = {
    MAX_TEXTURE_SIZE : 1,
    RGBA16F : 2,
    RGBA8 : 3,
    RGBA : 4,
    HALF_FLOAT : 5,
    UNSIGNED_BYTE : 6,
    LINEAR : 7,
    FRAMEBUFFER : 8,
    FRAMEBUFFER_COMPLETE : 9,
    getParameter() { return 16384; },
    bindFramebuffer() {},
    checkFramebufferStatus() {
      const candidate = this.currentCandidate;
      if (!candidate) return 0;
      if (options.rejectAll) return 0;
      if (options.rejectFloat && candidate.internalFormat === gl.RGBA16F) return 0;
      if (options.rejectNormalized && candidate.internalFormat === gl.RGBA8) return 0;
      return gl.FRAMEBUFFER_COMPLETE;
    }
  };
  const allocated = [];
  let coverageCalls = 0;
  let illuminationCalls = 0;
  class FBO {
    constructor(width, height, internalFormat) {
      if (options.throwFloat && internalFormat === gl.RGBA16F)
        throw new Error('simulated allocation exception');
      this.width = width;
      this.height = height;
      this.internalFormat = internalFormat;
      this.texture = {};
      this.frameBuffer = {};
      this.disposed = false;
      allocated.push(this);
      gl.currentCandidate = this;
    }
    dispose() { this.disposed = true; }
  }
  const oldTarget = options.oldTarget || null;
  const sandbox = {
    gl, FBO,
    canvas : {width : 1280, height : 720},
    guiControls : {hdrQuality : '100%', spatialUpscalingEnabled : false, bloomEnabled : true},
    RENDER_QUALITY_SCALES : {'100%' : 1},
    hdrRenderScale : 1,
    hdrFBO : oldTarget,
    ensureLightningCoverageTarget() { coverageCalls++; },
    ensureLightningIlluminationTarget() { illuminationCalls++; },
    console : {warn() {}}
  };
  vm.createContext(sandbox);
  vm.runInContext(hdrSource + '\nthis.createHdrFBO = createHdrFBO;', sandbox);
  return {
    sandbox, gl, allocated, oldTarget,
    get coverageCalls() { return coverageCalls; },
    get illuminationCalls() { return illuminationCalls; }
  };
}

function programHarness(infoLog, glError) {
  const gl = {
    LINK_STATUS : 1,
    COMPILE_STATUS : 2,
    FRAGMENT_SHADER : 3,
    createProgram() { return {shaders : []}; },
    createShader() { return {source : ''}; },
    shaderSource(shader, source) { shader.source = source; },
    compileShader() {},
    getShaderParameter() { return true; },
    getShaderInfoLog() { return ''; },
    attachShader(program, shader) { program.shaders.push(shader); },
    transformFeedbackVaryings() {},
    linkProgram(program) {
      program.fakeCompatibility = program.shaders.some(shader =>
        typeof shader.source === 'string' && shader.source.includes('// compatibility post-processing shader'));
    },
    getProgramParameter(program) { return program.fakeCompatibility === true; },
    getProgramInfoLog() { return infoLog; },
    getError() { return glError; },
    deleteProgram() {},
    deleteShader() {}
  };
  const sandbox = {gl, console : {warn() {}, error() {}}};
  vm.createContext(sandbox);
  vm.runInContext(diagnosticSource + '\n' + programSource + `
    this.rememberShader = (shader, name) => SHADER_SOURCE_NAMES.set(shader, name);
    this.createProgram = createProgram;
  `, sandbox);
  const vertex = {}, fragment = {};
  sandbox.rememberShader(vertex, 'shaders/vertex/simShader.vert');
  sandbox.rememberShader(fragment, 'shaders/fragment/velocityShader.frag');
  return {sandbox, vertex, fragment};
}

// Normal float allocation still prepares the optional HDR attachments.
{
  const h = hdrHarness();
  assert.strictEqual(h.sandbox.createHdrFBO(), true);
  assert.strictEqual(h.sandbox.hdrFBO.isNormalized, false);
  assert.strictEqual(h.coverageCalls, 1);
  assert.strictEqual(h.illuminationCalls, 1);
  console.log('OK   float HDR keeps its optional attachment setup');
}

// Every FP16 candidate can fail (including an exception), while a normalized
// candidate remains a usable emergency display target.
{
  const h = hdrHarness({rejectFloat : true, throwFloat : true});
  assert.strictEqual(h.sandbox.createHdrFBO(), true);
  assert.strictEqual(h.sandbox.hdrFBO.isNormalized, true);
  assert.strictEqual(h.sandbox.guiControls.bloomEnabled, false);
  assert.strictEqual(h.coverageCalls, 0);
  assert.strictEqual(h.illuminationCalls, 0);
  assert(h.allocated.filter(f => f.internalFormat === h.gl.RGBA16F).every(f => f.disposed));
  console.log('OK   float HDR rejection falls back without optional FP16 attachments');
}

// If normalized allocation is rejected too, the original useful error remains
// and every candidate is disposed rather than leaking a partial FBO.
{
  const h = hdrHarness({rejectAll : true});
  assert.throws(() => h.sandbox.createHdrFBO(), /cannot allocate the floating-point HDR target/);
  assert.strictEqual(h.sandbox.hdrFBO, null);
  assert(h.allocated.every(f => f.disposed));
  console.log('OK   total HDR rejection disposes candidates and reports the failure');
}

// A resize failure must not silently replace a working target with RGBA8.
{
  let disposed = false;
  const oldTarget = {dispose() { disposed = true; }};
  const h = hdrHarness({rejectFloat : true, oldTarget});
  assert.strictEqual(h.sandbox.createHdrFBO(), false);
  assert.strictEqual(h.sandbox.hdrFBO, oldTarget);
  assert.strictEqual(disposed, false);
  assert(h.allocated.every(f => f.internalFormat === h.gl.RGBA16F));
  console.log('OK   resize keeps the previous target instead of downgrading it');
}

// An empty driver log must still identify the shader pair and the GL error.
{
  const h = programHarness('', 0x0505);
  assert.throws(() => h.sandbox.createProgram(h.vertex, h.fragment), error => {
    assert.match(error.message, /simShader\.vert/);
    assert.match(error.message, /velocityShader\.frag/);
    assert.match(error.message, /empty driver info log/);
    assert.match(error.message, /0x0505/);
    return true;
  });
  console.log('OK   empty program-link log includes shader names and GL error');
}

// A driver-provided log is preserved rather than replaced by the fallback text.
{
  const h = programHarness('too many uniforms', 0);
  assert.throws(() => h.sandbox.createProgram(h.vertex, h.fragment), /too many uniforms/);
  console.log('OK   nonempty program-link log is preserved');
}

// The full post pass is the one program that can exceed a mobile driver's
// link budget. A small compatibility program must keep startup alive instead
// of turning the same empty driver log into another fatal initialization alert.
{
  const h = programHarness('', 0);
  const vertex = {}, fragment = {};
  h.sandbox.rememberShader(vertex, 'shaders/vertex/postProcessingShader.vert');
  h.sandbox.rememberShader(fragment, 'shaders/fragment/postProcessingShader.frag');
  const program = h.sandbox.createProgram(vertex, fragment);
  assert.strictEqual(program.__postProcessingCompatibility, true);
  console.log('OK   full post-processing link failure uses the compatibility program');
}

// The post vertex shader is shared by the full post pass, its compatibility
// fallback, bright-pass isolation and bloom blur. Keep its varying interface
// minimal: an unused-output layout has triggered empty-log link failures on
// mobile drivers, and the fallback must use the same compatible interface.
{
  const vertex = fs.readFileSync(path.join(ROOT, 'shaders/vertex/postProcessingShader.vert'), 'utf8');
  const compatibility = app.match(/const POST_PROCESSING_COMPATIBILITY_FRAGMENT_SOURCE = `([\s\S]*?)`;/);
  assert(compatibility, 'missing post-processing compatibility source');
  const fragments = [
    fs.readFileSync(path.join(ROOT, 'shaders/fragment/postProcessingShader.frag'), 'utf8'),
    compatibility[1],
    fs.readFileSync(path.join(ROOT, 'shaders/fragment/isolateBrightPartsShader.frag'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'shaders/fragment/bloomBlurShader.frag'), 'utf8')
  ];
  const names = (source, direction) => [...source.matchAll(
    new RegExp('^\\s*' + direction + '\\s+(?:(?:highp|mediump|lowp)\\s+)?vec2\\s+(\\w+)\\s*;', 'gm')
  )].map(match => match[1]);
  for (const source of [vertex, ...fragments])
    assert.match(source, /^(?:out|in) highp vec2 texCoord;/m,
      'post UV precision must match at both stages');
  const outputs = names(vertex, 'out');
  assert.deepStrictEqual(outputs, ['texCoord']);
  for (const fragment of fragments) {
    const inputs = names(fragment, 'in');
    assert(inputs.includes('texCoord'));
    assert(inputs.every(name => outputs.includes(name)),
      'fragment input has no matching post vertex output: ' + inputs.join(', '));
  }
  const bloom = fragments[3];
  assert.match(bloom, /uniform vec2 texelSize;/);
  for (const tap of [
    'finiteTap(texCoord - vec2(stepUv.x, 0.0))',
    'finiteTap(texCoord - vec2(0.0, stepUv.y))',
    'finiteTap(texCoord + vec2(stepUv.x, 0.0))',
    'finiteTap(texCoord + vec2(0.0, stepUv.y))'
  ])
    assert(bloom.includes(tap), 'bloom lost its neighbor tap: ' + tap);
  console.log('OK   post programs share one varying and bloom keeps four neighbor taps');
}

console.log('\nInitialization resilience checks passed');

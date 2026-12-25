// GPU regression for the optional lightning-only detail pass.
// Requires playwright-core and @sparticuz/chromium.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const {chromium} = require('playwright-core');

const ROOT = path.join(__dirname, '..');
function inlineIncludes(source, directory, seen = new Set()) {
  return source.replace(/#include\s+"([^"]+)"/g, (match, name) => {
    let file = path.resolve(directory, name);
    if (!fs.existsSync(file)) file = path.join(ROOT, 'shaders', name);
    if (seen.has(file)) return '';
    const next = new Set([...seen, file]);
    return inlineIncludes(fs.readFileSync(file, 'utf8').replace(/^#version.*$/mg, ''), path.dirname(file), next);
  });
}

(async () => {
  const scene = inlineIncludes(fs.readFileSync(path.join(ROOT, 'shaders/fragment/realisticDisplayShader.frag'), 'utf8'),
                               path.join(ROOT, 'shaders/fragment'))
    .replace('#version 300 es\n', '#version 300 es\n#define MERGE_WATER_AIR\n');
  const bounds = fs.readFileSync(path.join(ROOT, 'shaders/fragment/lightningDetailBoundsShader.frag'), 'utf8');
  const vertex = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform vec2 texelSize;
out vec2 texCoord;
out vec2 fragCoord;
out vec2 texCoordXmY0;
out vec2 texCoordXpY0;
out vec2 texCoordX0Yp;
out vec2 texCoordX0Ym;
out vec2 onScreenUV;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  texCoord = p;
  fragCoord = p * resolution;
  texCoordXmY0 = texCoord - vec2(texelSize.x, 0.0);
  texCoordXpY0 = texCoord + vec2(texelSize.x, 0.0);
  texCoordX0Yp = texCoord + vec2(0.0, texelSize.y);
  texCoordX0Ym = texCoord - vec2(0.0, texelSize.y);
  onScreenUV = p - 0.5;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
  const simVertex = `#version 300 es
precision highp float;
layout(location=0) in vec2 vertPosition;
layout(location=1) in vec2 vertTexCoord;
void main() { gl_Position = vec4(vertPosition, 0.0, 1.0); }`;

  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(({scene, bounds, vertex, simVertex}) => {
      const canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 32;
      const gl = canvas.getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('float framebuffer unavailable');
      const W = 8, H = 4, OW = 64, OH = 32;
      function compile(type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
        return shader;
      }
      function program(vs, fs) {
        const p = gl.createProgram();
        gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
        return p;
      }
      const p = program(vertex, scene);
      const inputs = new Map();
      function texture(unit, internal, format, type, w, h, data, mip = false) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
        if (mip) gl.generateMipmap(gl.TEXTURE_2D);
        inputs.set(unit, t);
        return t;
      }
      function bindInputs() {
        for (const [unit, t] of inputs) {
          gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
        }
      }
      const base = new Float32Array(W * H * 4), water = new Float32Array(base.length);
      const light = new Float32Array(base.length), noise = new Float32Array(base.length);
      const surface = new Float32Array(base.length), curl = new Float32Array(base.length);
      const walls = new Int8Array(base.length);
      for (let i = 0; i < W * H; i++) {
        base.set([0, 0, 0, 290], i * 4);
        water.set([0, 0.02, 0, 0], i * 4);
        light.set([800, 0, 100, 100], i * 4);
        noise.fill(0.5, i * 4, i * 4 + 4);
        surface.fill(0.5, i * 4, i * 4 + 4);
        curl.fill(0, i * 4, i * 4 + 4);
        // Open air, ten cells above the surface: eligible for the detail path.
        walls.set([0, 1, 10, 0], i * 4);
      }
      texture(0, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, base);
      texture(1, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, water);
      texture(2, gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, walls);
      texture(3, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, light);
      texture(4, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, noise);
      texture(5, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, surface);
      texture(6, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, curl);
      const art = new Uint8Array(32 * 64 * 2);
      for (let y = 0; y < 64; y++) for (let x = 14; x < 18; x++) {
        const i = (y * 32 + x) * 2; art[i] = 255; art[i + 1] = 0;
      }
      texture(7, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, 32, 64, art, true);
      const slots = new Float32Array(6 * 2 * 4);
      slots.set([0.5, 0.8, 100, 2.2], 0);
      slots.set([0.42, 0, 0.2, 0], 24);
      texture(8, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 2, slots);
      texture(9, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, light);
      texture(10, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, 1, new Float32Array(W * 4));
      const state = new Float32Array(6 * 5 * 4);
      state.set([2, 1, 2, 1], 0);       // main return, active
      state.set([1, 1, 0, -1], 24);     // extra state / no captured rod
      state.set([0, 1, 0, 1], 96);      // conservative bounds
      texture(11, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 5, state);
      texture(12, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 1, 1, new Uint8Array([255, 1, 0, 255]));
      texture(13, gl.RGBA32F, gl.RGBA, gl.FLOAT, 1, 2, new Float32Array(8));
      texture(14, gl.RGBA32F, gl.RGBA, gl.FLOAT, 1, 1, new Float32Array([0, 1, 0, 1]));
      texture(15, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, base);

      function outputTexture(internal, format) {
        gl.activeTexture(gl.TEXTURE0);
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, OW, OH, 0, format, gl.FLOAT, null);
        return t;
      }
      const color = outputTexture(gl.RGBA32F, gl.RGBA);
      const coverage = outputTexture(gl.RGBA32F, gl.RGBA);
      const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT3, gl.TEXTURE_2D, coverage, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE, gl.NONE, gl.COLOR_ATTACHMENT3]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('detail FBO incomplete');

      const u = name => gl.getUniformLocation(p, name);
      const samplerUnits = {baseTex:0, waterTex:1, wallTex:2, lightTex:3, noiseTex:4,
        surfaceTextureMap:5, curlTex:6, lightningTex:7, lightningDataTex:8, ambientLightTex:9,
        rodDataTex:10, lightningRenderStateTex:11, lightningActiveTex:12, powerLineDataTex:13,
        lightningDetailBoundsTex:14, lightningIlluminationTex:15};
      gl.useProgram(p);
      for (const [name, unit] of Object.entries(samplerUnits)) gl.uniform1i(u(name), unit);
      gl.uniform2f(u('resolution'), W, H); gl.uniform2f(u('texelSize'), 1 / W, 1 / H);
      gl.uniform2f(u('aspectRatios'), 2, 2); gl.uniform3f(u('view'), 0, 0, 1);
      gl.uniform4f(u('cursor'), 0, 0, 0, 0); gl.uniform1f(u('displayVectorField'), 0);
      gl.uniform1f(u('cellHeight'), 750); gl.uniform1f(u('dryLapse'), 10);
      gl.uniform1f(u('sunAngle'), 0); gl.uniform1f(u('minShadowLight'), 0.2);
      gl.uniform1f(u('iterNum'), 102); gl.uniform1f(u('originalBoltBottomU'), 0.5);
      gl.uniform1i(u('rodCount'), 0); gl.uniform1i(u('powerLineCount'), 0);
      gl.uniform1i(u('lightningIlluminationEnabled'), 0);
      gl.uniform4fv(u('lightningPath'), new Float32Array(128 * 4));

      function draw(detail, skipScene = false) {
        bindInputs(); gl.useProgram(p); gl.uniform1i(u('lightningDetailOnly'), detail ? 1 : 0);
        gl.uniform1i(u('lightningSceneDetailEnabled'), skipScene && !detail ? 1 : 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE, gl.NONE, gl.COLOR_ATTACHMENT3]);
        gl.viewport(0, 0, OW, OH); gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
        gl.clearBufferfv(gl.COLOR, 0, new Float32Array(4));
        gl.clearBufferfv(gl.COLOR, 3, new Float32Array(4));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        const colorOut = new Float32Array(OW * OH * 4);
        gl.readPixels(0, 0, OW, OH, gl.RGBA, gl.FLOAT, colorOut);
        gl.readBuffer(gl.COLOR_ATTACHMENT3);
        const coverageOut = new Float32Array(OW * OH * 4);
        gl.readPixels(0, 0, OW, OH, gl.RGBA, gl.FLOAT, coverageOut);
        return {colorOut, coverageOut};
      }
      const normal = draw(false), detail = draw(true);
      // A smaller union must not make the ordinary pass discard channels outside
      // the optional target. The fullscreen test vertex keeps this check focused
      // on the fragment-side ownership boundary.
      gl.activeTexture(gl.TEXTURE14); gl.bindTexture(gl.TEXTURE_2D, inputs.get(14));
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.FLOAT,
                       new Float32Array([0.4, 0.6, 0.25, 0.75]));
      const ordinaryOutside = draw(false);
      const ordinarySkip = draw(false, true);
      const detailBounded = draw(true);
      let outsideMismatch = 0, insideDetailMismatch = 0, skippedInside = 0;
      for (let y = 0; y < OH; y++) for (let x = 0; x < OW; x++) {
        const i = (y * OW + x) * 4;
        const u = (x + 0.5) / OW, v = (y + 0.5) / OH;
        const inside = u >= 0.4 && u <= 0.6 && v >= 0.25 && v <= 0.75;
        if (!inside) {
          if (Math.abs(ordinarySkip.coverageOut[i] - ordinaryOutside.coverageOut[i]) > 1e-5)
            outsideMismatch++;
        } else {
          if (Math.abs(detailBounded.coverageOut[i] - ordinaryOutside.coverageOut[i]) > 0.02)
            insideDetailMismatch++;
          if (ordinaryOutside.coverageOut[i] > 1e-4 && ordinarySkip.coverageOut[i] <= 1e-5)
            skippedInside++;
        }
      }
      let normalLit = 0, detailLit = 0, mismatch = 0, nonFinite = 0, maxCoverageError = 0;
      for (let i = 0; i < normal.coverageOut.length; i += 4) {
        if (normal.coverageOut[i] > 1e-4) normalLit++;
        if (detail.coverageOut[i] > 1e-4) detailLit++;
        maxCoverageError = Math.max(maxCoverageError, Math.abs(normal.coverageOut[i] - detail.coverageOut[i]));
        if (Math.abs(normal.coverageOut[i] - detail.coverageOut[i]) > 0.02) mismatch++;
        for (let j = 0; j < 4; j++) {
          if (!Number.isFinite(detail.colorOut[i + j]) || !Number.isFinite(detail.coverageOut[i + j])) nonFinite++;
        }
      }

      // The original active target and the new bounds target must remain separate.
      const bp = program(simVertex, bounds);
      const active = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, active);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 1, 0, 255]));
      const boundsTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, boundsTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, null);
      const activeFbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, activeFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, active, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      const activeComplete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      const boundsFbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, boundsFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, boundsTex, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      const boundsComplete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      return {normalLit, detailLit, mismatch, nonFinite, maxCoverageError,
        outsideMismatch, insideDetailMismatch, skippedInside,
        activeComplete, boundsComplete, error: gl.getError(), hasBoundsProgram: !!bp};
    }, {scene, bounds, vertex, simVertex});
    assert.strictEqual(result.error, 0, JSON.stringify(result));
    assert(result.normalLit > 0 && result.detailLit > 0, JSON.stringify(result));
    assert.strictEqual(result.nonFinite, 0, JSON.stringify(result));
    assert(result.mismatch === 0, JSON.stringify(result));
    assert.strictEqual(result.outsideMismatch, 0, 'ordinary pixels outside detail bounds must not be skipped: ' + JSON.stringify(result));
    assert.strictEqual(result.insideDetailMismatch, 0, 'detail pixels must match the ordinary coverage: ' + JSON.stringify(result));
    assert(result.skippedInside > 0, 'the bounded test must exercise an actual ordinary-scene skip: ' + JSON.stringify(result));
    assert(result.activeComplete && result.boundsComplete && result.hasBoundsProgram, JSON.stringify(result));
    console.log('GPU lightning-only detail coverage, finite output and separate bounds target passed:', result);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

'use strict';

// Browser/SwiftShader regression for the actual sky shader. The same procedural
// render is used as a baseline: letterbox pixels must be identical with media
// on/off, while the complete source is contained without cropping or stretching.
const assert = require('assert');
const fs = require('fs');
const {chromium} = require('playwright-core');

(async () => {
  const fragment = fs.readFileSync('shaders/fragment/skyBackgroundDisplayShader.frag', 'utf8')
    .replace('#version 300 es\n', '#version 300 es\n#define DISABLE_LIGHTNING_COVERAGE_SKY\n')
    .replace('#include "common.glsl"', fs.readFileSync('shaders/common.glsl', 'utf8'))
    .replace('#include "commonDisplay.glsl"', fs.readFileSync('shaders/commonDisplay.glsl', 'utf8'));
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(async (source) => {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      if (!gl) throw new Error('WebGL2 is unavailable');
      const vertex = `#version 300 es
        precision highp float;
        out vec2 fragCoord;
        out vec2 texCoord;
        void main() {
          vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
          fragCoord = p;
          texCoord = p;
          gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
        }`;
      function compile(type, shaderSource) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, shaderSource);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
        return shader;
      }
      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, source));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);

      function texture(unit, width, height, data, internalFormat = gl.RGBA8) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return texture;
      }
      // A nonzero light makes the procedural letterbox visibly different from
      // the uploaded source; the ambient and aircraft textures stay zero.
      texture(3, 1, 1, new Uint8Array([255, 0, 0, 255]));
      texture(8, 1, 1, new Uint8Array([0, 0, 0, 255]));
      texture(9, 1, 1, new Uint8Array([0, 0, 0, 255]));
      texture(10, 1, 1, new Uint8Array([0, 0, 0, 255]));
      // Use an actual DOM image and the app's flipped-sRGB upload. This checks
      // the complete path, including orientation, rather than raw GL rows only.
      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = sourceCanvas.height = 100;
      const sourceContext = sourceCanvas.getContext('2d');
      sourceContext.fillStyle = '#0000ff'; sourceContext.fillRect(0, 0, 50, 50);
      sourceContext.fillStyle = '#ffff00'; sourceContext.fillRect(50, 0, 50, 50);
      sourceContext.fillStyle = '#ff0000'; sourceContext.fillRect(0, 50, 50, 50);
      sourceContext.fillStyle = '#00ff00'; sourceContext.fillRect(50, 50, 50, 50);
      const image = new Image();
      image.src = sourceCanvas.toDataURL('image/png');
      await image.decode();
      gl.activeTexture(gl.TEXTURE11);
      const mediaTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, mediaTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

      const location = name => gl.getUniformLocation(program, name);
      const uniform1i = (name, value) => { const p = location(name); if (p) gl.uniform1i(p, value); };
      const uniform1f = (name, value) => { const p = location(name); if (p) gl.uniform1f(p, value); };
      const uniform2f = (name, x, y) => { const p = location(name); if (p) gl.uniform2f(p, x, y); };
      const uniform3f = (name, x, y, z) => { const p = location(name); if (p) gl.uniform3f(p, x, y, z); };
      uniform2f('resolution', 100, 100);
      uniform2f('texelSize', 0.01, 0.01);
      uniform1f('minShadowLight', 0);
      uniform1f('iterNum', 0);
      uniform1f('simHeight', 12000);
      uniform1f('sunAngle', 0);
      uniform2f('planeDirectionAndGearPos', 0, 0);
      uniform3f('planePos', 0, -10, 0);
      uniform1i('lightTex', 3);
      uniform1i('planeTex', 8);
      uniform1i('ambientLightTex', 9);
      uniform1i('planeGearTex', 10);
      uniform1i('backgroundMediaTex', 11);
      uniform2f('backgroundMediaSize', 100, 100);

      function render(width, height, mediaEnabled, shake = [0, 0]) {
        canvas.width = width;
        canvas.height = height;
        const output = texture(0, width, height, null);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete target');
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        gl.viewport(0, 0, width, height);
        gl.disable(gl.BLEND);
        uniform2f('aspectRatios', 1, width / height);
        uniform2f('backgroundMediaViewportSize', width, height);
        uniform2f('backgroundMediaShake', shake[0], shake[1]);
        uniform1i('backgroundMediaEnabled', mediaEnabled ? 1 : 0);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(output);
        return {width, height, pixels};
      }
      function sample(image, x, y) {
        const i = (y * image.width + x) * 4;
        return Array.from(image.pixels.slice(i, i + 4));
      }
      function renderPair(width, height, points) {
        const baseline = render(width, height, false);
        const uploaded = render(width, height, true);
        const samples = {};
        for (const [name, point] of Object.entries(points)) {
          samples[name] = {
            baseline: sample(baseline, point[0], point[1]),
            uploaded: sample(uploaded, point[0], point[1])
          };
        }
        return {samples, error: gl.getError()};
      }
      function shakePair() {
        const baseline = render(200, 100, true, [0, 0]);
        const shaken = render(200, 100, true, [0.1, 0.05]);
        return {
          horizontalBaseline: sample(baseline, 110, 25),
          horizontalShaken: sample(shaken, 110, 25),
          verticalBaseline: sample(baseline, 75, 52),
          verticalShaken: sample(shaken, 75, 52),
          error: gl.getError()
        };
      }
      return {
        wide: renderPair(200, 100, {
          leftBar: [25, 50], rightBar: [175, 50],
          bottomLeft: [75, 25], bottomRight: [125, 25],
          topLeft: [75, 75], topRight: [125, 75]
        }),
        tall: renderPair(100, 200, {
          bottomBar: [50, 25], topBar: [50, 175],
          bottomLeft: [25, 75], bottomRight: [75, 75],
          topLeft: [25, 125], topRight: [75, 125]
        }),
        shake: shakePair()
      };
    }, fragment);

    const red = [255, 0, 0, 255];
    const green = [0, 255, 0, 255];
    const blue = [0, 0, 255, 255];
    const yellow = [255, 255, 0, 255];
    for (const name of ['wide', 'tall']) {
      const value = result[name];
      assert.strictEqual(value.error, 0, name + ' GL error');
      for (const bar of name === 'wide' ? ['leftBar', 'rightBar'] : ['bottomBar', 'topBar']) {
        assert.deepStrictEqual(value.samples[bar].uploaded, value.samples[bar].baseline,
          name + ' ' + bar + ' must retain the procedural sky');
      }
      assert.deepStrictEqual(value.samples.bottomLeft.uploaded, red, name + ' bottom-left source');
      assert.deepStrictEqual(value.samples.bottomRight.uploaded, green, name + ' bottom-right source');
      assert.deepStrictEqual(value.samples.topLeft.uploaded, blue, name + ' top-left source');
      assert.deepStrictEqual(value.samples.topRight.uploaded, yellow, name + ' top-right source');
    }
    assert.strictEqual(result.shake.error, 0, 'shake GL error');
    assert.deepStrictEqual(result.shake.horizontalBaseline, green, 'unshaken horizontal source');
    assert.deepStrictEqual(result.shake.horizontalShaken, red, 'horizontal shake moves the uploaded source');
    assert.deepStrictEqual(result.shake.verticalBaseline, blue, 'unshaken vertical source');
    assert.deepStrictEqual(result.shake.verticalShaken, red, 'vertical shake moves the uploaded source');
    console.log('GPU background media: contain fit, quadrants, procedural letterbox and shake pass');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});

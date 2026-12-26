// Execute the actual post-processing source resolve against subpixel HDR clipping.
const fs = require('fs');
const assert = require('assert');
const {chromium} = require('playwright-core');

(async () => {
  const source = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
  const helpers = source.slice(source.indexOf('const float hdrReadCeiling'), source.indexOf('\nvoid main()'));
  // Stop before the history/TAA/FXAA/shutter stages. The zoom branch is the
  // actual branch under test; the remaining stages need unrelated uniforms.
  const resolve = source.slice(source.indexOf('void main()'), source.indexOf('  // World-space reprojection'));
  assert(helpers && resolve && resolve.includes('zoomSupersampleEnabled'));
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({executablePath: await bin.executablePath(), args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(({helpers, resolve}) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const gl = canvas.getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float') || !gl.getExtension('OES_texture_float_linear'))
        throw Error('float framebuffer missing');
      const vs = `#version 300 es\nprecision highp float;out vec2 texCoord;void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);texCoord=p;gl_Position=vec4(p*2.-1.,0,1);}`;
      const fs = `#version 300 es
      precision highp float;precision highp sampler2D;in vec2 texCoord;out vec4 fragmentColor;
      uniform sampler2D hdrTex,bloomTex,lightningCoverageTex,lightningBackgroundTex,lightningDetailTex,lightningDetailCoverageTex;
      uniform bool lightningCoverageEnabled,lightningDetailEnabled,temporalAAEnabled,temporalHistoryValid,motionBlurEnabled,motionBlurHistoryValid;
      uniform bool bloomEnabled,toneMappingEnabled,zoomSupersampleEnabled,spatialUpscalingEnabled;
      uniform float exposure;uniform vec2 canvasTexelSize,outputTexelSize;const vec3 ONE_OVER_GAMMA=vec3(1./2.2);`
        + helpers + '\n' + resolve + '\nfragmentColor=vec4(outputCol,1.);}';
      function compile(type, src) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
        return shader;
      }
      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vs));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      function tex(unit, w, h, data) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data);
        return texture;
      }
      const hdr = tex(0, 2, 2, new Float32Array(16));
      const black = new Float32Array([0, 0, 0, 1]);
      for (let unit = 1; unit <= 5; unit++) tex(unit, 1, 1, black);
      const out = tex(6, 1, 1, null);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('FBO');
      gl.viewport(0, 0, 1, 1);
      const names = ['hdrTex', 'bloomTex', 'lightningBackgroundTex', 'lightningCoverageTex', 'lightningDetailTex', 'lightningDetailCoverageTex'];
      names.forEach((name, unit) => gl.uniform1i(gl.getUniformLocation(program, name), unit));
      gl.uniform1f(gl.getUniformLocation(program, 'exposure'), 1);
      gl.uniform2f(gl.getUniformLocation(program, 'canvasTexelSize'), 1, 1);
      gl.uniform2f(gl.getUniformLocation(program, 'outputTexelSize'), 1, 1);
      gl.uniform4f(gl.getUniformLocation(program, 'bloomReprojection'), 0, 0, 0, 0);
      for (const name of ['lightningCoverageEnabled', 'lightningDetailEnabled', 'bloomEnabled', 'toneMappingEnabled', 'spatialUpscalingEnabled'])
        gl.uniform1i(gl.getUniformLocation(program, name), 0);
      function draw(values, zoom) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, hdr);
        const data = new Float32Array(16);
        for (let i = 0; i < 4; i++) {
          data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = values[i];
          data[i * 4 + 3] = 1;
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, 2, gl.RGBA, gl.FLOAT, data);
        gl.uniform1i(gl.getUniformLocation(program, 'zoomSupersampleEnabled'), zoom ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const pixel = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
        return pixel[0];
      }
      return {
        ordinary: draw([1000, 0, 0, 0], false),
        quarter: draw([1000, 0, 0, 0], true),
        half: draw([1000, 1000, 0, 0], true),
        full: draw([1000, 1000, 1000, 1000], true),
        blank: draw([0, 0, 0, 0], true),
        error: gl.getError()
      };
    }, {helpers, resolve});
    assert.equal(result.error, 0);
    for (const [name, expected] of Object.entries({ordinary: 1, quarter: .25, half: .5, full: 1, blank: 0}))
      assert(Math.abs(result[name] - expected) < 1e-5, name + ': ' + JSON.stringify(result));
    console.log('GPU: display-space zoom resolve preserves quarter and half-pixel lightning coverage');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

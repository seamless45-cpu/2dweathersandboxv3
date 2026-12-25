// GPU parity for the existing coverage resolve and the lightning-only detail resolve.
// Requires playwright-core and @sparticuz/chromium.
const fs = require('fs');
const assert = require('assert');
const {chromium} = require('playwright-core');

(async () => {
  const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
  const code = post.slice(post.indexOf('const float hdrReadCeiling'), post.indexOf('\nvoid main()'));
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const cases = await page.evaluate(code => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const gl = canvas.getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('float framebuffer unavailable');
      const vertex = `#version 300 es
        out vec2 texCoord;
        void main() {
          vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
          texCoord = p;
          gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
        }`;
      const fragment = `#version 300 es
        precision highp float;
        precision highp sampler2D;
        in vec2 texCoord;
        uniform sampler2D hdrTex, bloomTex, lightningCoverageTex, lightningBackgroundTex;
        uniform sampler2D lightningDetailTex, lightningDetailCoverageTex;
        uniform bool lightningCoverageEnabled, lightningDetailEnabled;
        uniform bool bloomEnabled, toneMappingEnabled, spatialUpscalingEnabled;
        uniform vec2 outputTexelSize;
        uniform float exposure;
        const vec3 ONE_OVER_GAMMA = vec3(1.0 / 2.2);
        out vec4 outColor;
        ${code}
        void main() { outColor = vec4(mappedColor(texCoord), 1.0); }`;
      function compile(type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
        return shader;
      }
      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      const textures = [];
      function texture(unit, value) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        const t = gl.createTexture(); textures[unit] = t;
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT,
                      new Float32Array(value));
        return t;
      }
      for (let unit = 0; unit < 6; unit++) texture(unit, [0, 0, 0, 1]);
      const output = texture(6, [0, 0, 0, 1]);
      const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('output FBO incomplete');
      const uniform = name => gl.getUniformLocation(program, name);
      for (const [name, unit] of Object.entries({hdrTex:0, bloomTex:1, lightningCoverageTex:2,
        lightningBackgroundTex:3, lightningDetailTex:4, lightningDetailCoverageTex:5}))
        gl.uniform1i(uniform(name), unit);
      gl.uniform1i(uniform('bloomEnabled'), 1);
      gl.uniform1i(uniform('spatialUpscalingEnabled'), 0);
      gl.uniform2f(uniform('outputTexelSize'), 1, 1);
      gl.uniform4f(uniform('bloomReprojection'), 0, 0, 0, 0);
      function set(unit, value) {
        gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(value));
      }
      function draw(c) {
        set(0, [...c.scene, 1]); set(1, [...c.glow, c.glowAlpha || 0]);
        set(2, [c.coverage, c.coverage * (c.glowGain || 1), 0, 1]);
        set(3, [...c.background, 1]); set(4, [...c.detailChannel, c.detailCoverage || 0]);
        set(5, [c.detailCoverage || 0, (c.detailCoverage || 0) * (c.glowGain || 1), 0, 1]);
        gl.uniform1i(uniform('lightningCoverageEnabled'), c.coverageEnabled ? 1 : 0);
        gl.uniform1i(uniform('lightningDetailEnabled'), c.detailEnabled ? 1 : 0);
        gl.uniform1i(uniform('toneMappingEnabled'), c.filmic ? 1 : 0);
        gl.uniform1f(uniform('exposure'), c.exposure || 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const pixel = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
        return Array.from(pixel.slice(0, 3));
      }
      const background = [0.18, 0.24, 0.32], channel = [2.0, 1.2, 0.7], glow = [0.08, 0.05, 0.11];
      const results = [];
      for (const filmic of [false, true]) for (const exposure of [0.7, 1.4]) {
        const common = {background, glow, glowAlpha:0, coverage:0.35, glowGain:1,
          exposure, filmic, coverageEnabled:true};
        const ordinary = draw({...common, scene:background.map((v, i) => v + channel[i]),
          detailEnabled:false, detailChannel:[0, 0, 0], detailCoverage:0});
        const detail = draw({...common, scene:background, detailEnabled:true,
          detailChannel:channel, detailCoverage:0.35});
        results.push({kind:'covered', filmic, exposure, ordinary, detail});
        const ordinaryAdditive = draw({...common, coverageEnabled:false,
          scene:background.map((v, i) => v + channel[i]), detailEnabled:false,
          detailChannel:[0, 0, 0], detailCoverage:0});
        const detailAdditive = draw({...common, coverageEnabled:false, scene:background,
          detailEnabled:true, detailChannel:channel, detailCoverage:0});
        results.push({kind:'additive', filmic, exposure, ordinary:ordinaryAdditive, detail:detailAdditive});
      }
      return {results, error:gl.getError()};
    }, code);
    assert.strictEqual(cases.error, 0, JSON.stringify(cases));
    for (const c of cases.results) {
      for (let i = 0; i < 3; i++)
        assert(Math.abs(c.ordinary[i] - c.detail[i]) < 2e-5,
          JSON.stringify({case:c, index:i}));
    }
    console.log('GPU detail and ordinary coverage resolves match, including additive emission:', cases.results.length, 'cases');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });

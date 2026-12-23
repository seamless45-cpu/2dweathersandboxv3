// Optional browser test: the real bright pass keeps a return stroke from flooding the bloom
// pyramid, with coverage targets and without them, and leaves everything else alone.
// Run: node tests/gpu-lightning-bloom-saturation.js
const fs = require('fs'), assert = require('assert'), {chromium} = require('playwright-core');
(async () => {
  const shader = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8');
  const sky = [0.45, 0.6, 0.85], lamp = [300, 240, 90], cloud = [4, 4, 4.5];
  const lit = k => [0.70 * k + sky[0], 0.57 * k + sky[1], k + sky[2]];
  // [scene, bolt-free background, no coverage targets, strike gate]
  const cases = {
    returnStroke : [lit(60000), sky, false, true],
    lateStroke : [lit(500), sky, false, true],
    lampBesideStrike : [lamp, lamp, false, true],
    uncoveredStroke : [lit(60000), lit(60000), true, true],
    uncoveredLitCloud : [cloud, cloud, true, true],
    lampWithoutStrike : [lamp, lamp, true, false],
  };
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath : await bin.executablePath(),
    args : [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(({shader, cases}) => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float'))
        throw Error('float framebuffer unavailable');
      const compile = (type, source) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
          throw Error(gl.getShaderInfoLog(s));
        return s;
      };
      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER,
        '#version 300 es\nout vec2 texCoord;void main(){texCoord=vec2(.5);gl_Position=vec4(vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.,0,1);}'));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, shader));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      const textures = [0, 1, 2].map(unit => {
        const t = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        return t;
      });
      const set = (unit, rgb) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([...rgb, 1]));
      };
      const target = gl.createTexture();
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      gl.viewport(0, 0, 1, 1);
      const uniform = name => gl.getUniformLocation(program, name);
      gl.uniform1i(uniform('hdrTex'), 0);
      gl.uniform1i(uniform('lightningBackgroundTex'), 1);
      gl.uniform1i(uniform('lightningActiveTex'), 2);
      gl.uniform1f(uniform('lightningBloomScale'), 1);
      const peaks = {};
      for (const [name, [scene, background, inScene, gate]] of Object.entries(cases)) {
        set(0, scene);
        set(1, background);
        set(2, [gate ? 1 : 0, 0, 0]);
        gl.uniform1i(uniform('lightningInScene'), inScene ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const pixel = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
        peaks[name] = Math.max(pixel[0], pixel[1], pixel[2]);
      }
      return {peaks, error : gl.getError()};
    }, {shader, cases});
    assert.strictEqual(result.error, 0);
    const p = result.peaks, report = JSON.stringify(p);
    // What the pass extracts from a scene it leaves alone.
    const untouched = rgb => (Math.max(...rgb) - 1.05) * 0.02;
    // A stroke at the HDR ceiling used to reach the pyramid at about 1200.
    assert(p.returnStroke > 0.4 && p.returnStroke < 1, report);
    assert(p.uncoveredStroke > 0.4 && p.uncoveredStroke < 1.5, report);
    // An ageing stroke still glows.
    assert(p.lateStroke > 0.2 && p.lateStroke < p.returnStroke, report);
    for (const [name, scene] of [['lampBesideStrike', lamp], ['lampWithoutStrike', lamp], ['uncoveredLitCloud', cloud]])
      assert(Math.abs(p[name] - untouched(scene)) < 1e-3, name + ' ' + report);
    console.log('GPU: a return stroke stays out of the bloom flood, covered or not', report);
  } finally {
    await browser.close();
  }
})().catch(e => {
  console.error(e);
  process.exit(1);
});

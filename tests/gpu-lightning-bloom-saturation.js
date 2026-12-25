// Optional browser test: active lightning uses bounded, bolt-only HDR emission for bloom,
// with coverage targets and with the safe uncovered-strike fallback. Non-bolt highlights
// retain the ordinary bounded path, and the lightning share is available for post shaping.
// Run: node tests/gpu-lightning-bloom-saturation.js
const fs = require('fs'), assert = require('assert'), {chromium} = require('playwright-core');
(async () => {
  const shader = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8');
  const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
  const slice = (from, to) => post.slice(post.indexOf(from), post.indexOf(to, post.indexOf(from)));
  const shaping = slice('const float hdrReadCeiling', 'vec3 mapRadiance(') +
                  slice('const float lightningGlowKnee', 'vec3 sourceMappedColor(');
  const sky = [0.45, 0.6, 0.85], lamp = [300, 240, 90], cloud = [4, 4, 4.5];
  const lit = k => [0.70 * k + sky[0], 0.57 * k + sky[1], k + sky[2]];
  // [scene, bolt-free background, no coverage targets, strike gate, coverage (r, g)]
  const cases = {
    returnStroke : [lit(60000), sky, false, true, [0.5, 0.5]],
    hyperboltStroke : [lit(60000), sky, false, true, [0.5, 1.2]],
    intraCloudStroke : [lit(60000), sky, false, true, [0.5, 0.25]],
    lateStroke : [lit(500), sky, false, true, [1, 1]],
    lampBesideStrike : [lamp, lamp, false, true, [0, 0]],
    uncoveredStroke : [lit(60000), lit(60000), true, true, [0, 0]],
    uncoveredLitCloud : [cloud, cloud, true, true, [0, 0]],
    lampWithoutStrike : [lamp, lamp, true, false, [0, 0]],
    // With no coverage target the app aliases the scene into the coverage sampler. A bright
    // red channel must not be mistaken for a bolt mask on a quiet frame.
    uncoveredQuietBright : [lamp, lamp, true, false, [1, 1]],
    // Setup also has lightningInScene=false while coverage is absent and the sampler aliases
    // the scene. The explicit coverage flag, not that boolean, must protect this path.
    setupAliasQuiet : [lamp, lamp, false, false, [1, 1], false],
  };
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath : await bin.executablePath(),
    args : [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(({shader, shaping, cases}) => {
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
      const textures = [0, 1, 2, 3].map(unit => {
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
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      gl.viewport(0, 0, 1, 1);
      const uniform = name => gl.getUniformLocation(program, name);
      gl.uniform1i(uniform('hdrTex'), 0);
      gl.uniform1i(uniform('lightningBackgroundTex'), 1);
      gl.uniform1i(uniform('lightningActiveTex'), 2);
      gl.uniform1i(uniform('lightningCoverageTex'), 3);
      gl.uniform1i(uniform('lightningCoverageEnabled'), 0);
      gl.uniform1f(uniform('lightningBloomScale'), 1);
      const peaks = {}, shares = {};
      for (const [name, [scene, background, inScene, gate, cover, coverageEnabled = !inScene]] of Object.entries(cases)) {
        set(0, scene);
        set(1, background);
        set(2, [gate ? 1 : 0, 0, 0]);
        set(3, [...cover, 0]);
        gl.uniform1i(uniform('lightningInScene'), inScene ? 1 : 0);
        gl.uniform1i(uniform('lightningCoverageEnabled'), coverageEnabled ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const pixel = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
        peaks[name] = Math.max(pixel[0], pixel[1], pixel[2]);
        shares[name] = pixel[3];
      }
      // The post pass: [bloom rgb, lightning share] -> shaped bloom peak.
      const shape = gl.createProgram();
      gl.attachShader(shape, compile(gl.VERTEX_SHADER,
        '#version 300 es\nvoid main(){gl_Position=vec4(vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.,0,1);}'));
      gl.attachShader(shape, compile(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;uniform vec4 value;out vec4 result;' +
        shaping + '\nvoid main(){result=vec4(shapedBloom(value),1.);}'));
      gl.linkProgram(shape);
      if (!gl.getProgramParameter(shape, gl.LINK_STATUS))
        throw Error(gl.getProgramInfoLog(shape));
      gl.useProgram(shape);
      const shaped = [[3, 2, 1, 0], [0.2, 0.14, 0.07, 0.2], [2, 1.4, 2, 2], [5, 3.5, 5, 5], [60, 42, 60, 60], [20, 14, 20, 0.2]].map(value => {
        gl.uniform4f(gl.getUniformLocation(shape, 'value'), ...value);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const pixel = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
        return Array.from(pixel.slice(0, 3));
      });
      return {peaks, shares, shaped, error : gl.getError()};
    }, {shader, shaping, cases});
    assert.strictEqual(result.error, 0);
    const p = result.peaks, report = JSON.stringify(p);
    // The bright pass caps only the bolt/background difference. Recompute that
    // contract here instead of requiring the removed raw full-scene 2% feed.
    const bounded = (scene, background, typeGlow = 1) => {
      const delta = scene.map((v, i) => v - background[i]);
      const peak = Math.max(...delta);
      const scale = 12000 / (Math.max(peak, 0) + 12000) * typeGlow;
      const output = background.map((v, i) => v + delta[i] * scale);
      const outputPeak = Math.max(...output);
      const excess = Math.max(outputPeak - 1.05, 0);
      return excess > 0 ? excess * 0.02 : 0;
    };
    for (const [name, scene, background, glow] of [
      ['returnStroke', lit(60000), sky, 1], ['hyperboltStroke', lit(60000), sky, 2.4],
      ['intraCloudStroke', lit(60000), sky, 0.5], ['lateStroke', lit(500), sky, 1],
    ])
      assert(Math.abs(p[name] - bounded(scene, background, glow)) < 1e-3,
        name + ' must use bounded bolt-only bloom: ' + report);
    // Without a background target the fallback cannot subtract a bolt. It caps
    // only the above-cloud peak instead of feeding the raw scene or suppressing
    // the strike. A lit cloud below that ceiling keeps its ordinary bloom.
    const uncovered = (scene, active) => {
      let output = [...scene];
      if (active) {
        const peak = Math.max(...output);
        const over = peak - 10;
        if (over > 0) {
          const boundedPeak = 10 + over * 12000 / (over + 12000);
          output = output.map(value => value * boundedPeak / peak);
        }
      }
      const peak = Math.max(...output);
      return Math.max(peak - 1.05, 0) * 0.02;
    };
    assert(Math.abs(p.uncoveredStroke - uncovered(lit(60000), true)) < 1e-3,
      'uncovered active strike must retain bounded glow: ' + report);
    assert(p.uncoveredStroke > 0 && p.uncoveredStroke < 1200, 'uncovered stroke must be nonzero and capped: ' + report);
    // The old 3000 ceiling produced only about 50 here and made the halo dim.
    // Keep a regression check for the restored 12000-ceiling glow as well as
    // the exact bounded contract above.
    assert(p.returnStroke > 150 && p.uncoveredStroke > 150,
      'strike halo must be brighter than the old dim 3000-ceiling path: ' + report);
    assert(Math.abs(p.uncoveredLitCloud - uncovered(cloud, true)) < 1e-3,
      'uncovered lit cloud must retain ordinary bloom: ' + report);
    // Bolt pixels in the covered path carry a share for shapedBloom. The
    // uncovered fallback has no mask, so its alpha stays conservatively zero.
    const s = result.shares, shares = JSON.stringify(s);
    for (const name of ['returnStroke', 'hyperboltStroke', 'intraCloudStroke', 'lateStroke'])
      assert(s[name] > 0, name + ' lightning alpha: ' + shares);
    for (const name of ['lampBesideStrike', 'lampWithoutStrike', 'uncoveredStroke', 'uncoveredLitCloud', 'uncoveredQuietBright', 'setupAliasQuiet'])
      assert.strictEqual(s[name], 0, name + ' non-bolt/unmasked alpha: ' + shares);
    // The ordinary shapedBloom helper remains unchanged for non-lightning glow.
    const [lampGlow, faint, strong, halo, onChannel, mostlyLamp] = result.shaped, glow = JSON.stringify(result.shaped);
    const near = (a, b) => Math.abs(a - b) < 1e-5;
    assert([3, 2, 1].every((v, i) => near(lampGlow[i], v)) && near(faint[0], 0.2), glow);
    assert(strong[0] > 0.7 && strong[0] < halo[0] && halo[0] < 1, glow);
    assert(near(strong[1] / strong[0], 0.49) && near(halo[1] / halo[0], 0.49), glow);
    assert(onChannel[0] > 1.8 && onChannel[0] < 1.9 && onChannel[1] / onChannel[0] > 0.55, glow);
    assert(mostlyLamp[0] === 20, glow);
    for (const [name, scene] of [['lampBesideStrike', lamp], ['lampWithoutStrike', lamp], ['uncoveredQuietBright', lamp], ['setupAliasQuiet', lamp]])
      assert(Math.abs(p[name] - bounded(scene, scene)) < 1e-3, name + ' ' + report);
    console.log('GPU: bolt-only bloom is bounded and non-bolt highlights retain their contract', report);
  } finally {
    await browser.close();
  }
})().catch(e => {
  console.error(e);
  process.exit(1);
});

// Super land on the real boundary shader (SwiftShader headless).
//
// Spec: super land (WALLTYPE_SUPER_LAND = 8) absorbs 10x the sunlight of
// ordinary land under the same sun, keeps its wall type through a boundary
// pass, and is not turned into fire or any other wall by that pass.
//
// Same sun, same soil, same air: the surface cell's temperature change after
// one boundary iteration is compared between land and super land.
// Usage: node tests/gpu-super-land.js  (needs playwright-core + @sparticuz/chromium
// in node_modules and LD_LIBRARY_PATH=/tmp/al2023/lib on this sandbox)
const fs = require('fs'), assert = require('assert'), {chromium} = require('playwright-core');
(async() => {
  const common = fs.readFileSync('shaders/common.glsl', 'utf8');
  const boundarySrc = fs.readFileSync('shaders/fragment/boundaryShader.frag', 'utf8').replace('#include "common.glsl"', common);
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage();
    const report = await page.evaluate(boundarySrc => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('float targets');
      const W = 16, H = 8;
      const vs = `#version 300 es
precision highp float;uniform vec2 texelSize;out vec2 fragCoord,texCoord,texCoordXmY0,texCoordX0Ym,texCoordXpY0,texCoordX0Yp,texCoordXmYp,texCoordXpYm;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);texCoord=p;fragCoord=p/texelSize;texCoordXmY0=p-vec2(texelSize.x,0);texCoordX0Ym=p-vec2(0,texelSize.y);texCoordXpY0=p+vec2(texelSize.x,0);texCoordX0Yp=p+vec2(0,texelSize.y);texCoordXmYp=p+vec2(-texelSize.x,texelSize.y);texCoordXpYm=p+vec2(texelSize.x,-texelSize.y);gl_Position=vec4(p*2.-1.,0,1);}`;
      function program(src) {
        const sh = (t, x) => { const s = gl.createShader(t); gl.shaderSource(s, x); gl.compileShader(s);
          if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s)); return s; };
        const p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, src));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
        return p;
      }
      const boundary = program(boundarySrc);
      function tex(internal, format, type, w, h, data) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
        return t;
      }
      function fb(texs) {
        const f = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
        gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('FBO incomplete');
        return f;
      }
      // Wall fields: [TYPE, DISTANCE, VERT_DISTANCE, VEGETATION]. Rows 0-1 are ground, the surface is row 1.
      function wallField(type) {
        const w = new Int8Array(W * H * 4);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const o = (y * W + x) * 4;
          // Like the damage harness: the column above the ground keeps the ground type,
          // with the height above the surface in VERT_DISTANCE.
          const c = y < 2 ? [type, 0, 2 - y, 0] : [type, 3, y - 1, 0];
          for (let k = 0; k < 4; k++) w[o + k] = c[k];
        }
        return w;
      }
      function run(type) {
        const base = new Float32Array(W * H * 4), water = new Float32Array(W * H * 4), light = new Float32Array(W * H * 4);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          base.set([0.0, 0.0, 0.0, 290], i);
          water.set([0.0, 0.0, 0.0, 0.0], i);      // dry: no soil water, no vapour
          light.set([5000.0, 0.0, 0.0, 0.0], i); // 5000 W/m2 sun everywhere, sunAngle 0 (overhead); large enough to clear float32 rounding at 290 K
        }
        const baseT = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, base);
        const waterT = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, water);
        const wallT = tex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, wallField(type));
        const vort = tex(gl.RG32F, gl.RG, gl.FLOAT, W, H, null);
        const lightT = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, light);
        const zero = () => tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4));
        const sounding = new Float32Array(504 * 4 * 4);
        for (let y = 0; y < 4; y++) for (let x = 0; x < 504; x++)
          sounding[(y * 504 + x) * 4] = y === 0 ? 290 : y === 1 ? 294 : y === 2 ? 6 : 0.1;
        const snd = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 504, 4, sounding);
        const rodT = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 64, 1, new Float32Array(64 * 4));
        const tornadoT = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 1, new Float32Array(4 * 4));
        const outBase = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, null);
        const outWater = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, null);
        const outWall = tex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, null);
        const f = fb([outBase, outWater, outWall]);
        const loc = n => gl.getUniformLocation(boundary, n);
        const set = (n, v) => gl.uniform1f(loc(n), v);
        gl.useProgram(boundary);
        gl.viewport(0, 0, W, H);
        gl.uniform2f(loc('resolution'), W, H);
        gl.uniform2f(loc('texelSize'), 1 / W, 1 / H);
        for (const [n, v] of [['dryLapse', 10], ['evapHeat', 0.1], ['vorticity', 0.005], ['waterEvaporation', 0],
                              ['landEvaporation', 0], ['waterWeight', 0.001], ['sunAngle', 0],
                              ['dynamicWaterTemperature', 0], ['rodHeight', 4.0], ['vaporIntensity01', 0.0],
                              ['vaporTipRadiusCells', 2.0]]) set(n, v);
        gl.uniform1i(loc('allowCaves'), 0);
        gl.uniform1i(loc('rodCount'), 0);
        gl.uniform1i(loc('tornadoCount'), 0);
        gl.uniform1i(loc('tornadoWrapHorizontally'), 0);
        gl.uniform4f(loc('tornadoFunnelSizes'), 0, 0, 0, 0);
        const binds = [['baseTex', baseT, 0], ['waterTex', waterT, 1], ['vortForceTex', vort, 2], ['wallTex', wallT, 3],
                       ['lightTex', lightT, 4], ['precipFeedbackTex', zero(), 5], ['precipDepositionTex', zero(), 6],
                       ['soundingTex', snd, 7], ['rodDataTex', rodT, 10], ['tornadoDataTex', tornadoT, 11]];
        for (const [name, t, unit] of binds) {
          gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(loc(name), unit);
        }
        gl.uniform1f(loc('iterNum'), 1);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const outB = new Float32Array(W * H * 4), outS = new Int8Array(W * H * 4);
        gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, outB);
        gl.readBuffer(gl.COLOR_ATTACHMENT2); gl.readPixels(0, 0, W, H, gl.RGBA_INTEGER, gl.BYTE, outS);
        if (gl.getError()) throw Error('gl error in boundary pass');
        // Sun heats the cells next to the ground. Take the warmest cell in the centre column,
        // and the wall type of the ground cell that the sun term reads (row 1, mid-width).
        let dT = -Infinity, row = -1;
        for (let y = 0; y < H; y++) {
          const d = outB[(y * W + 8) * 4 + 3] - 290;
          if (d > dT) { dT = d; row = y; }
        }
        return { dT, row, wallType: outS[(1 * W + 8) * 4] };
      }
      const land = run(1), superLand = run(8);
      return { land, superLand, ratio: superLand.dT / land.dT };
    }, boundarySrc);
    console.log(JSON.stringify(report));
    assert.strictEqual(report.superLand.wallType, 8, 'super land keeps its wall type through the boundary pass');
    assert.strictEqual(report.land.wallType, 1, 'land keeps its wall type');
    assert.ok(report.land.dT > 0, 'ordinary land warms under full sun');
    assert.ok(report.superLand.row === report.land.row, 'the sun term heats the same cell for both types');
    assert.ok(report.ratio > 5 && report.ratio < 15, 'super land warms ~10x ordinary land under the same sun, got ' + report.ratio);
    console.log('PASS gpu-super-land (sun ratio ' + report.ratio.toFixed(2) + ')');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('FAIL', e.message); process.exitCode = 1; });

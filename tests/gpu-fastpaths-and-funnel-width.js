'use strict';
const fs = require('fs');
const assert = require('assert');
const { chromium } = require('playwright-core');

(async () => {
  const common = fs.readFileSync('shaders/common.glsl', 'utf8');
  const commonDisp = fs.readFileSync('shaders/commonDisplay.glsl', 'utf8');
  const load = (p, defs = []) => {
    const src = fs.readFileSync(p, 'utf8')
      .replace('#version 300 es', '')
      .replace('#include "common.glsl"', common)
      .replace('#include "commonDisplay.glsl"', commonDisp);
    return '#version 300 es\n' + defs.map(d => '#define ' + d).join('\n') + '\n' + src;
  };

  const payloads = {
    isoGate: load('shaders/fragment/isolateBrightPartsShader.frag', ['BLOOM_DISCARD_DARK']),
    lightGate: load('shaders/fragment/lightningActiveShader.frag', ['DISCARD_QUIET']),
    postNoBloom: load('shaders/fragment/postProcessingShader.frag', [
      'DISABLE_LIGHTNING_COVERAGE_POST', 'DISABLE_SPATIAL_UPSCALING_POST',
      'DISABLE_ZOOM_SUPERSAMPLE_POST', 'DISABLE_FXAA_POST',
      'DISABLE_TAA_POST', 'DISABLE_MOTION_BLUR_POST', 'DISABLE_BLOOM_POST'
    ]),
    skyClear: load('shaders/fragment/skyBackgroundDisplayShader.frag', [
      'DISABLE_LIGHTNING_COVERAGE_SKY', 'DISABLE_AIRPLANE_SKY'
    ]),
    advFast: load('shaders/fragment/advectionShader.frag', [
      'DISABLE_USER_INPUT_ADV', 'DISABLE_AIRPLANE_ADV',
      'DISABLE_SOUNDING_ADV', 'DISABLE_GLOBAL_EFFECTS_ADV'
    ]),
    bndFast: load('shaders/fragment/boundaryShader.frag', [
      'DISABLE_PRECIP_BND', 'DISABLE_LIGHTNING_SLOTS_BND',
      'DISABLE_RODS_BND', 'DISABLE_TORNADO_BND', 'DISABLE_BUILT_WALLS_BND'
    ]),
    bndTornado: load('shaders/fragment/boundaryShader.frag'),
    dispSub: load('shaders/fragment/realisticDisplayShader.frag', [
      'SUBSURFACE_ONLY_DISPLAY', 'SINGLE_MRT_DISPLAY'
    ]),
    dispAir: load('shaders/fragment/realisticDisplayShader.frag', [
      'SINGLE_MRT_DISPLAY', 'DISABLE_LIGHTNING_DISPLAY', 'DISABLE_RODS_DISPLAY',
      'DISABLE_CURSOR_DISPLAY', 'DISABLE_POWER_LINES_DISPLAY', 'DISABLE_VECTORS_DISPLAY',
      'DISABLE_SUBSURFACE_DISPLAY', 'DISABLE_ABOVE_SKY_DISPLAY',
      'DISABLE_URBAN_INDUS_DISPLAY', 'DISABLE_RUNWAY_DISPLAY'
    ]),
    dispFull: load('shaders/fragment/realisticDisplayShader.frag')
  };

  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  });

  try {
    const page = await browser.newPage();
    const res = await page.evaluate(async (p) => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('float FBO missing');

      const vs = `#version 300 es
precision highp float;
uniform vec2 resolution, texelSize;
out vec2 texCoord, fragCoord, texCoordXmY0, texCoordXpY0, texCoordX0Ym, texCoordX0Yp, texCoordXmYp, texCoordXpYm, onScreenUV;
uniform float yOffset, yScale;
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  texCoord = vec2(pos.x, pos.y * (yScale > 0.0 ? yScale : 1.0) + yOffset);
  fragCoord = texCoord * resolution;
  texCoordXmY0 = texCoord - vec2(texelSize.x, 0.0);
  texCoordXpY0 = texCoord + vec2(texelSize.x, 0.0);
  texCoordX0Ym = texCoord - vec2(0.0, texelSize.y);
  texCoordX0Yp = texCoord + vec2(0.0, texelSize.y);
  texCoordXmYp = texCoord + vec2(-texelSize.x, texelSize.y);
  texCoordXpYm = texCoord + vec2(texelSize.x, -texelSize.y);
  onScreenUV = pos - 0.5;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}`;
      const vsCompiled = (() => {
        const s = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(s, vs);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
        return s;
      })();

      function buildProg(frag) {
        const s = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(s, frag);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
        const pr = gl.createProgram();
        gl.attachShader(pr, vsCompiled);
        gl.attachShader(pr, s);
        gl.linkProgram(pr);
        if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(pr));
        return pr;
      }

      const progs = {};
      for (const [k, src] of Object.entries(p)) progs[k] = buildProg(src);

      function makeTex(internal, fmt, type, w, h, data, wrap = gl.CLAMP_TO_EDGE) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, fmt, type, data);
        return t;
      }

      function makeFbo(texs) {
        const f = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        texs.forEach((t, idx) => {
          if (t) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + idx, gl.TEXTURE_2D, t, 0);
        });
        gl.drawBuffers(texs.map((t, idx) => t ? gl.COLOR_ATTACHMENT0 + idx : gl.NONE));
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('FBO incomplete');
        return f;
      }

      async function runQuery(drawFn) {
        const q = gl.createQuery();
        gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
        drawFn();
        gl.endQuery(gl.ANY_SAMPLES_PASSED);
        gl.flush();
        for (let i = 0; i < 300; i++) {
          if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
            const passed = Boolean(gl.getQueryParameter(q, gl.QUERY_RESULT));
            gl.deleteQuery(q);
            return passed;
          }
          await new Promise(r => setTimeout(r, 4));
        }
        throw Error('query timeout');
      }

      // 1. Test BLOOM_DISCARD_DARK occlusion gate: dark scene discards 0 samples, bright passes >0
      const darkHdr = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 4, new Float32Array(64).fill(0.5));
      const brightHdr = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 4, new Float32Array(64).fill(4.0));
      const bloomOut = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 4, null);
      const bloomFbo = makeFbo([bloomOut]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFbo);
      gl.viewport(0, 0, 4, 4);
      gl.useProgram(progs.isoGate);
      gl.uniform1i(gl.getUniformLocation(progs.isoGate, 'hdrTex'), 0);
      gl.uniform1f(gl.getUniformLocation(progs.isoGate, 'yScale'), 1.0);
      gl.uniform1f(gl.getUniformLocation(progs.isoGate, 'yOffset'), 0.0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, darkHdr);
      const bloomDarkPassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));
      gl.bindTexture(gl.TEXTURE_2D, brightHdr);
      const bloomBrightPassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));

      // 2. Test DISCARD_QUIET lightningActive gate
      const stateQuiet = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 5, new Float32Array(6 * 5 * 4));
      const stateActiveData = new Float32Array(6 * 5 * 4);
      stateActiveData[3] = 1.0; // slot 0 row 0 .w = active
      const stateActive = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 5, stateActiveData);
      const actOut = makeTex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 1, 1, null);
      const actFbo = makeFbo([actOut]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, actFbo);
      gl.viewport(0, 0, 1, 1);
      gl.useProgram(progs.lightGate);
      gl.uniform1i(gl.getUniformLocation(progs.lightGate, 'lightningRenderStateTex'), 0);
      gl.uniform1f(gl.getUniformLocation(progs.lightGate, 'yScale'), 1.0);
      gl.uniform1f(gl.getUniformLocation(progs.lightGate, 'yOffset'), 0.0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, stateQuiet);
      const lightQuietPassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));
      gl.bindTexture(gl.TEXTURE_2D, stateActive);
      const lightActivePassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));

      // 3. Test DISABLE_SUBSURFACE_DISPLAY + SUBSURFACE_ONLY_DISPLAY + DISABLE_ABOVE_SKY_DISPLAY discard bounds
      const W = 16, H = 8;
      const baseArr = new Float32Array(W * H * 4);
      const waterArr = new Float32Array(W * H * 4);
      const wallArr = new Int8Array(W * H * 4);
      const lightArr = new Float32Array(W * H * 4).fill(500.0);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        baseArr.set([0, 0, 0, 290], idx);
        waterArr.set([5, 0.2, 0.01, 0], idx);
        wallArr.set([1, y < 2 ? 0 : y - 1, y < 2 ? y - 1 : y - 2, 20], idx);
      }
      const unif = new Float32Array(W * H * 4).fill(0.5);
      const t0 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, baseArr);
      const t1 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, waterArr);
      const t2 = makeTex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, wallArr);
      const t3 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, lightArr);
      const t4 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, unif);
      const t7 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, unif);
      const t8 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 2, new Float32Array(48));
      const t9 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, unif);
      const t10 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, 1, new Float32Array(W * 4));
      const t11 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 5, new Float32Array(120));
      const t12 = makeTex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 1, 1, new Uint8Array([0, 0, 0, 255]));
      const t13 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, 1, new Float32Array(W * 4));
      [t0, t1, t2, t3, t4, t4, t4, t7, t8, t9, t10, t11, t12, t13].forEach((tx, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tx);
      });
      const sceneOut = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 16, 16, null);
      const sceneFbo = makeFbo([sceneOut]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
      gl.viewport(0, 0, 16, 16);

      function setupDisp(pr, yScale, yOffset) {
        gl.useProgram(pr);
        for (const [n, u] of [['baseTex',0],['waterTex',1],['wallTex',2],['lightTex',3],['noiseTex',4],['surfaceTextureMap',5],['curlTex',6],['lightningTex',7],['lightningDataTex',8],['ambientLightTex',9],['rodDataTex',10],['lightningRenderStateTex',11],['lightningActiveTex',12],['powerLineDataTex',13],['rodCount',0],['powerLineCount',0],['lightningBloomEnabled',0]])
          gl.uniform1i(gl.getUniformLocation(pr, n), u);
        gl.uniform2f(gl.getUniformLocation(pr, 'resolution'), W, H);
        gl.uniform2f(gl.getUniformLocation(pr, 'texelSize'), 1 / W, 1 / H);
        gl.uniform2f(gl.getUniformLocation(pr, 'aspectRatios'), 2, 2);
        gl.uniform3f(gl.getUniformLocation(pr, 'view'), 0, 0, 1);
        gl.uniform4f(gl.getUniformLocation(pr, 'cursor'), 0, 0, 0, 0);
        for (const [n, v] of [['displayVectorField',0],['cellHeight',40],['dryLapse',10],['sunAngle',0],['minShadowLight',0.2],['iterNum',1],['rodThickness',1],['rodHeight',4],['originalBoltBottomU',0.5],['yScale',yScale],['yOffset',yOffset]])
          gl.uniform1f(gl.getUniformLocation(pr, n), v);
      }

      // Subsurface shader on y < 0 passes; on y >= 0 discards
      setupDisp(progs.dispSub, 0.5, -0.5);
      const subUnderPassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));
      setupDisp(progs.dispSub, 0.5, 0.1);
      const subAboveZeroPassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));
      // Air shader with DISABLE_ABOVE_SKY_DISPLAY discards y > 1.0
      setupDisp(progs.dispAir, 0.5, 1.1);
      const aboveSkyPassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));
      setupDisp(progs.dispAir, 0.5, -0.6);
      const airSubPassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));
      setupDisp(progs.dispAir, 0.5, 0.1);
      const airBandPassed = await runQuery(() => gl.drawArrays(gl.TRIANGLES, 0, 3));

      // 4. Test funnelSizeParam > 0 widens outer swirl in boundaryShader.frag
      const BW = 64, BH = 24;
      const bBase = new Float32Array(BW * BH * 4);
      const bWater = new Float32Array(BW * BH * 4);
      const bWall = new Int8Array(BW * BH * 4);
      for (let y = 0; y < BH; y++) for (let x = 0; x < BW; x++) {
        const idx = (y * BW + x) * 4;
        bBase.set([0, 0, 0, 290], idx);
        bWater.set([5, 0.1, 0, 0], idx);
        bWall.set([1, y < 2 ? 0 : y - 1, y < 2 ? y - 1 : y - 2, 0], idx);
      }
      const bt0 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, bBase, gl.REPEAT);
      const bt1 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, bWater, gl.REPEAT);
      const bt2 = makeTex(gl.RG32F, gl.RG, gl.FLOAT, BW, BH, new Float32Array(BW * BH * 2), gl.REPEAT);
      const bt3 = makeTex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, BW, BH, bWall, gl.REPEAT);
      const bt4 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, new Float32Array(BW * BH * 4), gl.REPEAT);
      const bt5 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, new Float32Array(BW * BH * 4), gl.REPEAT);
      const bt6 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, new Float32Array(BW * BH * 4), gl.REPEAT);
      const sndData = new Float32Array(504 * 4 * 4);
      const bt7 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 504, 4, sndData);
      const bt10 = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, 1, new Float32Array(BW * 4));
      const torTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 1, new Float32Array([0.5, 2 / BH, 0.65, 20 / BH, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      const outB = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, null);
      const outW = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, null);
      const outWl = makeTex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, BW, BH, null);
      const bfbo = makeFbo([outB, outW, outWl]);

      function runFunnel(fParam) {
        [bt0, bt1, bt2, bt3, bt4, bt5, bt6, bt7].forEach((tx, u) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, tx); });
        gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D, bt10);
        gl.activeTexture(gl.TEXTURE11); gl.bindTexture(gl.TEXTURE_2D, torTex);
        gl.bindFramebuffer(gl.FRAMEBUFFER, bfbo);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
        gl.viewport(0, 0, BW, BH);
        gl.useProgram(progs.bndTornado);
        for (const [n, u] of [['baseTex',0],['waterTex',1],['vortForceTex',2],['wallTex',3],['lightTex',4],['precipFeedbackTex',5],['precipDepositionTex',6],['soundingTex',7],['rodDataTex',10],['tornadoDataTex',11],['tornadoCount',1],['tornadoWrapHorizontally',1],['allowCaves',0],['rodCount',0]])
          gl.uniform1i(gl.getUniformLocation(progs.bndTornado, n), u);
        gl.uniform2f(gl.getUniformLocation(progs.bndTornado, 'resolution'), BW, BH);
        gl.uniform2f(gl.getUniformLocation(progs.bndTornado, 'texelSize'), 1 / BW, 1 / BH);
        for (const [n, v] of [['dryLapse',10],['evapHeat',0.1],['vorticity',0.005],['waterEvaporation',0],['landEvaporation',0],['waterWeight',0.001],['sunAngle',0],['iterNum',1],['dynamicWaterTemperature',0],['yScale',1.0],['yOffset',0.0]])
          gl.uniform1f(gl.getUniformLocation(progs.bndTornado, n), v);
        gl.uniform4f(gl.getUniformLocation(progs.bndTornado, 'tornadoFunnelSizes'), fParam, 0, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const px = new Float32Array(BW * BH * 4);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.readPixels(0, 0, BW, BH, gl.RGBA, gl.FLOAT, px);
        const outerRow = 4, outerCol = 40; // x = 40 -> dx = 8 cells from axis x = 32
        return Math.abs(px[(outerRow * BW + outerCol) * 4]);
      }

      const narrowOuterVx = runFunnel(0.15);
      const wideOuterVx = runFunnel(0.95);

      return {
        bloomDarkPassed,
        bloomBrightPassed,
        lightQuietPassed,
        lightActivePassed,
        subUnderPassed,
        subAboveZeroPassed,
        aboveSkyPassed,
        airSubPassed,
        airBandPassed,
        narrowOuterVx,
        wideOuterVx,
        error: gl.getError()
      };
    }, payloads);

    assert.equal(res.error, 0);
    assert.equal(res.bloomDarkPassed, false, 'BLOOM_DISCARD_DARK discards dark HDR frames');
    assert.equal(res.bloomBrightPassed, true, 'BLOOM_DISCARD_DARK passes bright HDR frames');
    assert.equal(res.lightQuietPassed, false, 'DISCARD_QUIET discards quiet lightning states');
    assert.equal(res.lightActivePassed, true, 'DISCARD_QUIET passes active lightning states');
    assert.equal(res.subUnderPassed, true, 'SUBSURFACE_ONLY_DISPLAY renders y < 0');
    assert.equal(res.subAboveZeroPassed, false, 'SUBSURFACE_ONLY_DISPLAY discards y >= 0');
    assert.equal(res.aboveSkyPassed, false, 'DISABLE_ABOVE_SKY_DISPLAY discards y > 1');
    assert.equal(res.airSubPassed, false, 'DISABLE_SUBSURFACE_DISPLAY discards y < 0');
    assert.equal(res.airBandPassed, true, 'scene band renders air & terrain');
    assert(res.wideOuterVx > res.narrowOuterVx * 1.5, 'widened funnelSizeParam > 0.0 drives stronger outer swirl: ' + JSON.stringify(res));

    console.log('GPU fastpath variants, occlusion gates, subsurface/above-sky discards, and widened funnel checks passed:', JSON.stringify(res));
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });

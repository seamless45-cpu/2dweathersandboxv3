'use strict';

// End-to-end WebGL2 + live-app verification for:
// 1. Linear bright-pass lightning bloom (no / (1 + excess/240) knee cap)
// 2. Lightning channel absorption inside clouds, dust/smoke, and precipitation mist
// 3. Vorticity slider rename ('Vorticity'), 0..0.020 range, and tornado funnel condensation/vorticity scaling
// 4. Realistic powerlines: terrain-only placement, 240 m height scale, natural night lighting,
//    insulator-pinned 3-phase+shield wires, CG lightning attraction, EF1/EF2 tornado damage,
//    fault sparks/smoke/heat, and brush fire ignition under downed live lines.

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const MIME = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.glsl': 'text/plain',
  '.frag': 'text/plain',
  '.vert': 'text/plain',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

(async () => {
  const common = fs.readFileSync(path.join(ROOT, 'shaders', 'common.glsl'), 'utf8');
  const commonDisplay = fs.readFileSync(path.join(ROOT, 'shaders', 'commonDisplay.glsl'), 'utf8');
  const expand = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
    .replace('#include "common.glsl"', common)
    .replace('#include "commonDisplay.glsl"', commonDisplay);

  const isoSrc = expand('shaders/fragment/isolateBrightPartsShader.frag');
  const locSrc = expand('shaders/fragment/lightningLocationShader.frag');
  const bndSrc = expand('shaders/fragment/boundaryShader.frag');
  const dispSrc = expand('shaders/fragment/realisticDisplayShader.frag');

  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    const rel = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
    const filePath = path.join(ROOT, rel);
    if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    headless: true,
  });

  const consoleErrors = [];
  const pageErrors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('console', msg => {
      if (msg.type() !== 'error') return;
      const txt = msg.text();
      if (/getSoundingGraphImgUrl|scrapeTableData|ERR_CONNECTION_CLOSED/.test(txt)) return;
      consoleErrors.push(txt);
    });
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('.main-menu-submit') || typeof window.startSimulation === 'function', { timeout: 20000 });

    // Check help text on setup menu
    const helpCheck = await page.evaluate(() => document.body.innerHTML);
    assert.match(helpCheck, /<b>Power Line<\/b> places transmission pylons on terrain/);

    // 1) WebGL2 standalone GPU shader behavior checks
    const gpuReport = await page.evaluate(({ isoSrc, locSrc, bndSrc, dispSrc }) => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float'))
        throw new Error('EXT_color_buffer_float required');

      const vsSim = `#version 300 es
precision highp float;
uniform vec2 resolution, texelSize;
out vec2 fragCoord, texCoord, texCoordXmY0, texCoordXpY0, texCoordX0Ym, texCoordX0Yp, onScreenUV;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  texCoord = p;
  fragCoord = p * resolution;
  texCoordXmY0 = p - vec2(texelSize.x, 0.0);
  texCoordXpY0 = p + vec2(texelSize.x, 0.0);
  texCoordX0Ym = p - vec2(0.0, texelSize.y);
  texCoordX0Yp = p + vec2(0.0, texelSize.y);
  onScreenUV = p - 0.5;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
      const vsPost = `#version 300 es
precision highp float;
out vec2 texCoord;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  texCoord = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
      const compileProg = (vs, fs) => {
        const mk = (t, s) => {
          const sh = gl.createShader(t);
          gl.shaderSource(sh, s);
          gl.compileShader(sh);
          if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
            throw new Error(gl.getShaderInfoLog(sh));
          return sh;
        };
        const p = gl.createProgram();
        gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
        gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS))
          throw new Error(gl.getProgramInfoLog(p));
        return p;
      };
      const mkTex = (unit, intFmt, fmt, type, w, h, data, filter = gl.NEAREST) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, intFmt, w, h, 0, fmt, type, data);
        return t;
      };

      // A) Bloom brightness check: peak = 10000 -> (10000 - 1.05) * 0.02 = ~199.8 (NOT capped at ~5.8 by knee)
      const isoProg = compileProg(vsPost, isoSrc);
      mkTex(0, gl.RGBA32F, gl.RGBA, gl.FLOAT, 2, 2, new Float32Array([
        10000, 10000, 10000, 1,  0.85, 0.90, 1.0, 1,
        10000, 10000, 10000, 1,  0.85, 0.90, 1.0, 1,
      ]), gl.NEAREST);
      const isoOut = mkTex(2, gl.RGBA32F, gl.RGBA, gl.FLOAT, 2, 2, null);
      const isoFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, isoFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, isoOut, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      gl.useProgram(isoProg);
      gl.uniform1i(gl.getUniformLocation(isoProg, 'hdrTex'), 0);
      gl.viewport(0, 0, 2, 2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const isoPx = new Float32Array(8);
      gl.readPixels(0, 0, 2, 1, gl.RGBA, gl.FLOAT, isoPx);
      const isoErr = gl.getError();

      // B) Powerline lightning attraction in lightningLocationShader.frag
      const locProg = compileProg(vsSim, locSrc);
      const W = 64, H = 32;
      const precipFb = new Float32Array(W * H * 4);
      // Put a strong CG strike trigger at x=0.45 (col 28, row 20)
      const trigIdx = (20 * W + 28) * 4;
      precipFb[trigIdx] = 2.5; // > LIGHTNING_IC_MAX_INTENSITY
      precipFb[trigIdx + 1] = 2.0;
      const slotPrev = new Float32Array(6 * 2 * 4);
      const waterLoc = new Float32Array(W * H * 4);
      const baseLoc = new Float32Array(W * H * 4).fill(300.0);
      const rodData = new Float32Array(W * 4);
      const plData = new Float32Array(64 * 2 * 4);
      plData.set([0.46, 0.10, 0.56, 0.10], 0); // pylon at x=0.46
      plData.set([0.005, 0.055, 0.0, 0.0], 64 * 4);

      mkTex(0, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, precipFb);
      mkTex(1, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 2, slotPrev);
      mkTex(2, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, waterLoc);
      mkTex(3, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, baseLoc);
      mkTex(4, gl.RGBA32F, gl.RGBA, gl.FLOAT, W, 1, rodData);
      mkTex(5, gl.RGBA32F, gl.RGBA, gl.FLOAT, 64, 2, plData);
      const locOut = mkTex(6, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 2, null);
      const locFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, locFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, locOut, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      gl.useProgram(locProg);
      gl.uniform1i(gl.getUniformLocation(locProg, 'precipFeedbackTex'), 0);
      gl.uniform1i(gl.getUniformLocation(locProg, 'lightningDataTex'), 1);
      gl.uniform1i(gl.getUniformLocation(locProg, 'waterTex'), 2);
      gl.uniform1i(gl.getUniformLocation(locProg, 'baseTex'), 3);
      gl.uniform1i(gl.getUniformLocation(locProg, 'rodDataTex'), 4);
      gl.uniform1i(gl.getUniformLocation(locProg, 'powerLineDataTex'), 5);
      gl.uniform1i(gl.getUniformLocation(locProg, 'rodCount'), 0);
      gl.uniform1i(gl.getUniformLocation(locProg, 'powerLineCount'), 1);
      gl.uniform1f(gl.getUniformLocation(locProg, 'rodHeight'), 18.0);
      gl.uniform1f(gl.getUniformLocation(locProg, 'simHeightMeters'), 8000.0);
      gl.uniform1f(gl.getUniformLocation(locProg, 'dryLapse'), 10.0);
      gl.uniform1f(gl.getUniformLocation(locProg, 'iterNum'), 100.0);
      gl.uniform2f(gl.getUniformLocation(locProg, 'resolution'), W, H);
      gl.uniform2f(gl.getUniformLocation(locProg, 'texelSize'), 1 / W, 1 / H);
      gl.uniform4f(gl.getUniformLocation(locProg, 'artificialStrike'), 0.455, 0.65, 2.8, 1.0);
      gl.uniform1f(gl.getUniformLocation(locProg, 'artificialStrikeVariant'), 0.0);
      gl.uniform2f(gl.getUniformLocation(locProg, 'artificialExtras'), 0.0, -1.0);
      gl.uniform1i(gl.getUniformLocation(locProg, 'compactFeedback'), 0);
      gl.uniform1i(gl.getUniformLocation(locProg, 'fixedPointFeedback'), 0);
      gl.viewport(0, 0, 6, 2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const locRead = new Float32Array(6 * 2 * 4);
      gl.readPixels(0, 0, 6, 2, gl.RGBA, gl.FLOAT, locRead);

      // C) Boundary shader: tornado vorticity condensation scaling + powerline brush fire ignition
      const bndProg = compileProg(vsSim, bndSrc);
      const BW = 64, BH = 32;
      const bBase = new Float32Array(BW * BH * 4);
      const bWater = new Float32Array(BW * BH * 4);
      const bWall = new Int8Array(BW * BH * 4);
      const bLight = new Float32Array(BW * BH * 4);
      const bVort = new Float32Array(BW * BH * 4);
      const bZeroF = new Float32Array(BW * BH * 4);
      const bSound = new Float32Array(504 * 4);
      for (let i = 0; i < 504; i++) bSound[i * 4] = 300.0;
      for (let y = 0; y < BH; y++) {
        for (let x = 0; x < BW; x++) {
          const idx = (y * BW + x) * 4;
          bBase.set([0.0, 0.0, 0.0, 300.0], idx);
          bWater.set([3.0, 0.8, 0.0, 0.0], idx); // moist cloud / low rain
          bLight.set([500, 0, 0, 0], idx);
          if (y === 0) {
            bWall.set([1, 0, 0, 80], idx); // dry vegetated WALLTYPE_LAND
          } else {
            bWall.set([1, 1, y, 0], idx);
          }
        }
      }
      const bTor = new Float32Array(4 * 4);
      bTor.set([0.5, 1.0 / BH, 0.7, 0.6], 0);
      const bPl = new Float32Array(64 * 2 * 4);
      bPl.set([0.25, 1.0 / BH, 0.35, 1.0 / BH], 0);
      bPl.set([0.005, 0.06, 2.0, 1.0], 64 * 4); // severed & intensely arcing at x=0.25!

      mkTex(0, gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, bBase);
      mkTex(1, gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, bWater);
      mkTex(2, gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, bVort);
      mkTex(3, gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, BW, BH, bWall);
      mkTex(4, gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, bLight);
      mkTex(5, gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, bZeroF);
      mkTex(6, gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, bZeroF);
      mkTex(7, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 2, slotPrev);
      mkTex(11, gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 1, bTor);
      mkTex(13, gl.RGBA32F, gl.RGBA, gl.FLOAT, 64, 2, bPl);
      mkTex(15, gl.RGBA32F, gl.RGBA, gl.FLOAT, 504, 1, bSound);

      const outBase = mkTex(8, gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, null);
      const outWater = mkTex(9, gl.RGBA32F, gl.RGBA, gl.FLOAT, BW, BH, null);
      const outWall = mkTex(10, gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, BW, BH, null);
      const bFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, bFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outBase, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, outWater, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, outWall, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);

      const runBnd = (vortVal, iter) => {
        gl.useProgram(bndProg);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'baseTex'), 0);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'waterTex'), 1);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'vortForceTex'), 2);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'wallTex'), 3);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'lightTex'), 4);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'precipFeedbackTex'), 5);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'precipDepositionTex'), 6);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'lightningDataTex'), 7);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'tornadoDataTex'), 11);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'powerLineDataTex'), 13);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'soundingTex'), 15);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'tornadoCount'), 1);
        gl.uniform4f(gl.getUniformLocation(bndProg, 'tornadoFunnelSizes'), 0.5, 0, 0, 0);
        gl.uniform1i(gl.getUniformLocation(bndProg, 'powerLineCount'), 1);
        gl.uniform1f(gl.getUniformLocation(bndProg, 'vorticity'), vortVal);
        gl.uniform1f(gl.getUniformLocation(bndProg, 'dryLapse'), 10.0);
        gl.uniform2f(gl.getUniformLocation(bndProg, 'resolution'), BW, BH);
        gl.uniform2f(gl.getUniformLocation(bndProg, 'texelSize'), 1 / BW, 1 / BH);
        gl.uniform1f(gl.getUniformLocation(bndProg, 'iterNum'), iter);
        gl.bindFramebuffer(gl.FRAMEBUFFER, bFbo);
        gl.viewport(0, 0, BW, BH);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const baseOut = new Float32Array(BW * BH * 4);
        const wallOut = new Int8Array(BW * BH * 4);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.readPixels(0, 0, BW, BH, gl.RGBA, gl.FLOAT, baseOut);
        gl.readBuffer(gl.COLOR_ATTACHMENT2);
        gl.readPixels(0, 0, BW, BH, gl.RGBA_INTEGER, gl.BYTE, wallOut);
        return { baseOut, wallOut };
      };
      const lowVort = runBnd(0.005, 10.0);
      const highVort = runBnd(0.020, 10.0);
      // Sample skirt wind 7 cells outside tornado axis (x = 32 -> x = 39) at row y = 3
      const skirtIdx = (3 * BW + 39) * 4;
      let fireCellsNearArc = 0;
      for (let it = 1; it <= 120; it++) {
        const res = runBnd(0.005, it * 1.13);
        for (let x = 12; x <= 20; x++) {
          if (res.wallOut[x * 4] === 3) fireCellsNearArc++;
        }
        if (fireCellsNearArc > 0) break;
      }

      // D) Display night lighting check: powerline pylon pixel is naturally dark at night (sunAngle = 180 deg)
      const dispProg = compileProg(vsSim, dispSrc);
      const DW = 64, DH = 32;
      const dWater = new Float32Array(DW * DH * 4);
      const dBase = new Float32Array(DW * DH * 4);
      const dWall = new Int8Array(DW * DH * 4);
      const dLight = new Float32Array(DW * DH * 4);
      const dZero = new Float32Array(DW * DH * 4);
      for (let y = 0; y < DH; y++) {
        for (let x = 0; x < DW; x++) {
          const idx = (y * DW + x) * 4;
          dBase.set([0, 0, 0, 290], idx);
          dWall.set([1, y === 0 ? 0 : y, y, 0], idx);
          dLight.set([0.0, 0.0, 0.0, 0.0], idx); // pitch dark night
        }
      }
      const dPl = new Float32Array(64 * 2 * 4);
      dPl.set([0.5, 1.0 / DH, 0.65, 1.0 / DH], 0);
      dPl.set([0.005, 0.25, 0.0, 0.0], 64 * 4);
      mkTex(0, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, dBase);
      mkTex(1, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, dWater);
      mkTex(2, gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, DW, DH, dWall);
      mkTex(3, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, dLight);
      mkTex(4, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, dZero);
      mkTex(5, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, dZero);
      mkTex(6, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, dZero);
      mkTex(7, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, dZero);
      mkTex(8, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 2, slotPrev);
      mkTex(9, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, dZero);
      mkTex(10, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, 1, rodData);
      mkTex(11, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 5, new Float32Array(6 * 5 * 4));
      mkTex(12, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 1, 1, new Uint8Array([0, 0, 0, 255]));
      mkTex(13, gl.RGBA32F, gl.RGBA, gl.FLOAT, 64, 2, dPl);
      const dOut = mkTex(14, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, null);
      const dFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, dFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dOut, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      gl.useProgram(dispProg);
      for (const [u, v] of [['baseTex',0],['waterTex',1],['wallTex',2],['lightTex',3],['noiseTex',4],['surfaceTextureMap',5],['curlTex',6],['lightningTex',7],['lightningDataTex',8],['ambientLightTex',9],['rodDataTex',10],['lightningRenderStateTex',11],['lightningActiveTex',12],['powerLineDataTex',13],['rodCount',0],['powerLineCount',1],['lightningBloomEnabled',0]])
        gl.uniform1i(gl.getUniformLocation(dispProg, u), v);
      gl.uniform2f(gl.getUniformLocation(dispProg, 'resolution'), DW, DH);
      gl.uniform2f(gl.getUniformLocation(dispProg, 'texelSize'), 1 / DW, 1 / DH);
      gl.uniform2f(gl.getUniformLocation(dispProg, 'aspectRatios'), 2.0, 2.0);
      gl.uniform3f(gl.getUniformLocation(dispProg, 'view'), 0, 0, 1);
      gl.uniform4f(gl.getUniformLocation(dispProg, 'cursor'), 0, 0, 0, 0);
      gl.uniform1f(gl.getUniformLocation(dispProg, 'sunAngle'), Math.PI); // midnight
      gl.uniform1f(gl.getUniformLocation(dispProg, 'minShadowLight'), 0.03);
      gl.uniform1f(gl.getUniformLocation(dispProg, 'iterNum'), 50.0);
      gl.uniform1f(gl.getUniformLocation(dispProg, 'cellHeight'), 40.0);
      gl.uniform1f(gl.getUniformLocation(dispProg, 'dryLapse'), 10.0);
      gl.viewport(0, 0, DW, DH);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const dPx = new Float32Array(DW * DH * 4);
      gl.readPixels(0, 0, DW, DH, gl.RGBA, gl.FLOAT, dPx);
      // Sample pylon body pixel at x=32 (0.5), y=3 (above base plinth, below beacon)
      const pylonNightPx = [...dPx.slice((3 * DW + 32) * 4, (3 * DW + 32) * 4 + 4)];

      // E) Lightning channel cloud / precip / smoke absorption check
      const clearWater = new Float32Array(DW * DH * 4);
      const denseWater = new Float32Array(DW * DH * 4);
      for (let i = 0; i < DW * DH; i++) {
        denseWater[i * 4 + 1] = 0.65; // cloud
        denseWater[i * 4 + 2] = 0.35; // precip
        denseWater[i * 4 + 3] = 0.45; // smoke/dust
      }
      const cgSlot = new Float32Array(48);
      cgSlot.set([0.5, 0.85, 100.0, 2.2], 0);
      cgSlot.set([0.5, 0.0, 0.0, 0.0], 24);
      mkTex(8, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 2, cgSlot);
      const activeYes = new Uint8Array([255, 0, 0, 255]);
      mkTex(12, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 1, 1, activeYes);
      const rsArr = new Float32Array(6 * 5 * 4);
      rsArr.set([0.55, 18.0, 0.55, 1.0], 0);
      mkTex(11, gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 5, rsArr);
      mkTex(13, gl.RGBA32F, gl.RGBA, gl.FLOAT, 64, 2, new Float32Array(64 * 2 * 4));
      gl.uniform1i(gl.getUniformLocation(dispProg, 'powerLineCount'), 0);
      gl.uniform1f(gl.getUniformLocation(dispProg, 'sunAngle'), 0.4);
      gl.uniform1f(gl.getUniformLocation(dispProg, 'iterNum'), 102.75);
      // Put synthetic bolt texture brightness = 1.0 everywhere so channel radiance reads cleanly
      mkTex(7, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, new Float32Array(DW * DH * 4).fill(1.0));
      gl.uniform1f(gl.getUniformLocation(dispProg, 'originalBoltBottomU'), 0.5);

      const sampleBolt = (wArr) => {
        mkTex(1, gl.RGBA32F, gl.RGBA, gl.FLOAT, DW, DH, wArr);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dFbo);
        gl.viewport(0, 0, DW, DH);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const px = new Float32Array(DW * DH * 4);
        gl.readPixels(0, 0, DW, DH, gl.RGBA, gl.FLOAT, px);
        const idx = (Math.floor(DH * 0.5) * DW + Math.floor(DW * 0.5)) * 4;
        return Math.max(px[idx], px[idx + 1], px[idx + 2]);
      };
      const clearBoltPeak = sampleBolt(clearWater);
      const denseBoltPeak = sampleBolt(denseWater);

      return {
        bloomAt10000: isoPx[0],
        skyBloom: isoPx[4],
        isoErr,
        attractedStrikeX: locRead[0],
        lowVortSkirtVx: lowVort.baseOut[skirtIdx],
        highVortSkirtVx: highVort.baseOut[skirtIdx],
        fireCellsNearArc,
        pylonNightPx,
        clearBoltPeak,
        denseBoltPeak,
        glError: gl.getError(),
      };
    }, { isoSrc, locSrc, bndSrc, dispSrc });

    console.log('GPU FEATURE VERIFICATION:', JSON.stringify(gpuReport, null, 2));
    assert.strictEqual(gpuReport.glError, 0, 'WebGL error must be 0');
    // Linear bloom at peak 10000 is (10000 - 1.05) * 0.02 = 199.979 (the old > 200 bound
    // was off by that arithmetic). 199.5 still fails if the knee caps it near 5.8.
    assert(gpuReport.bloomAt10000 > 199.5, 'Expected linear bright bloom > 199.5 without 240 knee cap, got ' + gpuReport.bloomAt10000);
    assert.strictEqual(gpuReport.skyBloom, 0, 'Sky below 1.05 must have 0 bloom');
    assert(Math.abs(gpuReport.attractedStrikeX - 0.46) < 0.002, 'CG strike must attract to pylon at 0.46, got ' + gpuReport.attractedStrikeX);
    assert(Math.abs(gpuReport.highVortSkirtVx) > Math.abs(gpuReport.lowVortSkirtVx) * 1.15,
      'Higher vorticity must expand & strengthen tornado skirt velocity');
    assert(gpuReport.fireCellsNearArc > 0, 'Downed live powerline must ignite brush fire on dry land');
    assert(gpuReport.pylonNightPx[0] < 0.06 && gpuReport.pylonNightPx[1] < 0.06,
      'Powerline tower must remain dark at night instead of glowing brightly, got ' + gpuReport.pylonNightPx);
    assert(gpuReport.clearBoltPeak > gpuReport.denseBoltPeak * 10.0,
      'Lightning channel must be strongly absorbed in clouds/rain/dust, got clear=' + gpuReport.clearBoltPeak + ' dense=' + gpuReport.denseBoltPeak);

    // 2) Live app boot + UI + interaction E2E checks
    await page.click('.main-menu-submit');
    await page.waitForFunction(
      () => !document.getElementById('IntroScreen') &&
            !document.body.classList.contains('is-loading') &&
            !!document.querySelector('.dg .property-name'),
      { timeout: 60000 }
    );
    // Dismiss the SwiftShader software-renderer warning banner so bottom-screen canvas clicks aren't intercepted
    await page.evaluate(() => {
      document.querySelector('#softwareRendererWarning button')?.click();
    });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.mouse.click(300, 500);
    await page.waitForFunction(() => document.body.classList.contains('simulation-started'), { timeout: 15000 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    const uiCheck = await page.evaluate(() => {
      const names = [...document.querySelectorAll('.dg .property-name')].map(el => el.textContent.trim());
      const vortRow = [...document.querySelectorAll('.dg li')].find(li => {
        const nm = li.querySelector('.property-name');
        return nm && nm.textContent.trim() === 'Vorticity';
      });
      const vortInput = vortRow ? vortRow.querySelector('input') : null;
      return {
        hasVorticity: names.includes('Vorticity'),
        hasOldTornadoRate: names.some(n => n.includes('Tornado Rate')),
        defaultVorticity: vortInput ? Number(vortInput.value) : null,
      };
    });
    assert.strictEqual(uiCheck.hasVorticity, true);
    assert.strictEqual(uiCheck.hasOldTornadoRate, false);
    assert.strictEqual(uiCheck.defaultVorticity, 0.005);

    // Helper: stamp the active brush at (x, y) and wait until at least one GPU simulation step advances simDateTime
    async function stampForSimTick(x, y) {
      const t0 = await page.evaluate(() => simDateTime.getTime());
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.waitForFunction(prev => simDateTime.getTime() !== prev, t0, { timeout: 15000 });
      await page.mouse.up();
    }

    // Stamp solid land islands at x=200 and x=360 (y=674 is inside ground band; brushSize=20 paints a ~13px mound)
    await page.locator('.dg select').first().selectOption('TOOL_WALL_LAND');
    await stampForSimTick(200, 674);
    await stampForSimTick(360, 674);

    // Select Power Line tool and plant 2 pylons + 1 connecting span at ground level
    await page.locator('.dg select').first().selectOption('TOOL_POWER_LINE');
    await page.mouse.click(200, 660);
    await page.mouse.click(360, 660);
    // Pylon placement reads the ground column asynchronously, so the status lands a few frames
    // (seconds on SwiftShader) after the click. Poll for it rather than reading once.
    const readPowerLineStatus = () => page.evaluate(() => {
      const row = [...document.querySelectorAll('.dg li')].find(li => li.querySelector('.property-name')?.textContent.trim() === 'Power Lines');
      return row ? row.querySelector('input')?.value : null;
    });
    let plStatus = null;
    for (let i = 0; i < 80; i++) {
      plStatus = await readPowerLineStatus();
      if (plStatus && /^2 \(1 span/.test(plStatus)) break;
      await page.waitForTimeout(250);
    }
    console.log('LIVE APP POWER LINE STATUS:', plStatus);
    assert(plStatus && /^2 \(1 span/.test(plStatus), 'Expected 2 pylons and 1 span in live app, got ' + plStatus);

    // Stamp water at x=600 and confirm Power Line refuses placement on open water
    await page.locator('.dg select').first().selectOption('TOOL_WALL_SEA');
    await stampForSimTick(600, 674);
    await page.locator('.dg select').first().selectOption('TOOL_POWER_LINE');
    await page.mouse.click(600, 660);
    // A refusal is silent and also lands after the async ground read, so give it time to settle.
    await page.waitForTimeout(8000);
    const plAfterWaterClick = await readPowerLineStatus();
    console.log('LIVE APP AFTER WATER CLICK:', plAfterWaterClick);
    assert.strictEqual(plAfterWaterClick, plStatus, 'Power Line must NOT place a pylon on open water');

    // Switch vorticity slider to 0.020 in live UI and place a tornado on the pylon at x=200 to verify tornado-line trip/fault
    const vortMax = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.dg li')].find(li => li.querySelector('.property-name')?.textContent.trim() === 'Vorticity');
      const inp = row.querySelector('input');
      inp.value = '0.02';
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return Number(inp.value);
    });
    assert.strictEqual(vortMax, 0.02);

    await page.locator('.dg select').first().selectOption('TOOL_TORNADO');
    await page.mouse.click(200, 665);
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('.dg li')].find(li => li.querySelector('.property-name')?.textContent.trim() === 'Power Lines');
      return row && /fault/.test(row.querySelector('input')?.value || '');
    }, { timeout: 15000 });
    const plFaultStatus = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.dg li')].find(li => li.querySelector('.property-name')?.textContent.trim() === 'Power Lines');
      return row ? row.querySelector('input')?.value : null;
    });
    console.log('LIVE APP AFTER TORNADO HIT:', plFaultStatus);
    assert(plFaultStatus && /fault/.test(plFaultStatus), 'Expected tornado to trip/fault the live power line, got ' + plFaultStatus);

    assert.strictEqual(consoleErrors.length, 0, 'Console errors: ' + consoleErrors.join('; '));
    assert.strictEqual(pageErrors.length, 0, 'Page errors: ' + pageErrors.join('; '));
    console.log('ALL E2E GPU + LIVE APP REWORK CHECKS PASSED WITH 0 ERRORS');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(err => { console.error(err); process.exit(1); });

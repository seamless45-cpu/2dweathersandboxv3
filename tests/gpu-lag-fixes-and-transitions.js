// WebGL2 SwiftShader GPU + live browser E2E verification for:
//   1. lightningEventShader.frag `superboltOnly` gate
//   2. tornadoGateShader.frag clear-sky / shallow-cloud / maxScanRow gate
//   3. boundaryShader.frag sloped-shoreline VERT_DISTANCE waterspout/tornado resolution
//   4. Full app boot + multi-frame render loop via HTTP with zero console/WebGL errors
//
// Usage: node tests/gpu-lag-fixes-and-transitions.js

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.glsl': 'text/plain; charset=utf-8',
  '.frag': 'text/plain; charset=utf-8',
  '.vert': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg'
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
      const fullPath = path.resolve(ROOT, rel);
      if (!fullPath.startsWith(ROOT)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(fullPath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: 'http://127.0.0.1:' + addr.port });
    });
  });
}

(async () => {
  const common = fs.readFileSync(path.join(ROOT, 'shaders', 'common.glsl'), 'utf8');
  const loadShader = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace('#include "common.glsl"', common);
  const shaders = {
    lightningEvent: loadShader('shaders/fragment/lightningEventShader.frag'),
    tornadoGate: loadShader('shaders/fragment/tornadoGateShader.frag'),
    boundary: loadShader('shaders/fragment/boundaryShader.frag')
  };

  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  });

  const { server, url } = await startStaticServer();
  try {
    // 1. Unit GPU shader checks
    const page = await browser.newPage();
    const shaderResults = await page.evaluate(async (s) => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float'))
        throw new Error('WebGL2 float color targets unavailable');

      const vs = `#version 300 es
precision highp float;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
      function compile(type, src) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
          throw new Error(gl.getShaderInfoLog(sh));
        return sh;
      }
      function prog(fragSrc) {
        const p = gl.createProgram();
        gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragSrc));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS))
          throw new Error(gl.getProgramInfoLog(p));
        return p;
      }
      function makeTex(internal, format, type, w, h, data) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
        return t;
      }
      function waitQuery(q) {
        return new Promise((resolve) => {
          function tick() {
            if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
              const res = gl.getQueryParameter(q, gl.QUERY_RESULT);
              gl.deleteQuery(q);
              resolve(res);
            } else {
              setTimeout(tick, 1);
            }
          }
          tick();
        });
      }

      // (A) lightningEventShader superboltOnly predicate
      const eventProg = prog(s.lightningEvent);
      const lTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 6, 2, null);
      const eTarget = makeTex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 1, 1, null);
      const eFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, eFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, eTarget, 0);

      async function runEventQuery(slots, afterIter, superboltOnly) {
        const buf = new Float32Array(6 * 2 * 4);
        slots.forEach((slot, i) => {
          buf[i * 4 + 2] = slot.start;
          buf[(6 + i) * 4 + 3] = slot.classVal;
        });
        gl.bindTexture(gl.TEXTURE_2D, lTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 6, 2, gl.RGBA, gl.FLOAT, buf);
        gl.bindFramebuffer(gl.FRAMEBUFFER, eFbo);
        gl.viewport(0, 0, 1, 1);
        gl.colorMask(false, false, false, false);
        gl.useProgram(eventProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, lTex);
        gl.uniform1i(gl.getUniformLocation(eventProg, 'lightningDataTex'), 0);
        gl.uniform1f(gl.getUniformLocation(eventProg, 'afterIteration'), afterIter);
        gl.uniform1i(gl.getUniformLocation(eventProg, 'superboltOnly'), superboltOnly ? 1 : 0);
        const q = gl.createQuery();
        gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.endQuery(gl.ANY_SAMPLES_PASSED);
        gl.colorMask(true, true, true, true);
        gl.flush();
        return waitQuery(q);
      }

      const normalOnly = [{ start: 10, classVal: 0.0 }];
      const withSuperbolt = [{ start: 10, classVal: 0.0 }, { start: 12, classVal: 1.0 }];
      const eventNormalAll = await runEventQuery(normalOnly, 5, false);
      const eventNormalSuperOnly = await runEventQuery(normalOnly, 5, true);
      const eventSuperSuperOnly = await runEventQuery(withSuperbolt, 5, true);

      // (B) tornadoGateShader predicate
      const gateProg = prog(s.tornadoGate);
      const Wg = 16, Hg = 20;
      const gWaterTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, Wg, Hg, null);
      const gTarget = makeTex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, Wg, 1, null);
      const gFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, gFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gTarget, 0);

      async function runTornadoGate(cloudVal, cloudRow, maxScanRow) {
        const wData = new Float32Array(Wg * Hg * 4);
        if (cloudVal > 0) wData[(cloudRow * Wg + 7) * 4 + 1] = cloudVal;
        gl.bindTexture(gl.TEXTURE_2D, gWaterTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, Wg, Hg, gl.RGBA, gl.FLOAT, wData);
        gl.bindFramebuffer(gl.FRAMEBUFFER, gFbo);
        gl.viewport(0, 0, Wg, 1);
        gl.colorMask(false, false, false, false);
        gl.useProgram(gateProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, gWaterTex);
        gl.uniform1i(gl.getUniformLocation(gateProg, 'waterTex'), 0);
        gl.uniform2i(gl.getUniformLocation(gateProg, 'simSize'), Wg, Hg);
        gl.uniform1i(gl.getUniformLocation(gateProg, 'maxScanRow'), maxScanRow);
        const q = gl.createQuery();
        gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.endQuery(gl.ANY_SAMPLES_PASSED);
        gl.colorMask(true, true, true, true);
        gl.flush();
        return waitQuery(q);
      }

      const gateClear = await runTornadoGate(0.0, 5, Hg);
      const gateShallow = await runTornadoGate(0.35, 5, Hg);
      const gateDeepInRange = await runTornadoGate(0.55, 8, 12);
      const gateAboveCrop = await runTornadoGate(0.55, 15, 12);

      // (C) boundaryShader sloped-shoreline VERT_DISTANCE waterspout resolution
      const vsBnd = `#version 300 es
precision highp float;uniform vec2 texelSize;out vec2 fragCoord,texCoord,texCoordXmY0,texCoordX0Ym,texCoordXpY0,texCoordX0Yp,texCoordXmYp,texCoordXpYm;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);texCoord=p;fragCoord=p/texelSize;texCoordXmY0=p-vec2(texelSize.x,0);texCoordX0Ym=p-vec2(0,texelSize.y);texCoordXpY0=p+vec2(texelSize.x,0);texCoordX0Yp=p+vec2(0,texelSize.y);texCoordXmYp=p+vec2(-texelSize.x,texelSize.y);texCoordXpYm=p+vec2(texelSize.x,-texelSize.y);gl_Position=vec4(p*2.-1.,0,1);}`;
      const bndProg = (() => {
        const p = gl.createProgram();
        gl.attachShader(p, compile(gl.VERTEX_SHADER, vsBnd));
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, s.boundary));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS))
          throw new Error(gl.getProgramInfoLog(p));
        return p;
      })();

      const W = 16, H = 12;
      const base = new Float32Array(W * H * 4), water = new Float32Array(W * H * 4), wall = new Int8Array(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        base.set([0.05, 0.0, 0.01, 290 + y * 0.2], idx);
        water.set([4.0, 0.4, 0.0, 0.0], idx);
        // Surface wall at y=1, air at y>=2. Give y=2..H-1 proper VERT_DISTANCE = y-1
        // so when baseY shifts 1 cell higher over a slope (root = (axis, 2)),
        // rootWall[VERT_DISTANCE] == 1 resolves down to surface y=1!
        wall.set([y < 2 ? 2 : 1, y < 2 ? 0 : 2, y < 2 ? (1 - y) : (y - 1), 40], idx);
      }
      const bTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, base);
      const wTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, water);
      const wlTex = makeTex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, wall);
      const vTex = makeTex(gl.RG32F, gl.RG, gl.FLOAT, W, H, null);
      const ltTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4));
      const fbTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4));
      const depTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4));
      const sndData = new Float32Array(504 * 4 * 4);
      const sndTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 504, 4, sndData);
      const rodTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 64, 1, new Float32Array(64 * 4));
      const torData = new Float32Array(4 * 4);
      // Set baseY = 3/H so root sits at y=2 (1 air cell above y=1 surface, simulating a sloped shoreline!)
      torData.set([8.5 / W, 3 / H, 0.8, 9 / H], 0);
      const torTex = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 1, torData);

      const outBase = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, null);
      const outWater = makeTex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, null);
      const outWall = makeTex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, null);
      const bFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, bFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outBase, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, outWater, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, outWall, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);

      function runBoundary(surfaceType) {
        for (let x = 0; x < W; x++) wall[(1 * W + x) * 4] = surfaceType;
        gl.bindTexture(gl.TEXTURE_2D, wlTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA_INTEGER, gl.BYTE, wall);
        gl.bindFramebuffer(gl.FRAMEBUFFER, bFbo);
        gl.viewport(0, 0, W, H);
        gl.useProgram(bndProg);
        const loc = (n) => gl.getUniformLocation(bndProg, n);
        gl.uniform2f(loc('resolution'), W, H);
        gl.uniform2f(loc('texelSize'), 1 / W, 1 / H);
        for (const [n, v] of [['dryLapse',10],['evapHeat',.1],['vorticity',.005],['waterEvaporation',0],['landEvaporation',0],['waterWeight',.001],['sunAngle',0],['iterNum',1],['dynamicWaterTemperature',0],['rodHeight',4.0],['vaporIntensity01',0.0],['vaporTipRadiusCells',2.0]])
          gl.uniform1f(loc(n), v);
        gl.uniform1i(loc('allowCaves'), 0);
        gl.uniform1i(loc('rodCount'), 0);
        gl.uniform1i(loc('tornadoCount'), 1);
        for (const [n, t, u] of [['baseTex',bTex,0],['waterTex',wTex,1],['vortForceTex',vTex,2],['wallTex',wlTex,3],['lightTex',ltTex,4],['precipFeedbackTex',fbTex,5],['precipDepositionTex',depTex,6],['soundingTex',sndTex,7],['rodDataTex',rodTex,10],['tornadoDataTex',torTex,11]]) {
          gl.activeTexture(gl.TEXTURE0 + u);
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.uniform1i(loc(n), u);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const wOut = new Float32Array(W * H * 4);
        gl.readBuffer(gl.COLOR_ATTACHMENT1);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, wOut);
        // Inspect air cell y=3 right at the funnel tip
        return { mist: wOut[(3 * W + 8) * 4 + 2], smoke: wOut[(3 * W + 8) * 4 + 3] };
      }

      const slopedWater = runBoundary(2);
      const slopedLand = runBoundary(1);
      return {
        eventNormalAll, eventNormalSuperOnly, eventSuperSuperOnly,
        gateClear, gateShallow, gateDeepInRange, gateAboveCrop,
        slopedWater, slopedLand, error: gl.getError()
      };
    }, shaders);

    assert.strictEqual(shaderResults.error, 0);
    assert.strictEqual(shaderResults.eventNormalAll, 1, 'normal flash triggers when superboltOnly=false');
    assert.strictEqual(shaderResults.eventNormalSuperOnly, 0, 'normal flash skipped when superboltOnly=true');
    assert.strictEqual(shaderResults.eventSuperSuperOnly, 1, 'superbolt passes when superboltOnly=true');
    assert.strictEqual(shaderResults.gateClear, 0, 'clear sky passes 0 samples');
    assert.strictEqual(shaderResults.gateShallow, 0, 'shallow cloud (<0.48) passes 0 samples');
    assert.strictEqual(shaderResults.gateDeepInRange, 1, 'deep cloud (>=0.48) in range triggers tornado scan');
    assert.strictEqual(shaderResults.gateAboveCrop, 0, 'cloud above maxScanRow is ignored cleanly');
    assert(shaderResults.slopedWater.mist > 0.01 && Math.abs(shaderResults.slopedWater.smoke) < 1e-6,
      'sloped shoreline over water injects mist, not smoke: ' + JSON.stringify(shaderResults.slopedWater));
    assert(shaderResults.slopedLand.smoke > 0.01 && Math.abs(shaderResults.slopedLand.mist) < 1e-6,
      'sloped shoreline over land injects smoke, not mist: ' + JSON.stringify(shaderResults.slopedLand));
    console.log('PASS GPU shader checks:', JSON.stringify(shaderResults));

    // 2. Full app boot + simulation E2E over HTTP
    const appPage = await browser.newPage({ viewport: { width: 640, height: 360 } });
    const errors = [];
    await appPage.route('**/*', (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith(url) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:'))
        return route.continue();
      return route.fulfill({ status: 204, body: '' });
    });
    appPage.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    appPage.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!text.includes('Sounding graph') && !text.includes('getSoundingGraphImgUrl'))
          errors.push('console.error: ' + text);
      }
    });
    await appPage.goto(url, { waitUntil: 'domcontentloaded' });
    await appPage.evaluate(() => {
      document.getElementById('simResSelX').value = '400';
      document.getElementById('simResSelY').value = '150';
      if (typeof updateSetupSliders === 'function') updateSetupSliders();
    });
    await appPage.click('#startBtn .main-menu-submit');
    await appPage.waitForFunction(() => {
      return !document.getElementById('loadingScreen') &&
        !document.body.classList.contains('is-loading') &&
        typeof frameNum === 'number' && frameNum >= 2;
    }, { timeout: 60000 });
    // Dismiss software renderer banner if present, then click #mainCanvas to leave
    // terrain setup mode and start the live simulation loop.
    await appPage.evaluate(() => {
      document.getElementById('softwareRendererWarning')?.remove();
      const canvas = document.getElementById('mainCanvas');
      canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, clientX: 200, clientY: 180 }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true, clientX: 200, clientY: 180 }));
    });
    await appPage.waitForFunction(() => document.body.classList.contains('simulation-started'), { timeout: 30000 });
    // Toggle "Show Sounding Graph" via dat.GUI, move pointer onto the canvas,
    // and switch to a mobile portrait viewport to verify fenced column PBOs paint
    // #graphCanvas cleanly without WebGL errors.
    await appPage.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('.dg input[type="checkbox"]'));
      for (const inp of inputs) {
        const nameEl = inp.closest('.cr')?.querySelector('.property-name');
        if (nameEl && nameEl.textContent.trim() === 'Show Sounding Graph') {
          inp.click();
          break;
        }
      }
    });
    await appPage.setViewportSize({ width: 390, height: 844 });
    await appPage.mouse.move(195, 422);
    const startFrame = await appPage.evaluate(() => frameNum);
    await appPage.waitForFunction((f0) => {
      const gc = document.getElementById('graphCanvas');
      if (!gc || gc.style.display !== 'block' || typeof frameNum !== 'number' || frameNum < f0 + 3)
        return false;
      const ctx = gc.getContext('2d');
      const data = ctx.getImageData(0, 0, Math.min(16, gc.width), Math.min(16, gc.height)).data;
      for (let i = 3; i < data.length; i += 4)
        if (data[i] > 0) return true;
      return false;
    }, startFrame, { timeout: 60000 });
    const canvasInfo = await appPage.evaluate(() => {
      const c = document.getElementById('mainCanvas');
      const gc = document.getElementById('graphCanvas');
      return {
        width: c.width,
        height: c.height,
        frameNum,
        inFlightFences: typeof gpuFrameFences !== 'undefined' ? gpuFrameFences.length : -1,
        hasTornadoGate: Boolean(typeof tornadoGate !== 'undefined' && tornadoGate),
        graphDisplay: gc ? gc.style.display : 'none',
        glError: gl ? gl.getError() : -1
      };
    });
    assert(canvasInfo.width > 0 && canvasInfo.height > 0 && canvasInfo.frameNum >= startFrame + 3);
    assert(canvasInfo.inFlightFences >= 0 && canvasInfo.inFlightFences <= 2,
      'frame pacing keeps <= 2 fences in flight, got ' + canvasInfo.inFlightFences);
    assert(canvasInfo.hasTornadoGate, 'tornadoGate initialized');
    assert.strictEqual(canvasInfo.graphDisplay, 'block', 'sounding graph became visible and painted');
    assert.strictEqual(canvasInfo.glError, 0, 'WebGL error during live loop: ' + canvasInfo.glError);
    assert.strictEqual(errors.length, 0, 'unexpected browser errors: ' + errors.join(' | '));
    console.log('PASS Full browser SwiftShader E2E boot & render:', JSON.stringify(canvasInfo));
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

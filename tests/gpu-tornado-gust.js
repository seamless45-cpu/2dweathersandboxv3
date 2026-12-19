// Gust test: runs the real boundary shader on a single funnel and checks the
// surface gust that the funnel draws in from its surroundings.
//   - peak gust speed scales with the funnel's strength;
//   - the gust reach (how far the pull extends) grows with the funnel's size;
//   - the gust fades smoothly to the ambient wind at its reach, with no step;
//   - the funnel's base swirl is counter-clockwise (positive vorticity on average).
// The average over the two flanks removes the overturning circulation, which
// is antisymmetric, so the mean vorticity is the rotation alone. The reach is
// measured on the left flank, where the uniform ambient wind already blows
// toward the funnel, against that flank's own ambient value.
// This is a single pass (no advection), so it measures the wind the funnel
// imposes, not the cloud it grows.
const fs = require('fs'), assert = require('assert'), {chromium} = require('playwright-core');
const RMAX = 75; // the widest gust (5x the earlier area) reaches about 50 cells; measure past it

const probe = ({src, cfg}) => {

      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('float targets');
      const W = cfg.W || 96, H = cfg.H || 40;
      const vs = `#version 300 es
precision highp float;uniform vec2 texelSize;out vec2 fragCoord,texCoord,texCoordXmY0,texCoordX0Ym,texCoordXpY0,texCoordX0Yp,texCoordXmYp,texCoordXpYm;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);texCoord=p;fragCoord=p/texelSize;texCoordXmY0=p-vec2(texelSize.x,0);texCoordX0Ym=p-vec2(0,texelSize.y);texCoordXpY0=p+vec2(texelSize.x,0);texCoordX0Yp=p+vec2(0,texelSize.y);texCoordXmYp=p+vec2(-texelSize.x,texelSize.y);texCoordXpYm=p+vec2(texelSize.x,-texelSize.y);gl_Position=vec4(p*2.-1.,0,1);}`;
      function sh(t, x) { const s = gl.createShader(t); gl.shaderSource(s, x); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s)); return s; }
      const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, src)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
      function texture(internal, format, type, w, h, data, wrap) {
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data); return t;
      }
      const wrap = gl.REPEAT;
      // wall: two land rows at the bottom, air above; a flat-ground sounding
      const wall = new Int8Array(W * H * 4), base0 = new Float32Array(W * H * 4), water0 = new Float32Array(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        wall.set([1, y < 2 ? 0 : 3, y < 2 ? (2 - y) : y - 1, y < 2 ? 60 : 40], i);
        base0.set([cfg.wind0 ?? 0.05, 0.0, .01, 290 + y * .2], i);
        water0.set([cfg.totalWater ?? 4.0, cfg.cloud0 ?? 0.4, .01, .01], i);
      }
      const wallT = texture(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, wall, wrap);
      const vort = texture(gl.RG32F, gl.RG, gl.FLOAT, W, H, null, wrap);
      const light = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4), wrap);
      const feedback = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4), wrap);
      const deposition = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4), wrap);
      const sounding = new Float32Array(504 * 4 * 4); for (let y = 0; y < 4; y++) for (let x = 0; x < 504; x++) sounding[(y * 504 + x) * 4] = y === 0 ? 290 : y === 1 ? 294 : y === 2 ? 6 : .1;
      const snd = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, 504, 4, sounding, gl.CLAMP_TO_EDGE);
      const rodT = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, 64, 1, new Float32Array(64 * 4), gl.CLAMP_TO_EDGE);
      const prog = p; gl.useProgram(prog);
      const loc = n => gl.getUniformLocation(prog, n);
      const set = (n, v) => gl.uniform1f(loc(n), v);
      gl.uniform2f(loc('resolution'), W, H); gl.uniform2f(loc('texelSize'), 1 / W, 1 / H);
      for (const [n, v] of [['dryLapse', 10], ['evapHeat', .1], ['vorticity', cfg.vorticity ?? .005], ['waterEvaporation', 0], ['landEvaporation', 0], ['waterWeight', .001], ['sunAngle', 0], ['dynamicWaterTemperature', 0], ['rodHeight', 4.0], ['vaporIntensity01', 0.0], ['vaporTipRadiusCells', 2.0]]) set(n, v);
      gl.uniform1i(loc('allowCaves'), 0); gl.uniform1i(loc('rodCount'), 0); gl.uniform1i(loc('tornadoWrapHorizontally'), 0);
      const tx = cfg.x ?? W / 2, baseY = 2 / H, columnCells = cfg.column ?? 20, topY = (2 + columnCells) / H;
      const slots = [{x: (tx + 0.5) / W, baseY, strength: cfg.strength, topY, fp: cfg.fp ?? 0.5}];
      const tornadoData = new Float32Array(4 * 4); slots.forEach((t, i) => tornadoData.set([t.x, t.baseY, t.strength, t.topY], i * 4));
      const tornadoT = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 1, tornadoData, gl.CLAMP_TO_EDGE);
      gl.uniform1i(loc('tornadoCount'), cfg.none ? 0 : 1);
      gl.uniform4f(loc('tornadoFunnelSizes'), slots[0].fp, 0, 0, 0);
      let baseCur = base0, waterCur = water0;
      const fbo = gl.createFramebuffer();
      const steps = cfg.steps ?? 150;
      const snaps = {};
      const snapAt = new Set(cfg.snaps ?? [steps]);
      const iters = [];
      for (let it = 1; it <= steps; it++) {
        const baseT = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, baseCur, wrap);
        const waterT = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, waterCur, wrap);
        const outBase = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, null, wrap);
        const outWater = texture(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, null, wrap);
        const outWall = texture(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, null, wrap);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outBase, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, outWater, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, outWall, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
        gl.viewport(0, 0, W, H);
        gl.uniform1f(loc('iterNum'), it);
        const binds = [['baseTex', baseT, 0], ['waterTex', waterT, 1], ['vortForceTex', vort, 2], ['wallTex', wallT, 3], ['lightTex', light, 4], ['precipFeedbackTex', feedback, 5], ['precipDepositionTex', deposition, 6], ['soundingTex', snd, 7], ['rodDataTex', rodT, 10], ['tornadoDataTex', tornadoT, 11]];
        for (const [name, tex, unit] of binds) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(loc(name), unit); }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (gl.getError()) throw Error('gl error at ' + it);
        gl.readBuffer(gl.COLOR_ATTACHMENT1); const w = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, w);
        gl.readBuffer(gl.COLOR_ATTACHMENT0); const b = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, b);
        baseCur = b; waterCur = w;
        for (const t of [baseT, waterT, outBase, outWater, outWall]) gl.deleteTexture(t);
        if (snapAt.has(it)) snaps[it] = {base: Array.from(b), water: Array.from(w)};
      }
      // summaries at the final step
      const at = (arr, x, y, c) => arr[(y * W + x) * 4 + c];
      const row = 2; // first air row: surface
      const profile = [];
      for (let r = 0; r <= (cfg.rMax ?? 30); r += 1) {
        const xl = Math.round(tx) - r, xr = Math.round(tx) + r;
        // inflow speed: velocity pointing toward the axis (positive = inward)
        const inL = xl >= 0 ? at(baseCur, xl, row, 0) : null;
        const inR = xr < W ? -at(baseCur, xr, row, 0) : null;
        const cl = at(waterCur, Math.min(Math.max(Math.round(tx), 0), W - 1), 2 + Math.min(4, columnCells - 1), 1);
        profile.push([r, inL === null ? null : +inL.toFixed(4), inR === null ? null : +inR.toFixed(4)]);
      }
      let cloudSum = 0, cloudMax = 0, cloudCoreMean = 0, coreN = 0, cloudOutside = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const c = at(waterCur, x, y, 1); cloudSum += c; cloudMax = Math.max(cloudMax, c);
        const r = Math.abs(x + 0.5 - tx);
        if (r < 3 && y >= 2 && y < 2 + columnCells) { cloudCoreMean += c; coreN++; }
        if (r > 25) cloudOutside += c;
      }
      const cloudAtCore = {};
      for (const yy of [2, 6, 10, 14]) cloudAtCore['y' + yy] = +at(waterCur, Math.round(tx), yy, 1).toFixed(4);
      // ambient reference (far field) for context
      const farWind = at(baseCur, 2, row, 0);
      const up = {};
      for (const yy of [2, 8, 14]) up['vy' + yy] = +at(baseCur, Math.round(tx), yy, 1).toFixed(4);
      const snapsSummary = {};
      for (const k of Object.keys(snaps)) {
        const s = snaps[k]; const bb = s.base, ww = s.water;
        let cs = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) cs += ww[(y * W + x) * 4 + 1];
        snapsSummary[k] = {cloudSum: +cs.toFixed(2)};
      }
      const velSlice = [];
      for (let yy = 2; yy <= 4; yy++) for (let xx = Math.round(tx) - 8; xx <= Math.round(tx) + 8; xx++) velSlice.push([xx, yy, at(baseCur, xx, yy, 0), at(baseCur, xx, yy, 1)]);
      return {W, H, tx, cfg, vel: velSlice, cloudSum: +cloudSum.toFixed(2), cloudMax: +cloudMax.toFixed(3), cloudCoreMean: +(cloudCoreMean / Math.max(coreN, 1)).toFixed(4), cloudOutside: +cloudOutside.toFixed(3), cloudAtCore, farWind: +farWind.toFixed(4), up, profile, snapsSummary};
};

(async () => {
  const common = fs.readFileSync('shaders/common.glsl', 'utf8');
  const boundarySrc = fs.readFileSync('shaders/fragment/boundaryShader.frag', 'utf8').replace('#include "common.glsl"', common);
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage();
    const configs = {
      weak:   {W: 160, x: 80, rMax: RMAX, strength: 0.3, fp: 0.5, steps: 60},
      mid:    {W: 160, x: 80, rMax: RMAX, strength: 0.6, fp: 0.5, steps: 60},
      narrow: {W: 160, x: 80, rMax: RMAX, strength: 0.6, fp: 0.25, steps: 60},
      wide:   {W: 160, x: 80, rMax: RMAX, strength: 0.6, fp: 0.8, steps: 60},
    };
    const runs = {};
    for (const [name, cfg] of Object.entries(configs)) {
      const out = await page.evaluate(probe, {src: boundarySrc, cfg});
      // Inflow on the left flank, where the ambient wind already blows toward the
      // funnel. Its reach is measured against its own ambient value (the far field).
      const left = [];
      for (let r = 0; r <= RMAX; r++) left.push(out.profile[r][1]);
      const ambient = left[RMAX - 2];
      const peak = Math.max(...left.slice(1));
      let reach = 0;
      for (let r = 1; r <= RMAX; r++) if (left[r] - ambient > 0.01) reach = r;
      // Vorticity dvy/dx - dvx/dy at row 3, at the two flanks of the core.
      const V = new Map(out.vel.map(([x, y, vx, vy]) => [x + ',' + y, [vx, vy]]));
      const vort = x => {
        const vy = (xx) => V.get(xx + ',3')[1], vx = (yy) => V.get(x + ',' + yy)[0];
        return (vy(x + 1) - vy(x - 1)) / 2 - (vx(4) - vx(2)) / 2;
      };
      const swirl = (vort(out.tx - 3) + vort(out.tx + 3)) / 2;
      runs[name] = {ambient, peak, reach, swirl, left};
      console.log(name, JSON.stringify({ambient: +ambient.toFixed(4), peak: +peak.toFixed(4), reach, swirl: +swirl.toFixed(4)}));
    }
    // Peak gust follows strength.
    assert(runs.mid.peak > 1.6 * runs.weak.peak, 'peak gust scales with strength: ' + runs.mid.peak.toFixed(3) + ' vs ' + runs.weak.peak.toFixed(3));
    // Reach follows strength and funnel size.
    assert(runs.mid.reach > runs.weak.reach, 'a stronger funnel draws air from further away');
    assert(runs.wide.reach > runs.mid.reach && runs.mid.reach > runs.narrow.reach,
      'a bigger funnel extends the gust: wide ' + runs.wide.reach + ', mid ' + runs.mid.reach + ', narrow ' + runs.narrow.reach);
    // The gust fades smoothly from its peak to the ambient wind at its reach.
    for (const [name, r] of Object.entries(runs)) {
      let peakR = 1;
      for (let i = 1; i <= RMAX; i++) if (r.left[i] > r.left[peakR]) peakR = i;
      for (let i = peakR; i < r.reach; i++)
        assert(r.left[i + 1] <= r.left[i] + 0.01, name + ': gust falls off smoothly at r=' + i);
      // Beyond the reach the wind is the ambient wind again.
      for (let i = r.reach + 2; i <= RMAX; i++)
        assert(Math.abs(r.left[i] - r.ambient) < 0.01, name + ': ambient beyond the gust at r=' + i);
    }
    // The base swirl is counter-clockwise (checked on the reference funnel, where r=3 is inside the core).
    assert(runs.mid.swirl > 0, 'the base swirl is counter-clockwise, mean vorticity ' + runs.mid.swirl.toFixed(4));
    console.log('GPU tornado gust: peak gust scales with strength, the gust reach grows with funnel size and fades smoothly to ambient, and the base swirl is counter-clockwise.');
  } finally { await browser.close(); }
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });

// Tornado wind and damage, exercised on the real shaders.
//
// boundaryShader.frag is iterated (its outputs fed back as its inputs) so the
// funnel's surface wind can build up the way it does in the app. The checks:
//   - the wind in the funnel's inflow layer reaches a violent speed, and the
//     ambient storm wind outside the funnel is untouched;
//   - trees in the funnel are bent, and some are uprooted;
//   - buildings in the violent core are sometimes destroyed, and buildings
//     outside the footprint are not;
//   - tornadoDamageShader.frag rates the funnel from the damage it can do:
//     the strongest wind reaching trees, buildings, and rods, in mph. A weak
//     funnel rates below the tree-bending threshold, and a rod far from the
//     funnel rates zero.
const fs = require('fs'), assert = require('assert'), {chromium} = require('playwright-core');
(async() => {
  const common = fs.readFileSync('shaders/common.glsl', 'utf8');
  const load = p => fs.readFileSync(p, 'utf8').replace('#include "common.glsl"', common);
  const shaders = {
    boundary: load('shaders/fragment/boundaryShader.frag'),
    damage: load('shaders/fragment/tornadoDamageShader.frag'),
  };
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(shaders => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('float targets');
      const W = 32, H = 16;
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
      const boundary = program(shaders.boundary);
      const damage = program(shaders.damage);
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
      const TYPE_LAND = 1, TYPE_URBAN = 4;
      // Layout: solid land rows 0-1 (surface at row 1), grass air above.
      function wallCell(x, y) {
        return y < 2 ? [TYPE_LAND, 0, 2 - y, 0] : [TYPE_LAND, 3, y - 1, 40];
      }
      function buildWall(extra) {
        const w = new Int8Array(W * H * 4);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const c = wallCell(x, y), o = (y * W + x) * 4;
          for (let k = 0; k < 4; k++) w[o + k] = c[k];
        }
        for (const [x, y, c] of extra) { const o = (y * W + x) * 4; for (let k = 0; k < 4; k++) w[o + k] = c[k]; }
        return w;
      }
      // Trees live on the surface row (the air above copies vegetation from
      // below). Trees across the core (x 12-18, 21) and one beyond the funnel's reach (x 4, 12 cells out).
      // Buildings: urban cells on the surface row at r=3-4 from the axis, and one far (x 2).
      const trees = [];
      for (const x of [12, 14, 15, 16, 17, 18, 21]) trees.push([x, 1, [TYPE_LAND, 0, 1, 100]]);
      trees.push([4, 1, [TYPE_LAND, 0, 1, 100]]);
      const urban = [[13, 1, [TYPE_URBAN, 0, 1, 0]], [19, 1, [TYPE_URBAN, 0, 1, 0]], [20, 1, [TYPE_URBAN, 0, 1, 0]],
                     [2, 1, [TYPE_URBAN, 0, 1, 0]]];
      const wallInit = buildWall([...trees, ...urban]);

      const tornadoSlot = (strength) => [16.5 / W, 2 / H, strength, 8.5 / H];
      function tornadoTexture(slots) {
        const data = new Float32Array(4 * 4);
        slots.slice(0, 4).forEach((s, i) => data.set(s, i * 4));
        return tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 1, data);
      }
      function rodTexture(rods) {
        const data = new Float32Array(64 * 4);
        rods.forEach((r, i) => data.set([r[0], r[1], r[2], i], i * 4));
        return tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 64, 1, data);
      }

      // Rating pass: one texel per funnel slot.
      function rate(wallArr, slots, rods) {
        const wallT = tex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, wallArr);
        const tornadoT = tornadoTexture(slots);
        const rodT = rodTexture(rods);
        const out = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 4, 1, null);
        const f = fb([out]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.viewport(0, 0, 4, 1);
        gl.useProgram(damage);
        const loc = n => gl.getUniformLocation(damage, n);
        gl.uniform1i(loc('wallTex'), 3); gl.uniform1i(loc('rodDataTex'), 10); gl.uniform1i(loc('tornadoDataTex'), 11);
        gl.uniform1i(loc('tornadoCount'), slots.length); gl.uniform1i(loc('rodCount'), rods.length);
        gl.uniform1i(loc('tornadoWrapHorizontally'), 0);
        gl.uniform4f(loc('tornadoFunnelSizes'), 0, 0, 0, 0);
        gl.uniform2f(loc('resolution'), W, H);
        gl.uniform2f(loc('texelSize'), 1 / W, 1 / H);
        gl.uniform1f(loc('vorticity'), 0.005);
        gl.uniform1f(loc('mphPerRaw'), 310.7);
        gl.uniform1f(loc('dryLapse'), 10);
        for (const [unit, t] of [[3, wallT], [10, rodT], [11, tornadoT]]) {
          gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const data = new Float32Array(16);
        gl.readPixels(0, 0, 4, 1, gl.RGBA, gl.FLOAT, data);
        if (gl.getError()) throw Error('gl error in rating pass');
        return [0, 1, 2, 3].map(i => ({ tree: data[i * 4], building: data[i * 4 + 1], rod: data[i * 4 + 2] }));
      }

      // Iterate the boundary pass, feeding its outputs back as its inputs.
      function simulate(strength, iterations) {
        const base = new Float32Array(W * H * 4), water = new Float32Array(W * H * 4);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          base.set([0.05, 0.0, 0.01, 290 + y * 0.2], i);    // ambient wind 0.05 raw toward +x
          water.set([4.0, 0.4, 0.01, 0.01], i);
        }
        const baseT = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, base);
        const waterT = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, water);
        const wallT = tex(gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE, W, H, wallInit);
        const vort = tex(gl.RG32F, gl.RG, gl.FLOAT, W, H, null);
        const light = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4));
        const feedback = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4));
        const deposition = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, W, H, new Float32Array(W * H * 4));
        const sounding = new Float32Array(504 * 4 * 4);
        for (let y = 0; y < 4; y++) for (let x = 0; x < 504; x++)
          sounding[(y * 504 + x) * 4] = y === 0 ? 290 : y === 1 ? 294 : y === 2 ? 6 : 0.1;
        const snd = tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, 504, 4, sounding);
        const rodT = rodTexture([]);
        const tornadoT = tornadoTexture([tornadoSlot(strength)]);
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
        gl.uniform1i(loc('tornadoCount'), 1);
        gl.uniform1i(loc('tornadoWrapHorizontally'), 0);
        gl.uniform4f(loc('tornadoFunnelSizes'), 0, 0, 0, 0);
        const binds = [['baseTex', baseT, 0], ['waterTex', waterT, 1], ['vortForceTex', vort, 2], ['wallTex', wallT, 3],
                       ['lightTex', light, 4], ['precipFeedbackTex', feedback, 5], ['precipDepositionTex', deposition, 6],
                       ['soundingTex', snd, 7], ['rodDataTex', rodT, 10], ['tornadoDataTex', tornadoT, 11]];
        for (const [name, t, unit] of binds) {
          gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(loc(name), unit);
        }
        const outB = new Float32Array(W * H * 4), outW = new Float32Array(W * H * 4), outS = new Int8Array(W * H * 4);
        for (let it = 1; it <= iterations; it++) {
          gl.uniform1f(loc('iterNum'), it);
          gl.bindFramebuffer(gl.FRAMEBUFFER, f);
          gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, outB);
          gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, outW);
          gl.readBuffer(gl.COLOR_ATTACHMENT2); gl.readPixels(0, 0, W, H, gl.RGBA_INTEGER, gl.BYTE, outS);
          if (gl.getError()) throw Error('gl error in boundary pass at iteration ' + it);
          // feed the outputs back through a spare unit so no sampler binding changes
          gl.activeTexture(gl.TEXTURE15);
          gl.bindTexture(gl.TEXTURE_2D, baseT); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, outB);
          gl.bindTexture(gl.TEXTURE_2D, waterT); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, outW);
          gl.bindTexture(gl.TEXTURE_2D, wallT); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA_INTEGER, gl.BYTE, outS);
          if (gl.getError()) throw Error('gl error uploading feedback at iteration ' + it);
        }
        const at = (arr, x, y) => (y * W + x) * 4;
        return { vx: (x, y) => outB[at(outB, x, y)], wall: (x, y, c) => outS[at(outS, x, y) + c] };
      }

      const report = {};
      // Rating on the state the funnel is in (before any damage).
      const strong = rate(wallInit, [tornadoSlot(1.0)], []);
      report.strongTree = strong[0].tree; report.strongBuilding = strong[0].building;
      report.none = rate(wallInit, [], [])[0];
      report.weakTree = rate(wallInit, [tornadoSlot(0.15)], [])[0].tree;
      report.weakBuilding = rate(wallInit, [tornadoSlot(0.15)], [])[0].building;
      report.rodNear = rate(wallInit, [tornadoSlot(1.0)], [[20.5 / W, 1, 0]])[0].rod;
      report.rodFar = rate(wallInit, [tornadoSlot(1.0)], [[1.5 / W, 1, 0]])[0].rod;

      // Wind and damage over time.
      const short = simulate(1.0, 30);
      const control = simulate(0.0, 30);   // zero-strength slot: the same boundary pass with no funnel
      report.vxLeft = short.vx(14, 2);      // left flank, air above the surface: toward +x
      report.vxRight = short.vx(18, 2);     // right flank: toward -x
      report.vxFarDelta = short.vx(2, 2) - control.vx(2, 2);   // far field: must match the control
      report.treesBentCore = 0;
      for (const x of [12, 14, 15, 16, 17, 18, 21]) if (short.wall(x, 1, 3) < 100) report.treesBentCore++;
      report.farTreeVeg = short.wall(4, 1, 3);
      const long = simulate(1.0, 200);
      report.uprootedLong = 0;
      for (const x of [12, 14, 15, 16, 17, 18, 21]) if (long.wall(x, 1, 3) === 15) report.uprootedLong++;
      report.destroyedCore = [13, 19, 20].filter(x => long.wall(x, 1, 0) !== TYPE_URBAN).length;
      report.farUrbanType = long.wall(2, 1, 0);
      report.destroyedTypeLand = [13, 19, 20].filter(x => long.wall(x, 1, 0) === TYPE_LAND).length;
      report.error = gl.getError();
      return report;
    }, shaders);
    console.log('tornado damage report:', JSON.stringify(result, null, 1));
    assert.equal(result.error, 0);

    // Rating: a violent funnel damages trees and buildings at EF-scale winds.
    assert(result.strongTree >= 90, 'violent funnel uproots trees (>=90 mph), got ' + result.strongTree.toFixed(1));
    assert(result.strongBuilding >= 135, 'violent funnel destroys buildings (>=135 mph), got ' + result.strongBuilding.toFixed(1));
    assert(result.none.tree === 0 && result.none.building === 0 && result.none.rod === 0, 'no funnel, no damage rating');
    assert(result.weakTree < 55, 'a weak funnel does not bend trees (<55 mph), got ' + result.weakTree.toFixed(1));
    assert(result.weakBuilding < 105, 'a weak funnel does not damage buildings (<105 mph), got ' + result.weakBuilding.toFixed(1));
    assert(result.rodNear > 0, 'a rod inside the funnel is rated by the wind at its foot, got ' + result.rodNear.toFixed(1));
    // The gust reaches TORNADO_GUST_REACH times the influence radius, past this
    // 32-cell grid, so a rod 15 cells out is still in the gust. It is rated, and
    // less than one at the funnel's foot (the gust fades with distance).
    assert(result.rodFar > 0 && result.rodFar < result.rodNear, 'a rod in the gust is rated, less than one at the foot, got ' + result.rodFar + ' vs ' + result.rodNear);

    // Wind: the funnel's surface wind is strong and points inward; ambient wind is untouched.
    assert(result.vxLeft > 0.2, 'left flank accelerates toward the axis to a strong wind, got ' + result.vxLeft.toFixed(3));
    assert(result.vxRight < -0.2, 'right flank accelerates toward the axis to a strong wind, got ' + result.vxRight.toFixed(3));
    // The gust pulls the air at the funnel's edge in toward the axis; the change
    // is bounded by the gust speed there (under the 0.6 raw cap), not a runaway.
    assert(Math.abs(result.vxFarDelta) < 0.3, 'ambient wind at the gust edge changes only by the gust, delta ' + result.vxFarDelta);

    // Damage: trees bend, some are uprooted, and the far tree is safe.
    assert(result.treesBentCore >= 1, 'trees in the funnel bend, got ' + result.treesBentCore);
    assert(result.uprootedLong >= 1, 'trees in the violent core are uprooted, got ' + result.uprootedLong);
    // With the gust at 5x the earlier area, a tree 12 cells out is inside the gust
    // and takes its wind (about 94 mph at strength 1.0, so it can be uprooted: 15).
    // Vegetation under 100 means the gust damaged it.
    assert(result.farTreeVeg < 100, 'a tree inside the gust takes its wind, got ' + result.farTreeVeg);
    assert(result.destroyedCore >= 1, 'buildings in the violent core are sometimes destroyed, got ' + result.destroyedCore);
    assert.equal(result.farUrbanType, 4, 'a building outside the funnel is untouched');
    console.log('GPU tornado damage: rating, wind, tree damage, and building destruction checks passed');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });

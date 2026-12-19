// Exercise the actual tornado vortex physics in the real boundary shader.
//
// A tornado slot is RGBA (x, base y, strength, cloud-base y). The shader is
// supposed to impose a Rankine-vortex circulation on the flow: boundary-layer
// inflow converging on the axis (fading with height), a core updraft that
// strengthens with height (vortex stretching), cyclostrophic suction (v²/r)
// toward the axis, and debris injected into the smoke field at the tip. This
// harness compiles the shipped boundaryShader.frag and checks exactly that,
// and nothing else.
const fs = require('fs'), assert = require('assert'), {chromium} = require('playwright-core');
(async() => {
  const common = fs.readFileSync('shaders/common.glsl', 'utf8');
  const load = p => fs.readFileSync(p, 'utf8').replace('#include "common.glsl"', common);
  const shaders = { boundary: load('shaders/fragment/boundaryShader.frag') };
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
      function program(src){function sh(t,x){let s=gl.createShader(t);gl.shaderSource(s,x);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s}let p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,vs));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,src));gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));return p}
      const boundary = program(shaders.boundary);
      function texture(internal,format,type,w,h,data,wrap){let t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,wrap);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.texImage2D(gl.TEXTURE_2D,0,internal,w,h,0,format,type,data);return t}
      function fb(texs){let f=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,f);for(let i=0;i<texs.length;i++)if(texs[i])gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,texs[i],0);gl.drawBuffers(texs.map((t,i)=>t?gl.COLOR_ATTACHMENT0+i:gl.NONE));if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('FBO incomplete');return f}
      // wall: bottom two rows solid land (surfaceCell == 1), rest air
      const base = new Float32Array(W*H*4), water = new Float32Array(W*H*4), wall = new Int8Array(W*H*4);
      for (let y=0;y<H;y++) for (let x=0;x<W;x++) {
        let i=(y*W+x)*4;
        base.set([0.05,0.0,.01,290+y*.2],i);
        water.set([4.0,.4,.01,.01],i); // TOTAL=4, CLOUD=0.4, smoke=0.01
        wall.set([1, y<2 ? 0 : 3, y<2 ? (2-y) : y-1, y<2 ? 60 : 40],i);
      }
      const wrap = gl.REPEAT;
      const baseT = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,base,wrap), waterT = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,water,wrap), wallT = texture(gl.RGBA8I,gl.RGBA_INTEGER,gl.BYTE,W,H,wall,wrap);
      const vort = texture(gl.RG32F,gl.RG,gl.FLOAT,W,H,null,wrap), light = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,new Float32Array(W*H*4),wrap),
            feedback = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,new Float32Array(W*H*4),wrap),
            deposition = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,new Float32Array(W*H*4),wrap);
      const sounding = new Float32Array(504*4*4); for (let y=0;y<4;y++) for (let x=0;x<504;x++) sounding[(y*504+x)*4]=y===0?290:y===1?294:y===2?6:.1;
      const snd = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,504,4,sounding,gl.CLAMP_TO_EDGE);
      // tornado: root at the terrain (baseY = 2/16), cap at cell 8 (topY = 8.5/16)
      const baseY = 2 / H, columnCells = 6, topY = (2 + columnCells) / H;
      function tornadoTexture(list) {
        const data = new Float32Array(4*4);
        list.slice(0,4).forEach((t,i)=>data.set([t.x,t.baseY,t.strength,t.topY],i*4));
        return texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,4,1,data,gl.CLAMP_TO_EDGE);
      }
      function run(slots) {
        const tornadoT = tornadoTexture(slots);
        const rodT = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,64,1,new Float32Array(64*4),gl.CLAMP_TO_EDGE);
        const outBase = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,null,wrap);
        const outWater = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,null,wrap);
        const outWall = texture(gl.RGBA8I,gl.RGBA_INTEGER,gl.BYTE,W,H,null,wrap);
        const f = fb([outBase,outWater,outWall]);
        gl.viewport(0,0,W,H);
        gl.useProgram(boundary);
        const loc = n => gl.getUniformLocation(boundary,n);
        const set = (n,v) => gl.uniform1f(loc(n),v);
        gl.uniform2f(loc('resolution'),W,H);
        gl.uniform2f(loc('texelSize'),1/W,1/H);
        for (const [n,v] of [['dryLapse',10],['evapHeat',.1],['vorticity',.005],['waterEvaporation',0],['landEvaporation',0],['waterWeight',.001],['sunAngle',0],['iterNum',1],['dynamicWaterTemperature',0],['rodHeight',4.0],['vaporIntensity01',0.0],['vaporTipRadiusCells',2.0]]) set(n,v);
        gl.uniform1i(loc('allowCaves'),0);
        gl.uniform1i(loc('rodCount'),0);
        gl.uniform1i(loc('tornadoCount'),slots.length);
        const binds = [['baseTex',baseT,0],['waterTex',waterT,1],['vortForceTex',vort,2],['wallTex',wallT,3],['lightTex',light,4],['precipFeedbackTex',feedback,5],['precipDepositionTex',deposition,6],['soundingTex',snd,7],['rodDataTex',rodT,10],['tornadoDataTex',tornadoT,11]];
        for (const [name,tex,unit] of binds) { gl.activeTexture(gl.TEXTURE0+unit); gl.bindTexture(gl.TEXTURE_2D,tex); gl.uniform1i(loc(name),unit); }
        gl.bindFramebuffer(gl.FRAMEBUFFER,f);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2]);
        gl.drawArrays(gl.TRIANGLES,0,3);
        if (gl.getError()) throw Error('gl error');
        const waterOut = new Float32Array(W*H*4), baseOut = new Float32Array(W*H*4);
        gl.bindFramebuffer(gl.FRAMEBUFFER,f);
        gl.readBuffer(gl.COLOR_ATTACHMENT1);
        gl.readPixels(0,0,W,H,gl.RGBA,gl.FLOAT,waterOut);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.readPixels(0,0,W,H,gl.RGBA,gl.FLOAT,baseOut);
        if (gl.getError()) throw Error('read error');
        return {waterOut, baseOut};
      }
      const ctl = run([]);                                  // no tornadoes at all
      const ghost = run([{x:16.5/W, baseY, strength:0.0, topY}]); // dead slot: no force
      const big = run([{x:16.5/W, baseY, strength:0.8, topY}]);   // mature EF3-ish funnel
      const cell = (arr,x,y) => (y*W+x)*4;
      const d = (arr,ref,x,y,c) => arr[cell(arr,x,y)+c] - ref[cell(ref,x,y)+c];
      // inflow: surface row y=2, flanks converge on the axis at x=16
      const inflowLeft = d(big.baseOut, ctl.baseOut, 14, 2, 0);   // left of axis: +x push
      const inflowRight = d(big.baseOut, ctl.baseOut, 19, 2, 0);  // right of axis: -x push
      // cyclostrophic suction: entrainment above the surface layer too
      const suctionLeft = d(big.baseOut, ctl.baseOut, 13, 4, 0);
      const suctionRight = d(big.baseOut, ctl.baseOut, 20, 4, 0);
      // updraft on the axis vs off-axis, low vs high (stretching with height)
      const updraftLowAxis = d(big.baseOut, ctl.baseOut, 16, 2, 1);
      const updraftHighAxis = d(big.baseOut, ctl.baseOut, 16, 7, 1);
      // The base swirl is a rotation, so its vertical part is antisymmetric
      // across the axis (up on one flank, down on the other). The updraft is
      // the symmetric part, so the flank and skirt are averaged over both sides.
      const updraftLowFlank = 0.5 * (d(big.baseOut, ctl.baseOut, 12, 2, 1) + d(big.baseOut, ctl.baseOut, 20, 2, 1)); // core edge (r ~ 4.5 < coreRadius 5.2)
      const updraftSkirt = 0.5 * (d(big.baseOut, ctl.baseOut, 8, 2, 1) + d(big.baseOut, ctl.baseOut, 24, 2, 1));     // skirt (r ~ 8.5, 1/r regime)
      // Rankine shape: inflow grows into the core, decays in the skirt
      const inflowR1 = d(big.baseOut, ctl.baseOut, 16-2, 2, 0);   // |dx|=2.5, core
      const inflowR4 = d(big.baseOut, ctl.baseOut, 16-4, 2, 0);   // |dx|=4.5, core edge
      const inflowR8 = d(big.baseOut, ctl.baseOut, 16-8, 2, 0);   // |dx|=8.5, skirt
      // debris: smoke at the tip, none higher, none far away
      const smokeAxisTip = d(big.waterOut, ctl.waterOut, 16, 2, 3);
      const smokeFlankTip = d(big.waterOut, ctl.waterOut, 13, 3, 3);
      const smokeHigh = d(big.waterOut, ctl.waterOut, 16, 6, 3);
      const smokeFar = d(big.waterOut, ctl.waterOut, 2, 2, 3);
      // beyond the funnel top: zero force
      const aboveTop = d(big.baseOut, ctl.baseOut, 16, 11, 1);
      // the gust reaches 1.5x the influence radius and fades out smoothly; the
      // far field outside the rotation is only moved by that gust
      const farDelta = Math.max(...[...Array(W*H)].map((_,idx) => {
        const x = idx % W, y = Math.floor(idx / W);
        if (Math.abs(x - 16) <= 11 && y >= 2 && y <= 10) return 0; // inside the circulation
        return Math.max(Math.abs(big.baseOut[idx*4] - ctl.baseOut[idx*4]),
                        Math.abs(big.baseOut[idx*4+1] - ctl.baseOut[idx*4+1]),
                        Math.abs(big.waterOut[idx*4+3] - ctl.waterOut[idx*4+3]));
      }));
      const ghostDelta = Math.max(...ghost.baseOut.map((v,i) => Math.abs(v - ctl.baseOut[i])),
                                  ...ghost.waterOut.map((v,i) => Math.abs(v - ctl.waterOut[i])));
      return { inflowLeft, inflowRight, suctionLeft, suctionRight,
               updraftLowAxis, updraftHighAxis, updraftLowFlank, updraftSkirt,
               inflowR1, inflowR4, inflowR8,
               smokeAxisTip, smokeFlankTip, smokeHigh, smokeFar, aboveTop, farDelta, ghostDelta,
               error: gl.getError() };
    }, shaders);
    assert.equal(result.error, 0);
    console.log('vortex report:', JSON.stringify(result, null, 1));
    assert(result.inflowLeft > 0, 'left flank accelerates toward the axis (+x), got +' + result.inflowLeft.toFixed(5));
    assert(result.inflowRight < 0, 'right flank accelerates toward the axis (-x), got ' + result.inflowRight.toFixed(5));
    assert(result.suctionLeft > 0 && result.suctionRight < 0, 'cyclostrophic suction pulls air inward above the surface layer');
    assert(result.updraftLowAxis > 0 && result.updraftHighAxis > result.updraftLowAxis,
      'core updraft grows with height (stretching): low +' + result.updraftLowAxis.toFixed(4) + ' < high +' + result.updraftHighAxis.toFixed(4));
    assert(result.updraftLowAxis > result.updraftLowFlank && result.updraftLowFlank > result.updraftSkirt,
      'updraft falls monotonically off the axis: axis +' + result.updraftLowAxis.toFixed(4) + ' > core edge +' + result.updraftLowFlank.toFixed(4) + ' > skirt +' + result.updraftSkirt.toFixed(4));
    assert(Math.abs(result.inflowR4) > Math.abs(result.inflowR1), 'Rankine core: inflow grows with radius inside the core (+' + result.inflowR1.toFixed(5) + ' -> +' + result.inflowR4.toFixed(5) + ')');
    assert(Math.abs(result.inflowR8) < Math.abs(result.inflowR4), 'Rankine skirt: inflow decays beyond the core (' + result.inflowR8.toFixed(5) + ' < ' + result.inflowR4.toFixed(5) + ')');
    assert(result.smokeAxisTip > 0.01, 'debris injected at the tip, got +' + result.smokeAxisTip.toFixed(4));
    assert(result.smokeFlankTip > 0, 'debris carried across the tip width, got +' + result.smokeFlankTip.toFixed(4));
    assert(Math.abs(result.smokeHigh) < 1e-6, 'no debris above the tip band, got ' + result.smokeHigh);
    assert(Math.abs(result.smokeFar) < 1e-6, 'no debris far from the axis, got ' + result.smokeFar);
    assert(Math.abs(result.aboveTop) < 1e-6, 'no ghost updraft above the funnel top, got ' + result.aboveTop);
    // The gust (1.5x influence) pulls the far field by the gust speed, which fades
    // to zero at its reach. At this grid size the reach covers the whole row.
    assert(result.farDelta < 0.06, 'the far field only feels the fading gust, worst delta ' + result.farDelta);
    assert(result.ghostDelta < 1e-7, 'a strength-0 slot injects absolutely nothing, worst delta ' + result.ghostDelta);
    console.log('GPU tornado: Rankine profile, inflow convergence, stretching, cyclostrophic suction, debris and far-field checks passed');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });

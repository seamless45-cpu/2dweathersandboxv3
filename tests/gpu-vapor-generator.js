// Exercise the actual vapor-generator emission path in the real boundary shader.
//
// A vapor generator is a mast type (rod data z = 3) placed with the Vapor
// Generator tool. The boundary shader is supposed to add water vapour to the
// cells around the mast tip every iteration, with a smoothweight falloff over
// vaporTipRadiusCells, plus a small upward push. This harness compiles the
// shipped boundaryShader.frag and checks exactly that, and nothing else.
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
      // Same shader with the upward push set to a different constant. The
      // push is linear in that constant and nothing else in the pass depends
      // on it, so the buoyancy-attributable VY is an exact A/B within one run.
      const BUOY_SRC = 'const float vaporBuoyancy = 0.0045;';
      if (shaders.boundary.split(BUOY_SRC).length !== 2) throw Error('vaporBuoyancy line not found');
      const withBuoyancy = b => program(shaders.boundary.replace(BUOY_SRC, 'const float vaporBuoyancy = ' + b.toFixed(6) + ';'));
      const boundaryZeroBuoy = withBuoyancy(0.0), boundaryDoubleBuoy = withBuoyancy(0.009);
      function texture(internal,format,type,w,h,data,wrap){let t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,wrap);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.texImage2D(gl.TEXTURE_2D,0,internal,w,h,0,format,type,data);return t}
      function fb(texs){let f=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,f);for(let i=0;i<texs.length;i++)if(texs[i])gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,texs[i],0);gl.drawBuffers(texs.map((t,i)=>t?gl.COLOR_ATTACHMENT0+i:gl.NONE));if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('FBO incomplete');return f}
      // wall: bottom two rows solid land, rest air
      const base = new Float32Array(W*H*4), water = new Float32Array(W*H*4), wall = new Int8Array(W*H*4);
      for (let y=0;y<H;y++) for (let x=0;x<W;x++) {
        let i=(y*W+x)*4;
        base.set([.02*(x%3),0.0,.01,290+y*.2],i);
        water.set([4.0,.4,.01,.02],i); // TOTAL=4, CLOUD=0.4
        wall.set([1, y<2 ? 0 : 3, y<2 ? (2-y) : y-1, y<2 ? 60 : 40],i);
      }
      const wrap = gl.REPEAT;
      const baseT = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,base,wrap), waterT = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,water,wrap), wallT = texture(gl.RGBA8I,gl.RGBA_INTEGER,gl.BYTE,W,H,wall,wrap);
      const vort = texture(gl.RG32F,gl.RG,gl.FLOAT,W,H,null,wrap), light = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,new Float32Array(W*H*4),wrap),
            feedback = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,new Float32Array(W*H*4),wrap),
            deposition = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,new Float32Array(W*H*4),wrap);
      const sounding = new Float32Array(504*4*4); for (let y=0;y<4;y++) for (let x=0;x<504;x++) sounding[(y*504+x)*4]=y===0?290:y===1?294:y===2?6:.1;
      const snd = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,504,4,sounding,gl.CLAMP_TO_EDGE);
      // vapor generator: mast stands on the surface (y = 2/16), tip = y + rodHeight/H
      const rodHeightCells = 4.0, rodY = 2 / H;
      function rodTexture(list) {
        const data = new Float32Array(64*4);
        list.slice(0,64).sort((a,b)=>a.x-b.x).forEach((r,i)=>data.set([r.x,r.y,r.z,i],i*4));
        return texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,64,1,data,gl.CLAMP_TO_EDGE);
      }
      function run(rods, vaporIntensity01, prog = boundary) {
        const rodTex = rodTexture(rods);
        const outBase = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,null,wrap);
        const outWater = texture(gl.RGBA32F,gl.RGBA,gl.FLOAT,W,H,null,wrap);
        const outWall = texture(gl.RGBA8I,gl.RGBA_INTEGER,gl.BYTE,W,H,null,wrap);
        const f = fb([outBase,outWater,outWall]);
        gl.viewport(0,0,W,H);
        gl.useProgram(prog);
        const loc = n => gl.getUniformLocation(prog,n);
        const set = (n,v) => gl.uniform1f(loc(n),v);
        gl.uniform2f(loc('resolution'),W,H);
        gl.uniform2f(loc('texelSize'),1/W,1/H);
        for (const [n,v] of [['dryLapse',10],['evapHeat',.1],['vorticity',.005],['waterEvaporation',0],['landEvaporation',0],['waterWeight',.001],['sunAngle',0],['iterNum',1],['dynamicWaterTemperature',0],['rodHeight',rodHeightCells],['vaporIntensity01',vaporIntensity01],['vaporTipRadiusCells',2.0]]) set(n,v);
        gl.uniform1i(loc('allowCaves'),0);
        gl.uniform1i(loc('rodCount'),rods.length);
        const binds = [['baseTex',baseT,0],['waterTex',waterT,1],['vortForceTex',vort,2],['wallTex',wallT,3],['lightTex',light,4],['precipFeedbackTex',feedback,5],['precipDepositionTex',deposition,6],['soundingTex',snd,7],['rodDataTex',rodTex,10]];
        for (const [name,tex,unit] of binds) { gl.activeTexture(gl.TEXTURE0+unit); gl.bindTexture(gl.TEXTURE_2D,tex); gl.uniform1i(loc(name),unit); }
        gl.bindFramebuffer(gl.FRAMEBUFFER,f);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2]);
        gl.drawArrays(gl.TRIANGLES,0,3);
        const err = gl.getError();
        if (err) throw Error('gl error '+err);
        const waterOut = new Float32Array(W*H*4), baseOut = new Float32Array(W*H*4);
        gl.bindFramebuffer(gl.FRAMEBUFFER,f);
        gl.readBuffer(gl.COLOR_ATTACHMENT1);
        gl.readPixels(0,0,W,H,gl.RGBA,gl.FLOAT,waterOut);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.readPixels(0,0,W,H,gl.RGBA,gl.FLOAT,baseOut);
        if (gl.getError()) throw Error('read error');
        return {waterOut, baseOut};
      }
      const ctl = run([], 1.0);                       // no rods
      const vent = run([{x:16.5/W, y:rodY, z:3.0}], 1.0);  // vapor generator
      const plain = run([{x:16.5/W, y:rodY, z:0.0}], 1.0); // ordinary rod: no vapour
      const off = run([{x:16.5/W, y:rodY, z:3.0}], 0.0);   // slider at 0%
      const ventZeroBuoy = run([{x:16.5/W, y:rodY, z:3.0}], 1.0, boundaryZeroBuoy);
      const ventDoubleBuoy = run([{x:16.5/W, y:rodY, z:3.0}], 1.0, boundaryDoubleBuoy);
      const cell = (arr,x,y) => (y*W+x)*4;
      const tipCell = [16, Math.floor(rodY*H + rodHeightCells)];
      const i = cell(vent.waterOut, tipCell[0], tipCell[1]);
      const tipGain = vent.waterOut[i] - ctl.waterOut[i];
      const farCell = cell(vent.waterOut, 2, 12);
      const farGain = vent.waterOut[farCell] - ctl.waterOut[farCell];
      const ventVy = vent.baseOut[i+1], ctlVy = ctl.baseOut[i+1];
      const plainDelta = Math.max(...plain.waterOut.map((v,idx) => Math.abs(v - ctl.waterOut[idx])));
      const offDelta = Math.max(...off.waterOut.map((v,idx) => Math.abs(v - ctl.waterOut[idx])));
      // near-tip vertical column: every cell within the 2-cell disc must gain vapour
      let minGainNear = Infinity;
      for (let y = Math.floor(rodY*H + rodHeightCells) - 2; y <= Math.floor(rodY*H + rodHeightCells) + 2; y++)
        for (let x = 16 - 2; x <= 16 + 2; x++) {
          const d = Math.hypot(x - 16, y - (rodY*H + rodHeightCells));
          if (d < 2.0) {
            const j = cell(vent.waterOut, x, y);
            minGainNear = Math.min(minGainNear, vent.waterOut[j] - ctl.waterOut[j]);
          }
        }
      const tipVy = (r) => r.baseOut[i+1];
      return { tipGain, farGain, vyGain: ventVy - ctlVy, plainDelta, offDelta, minGainNear,
               pushNominal: tipVy(vent) - tipVy(ventZeroBuoy),
               pushDouble: tipVy(ventDoubleBuoy) - tipVy(ventZeroBuoy),
               tipY: rodY*H + rodHeightCells, error: gl.getError() };
    }, shaders);
    assert.equal(result.error, 0);
    console.log('emission report:', JSON.stringify(result, null, 1));
    assert(result.tipGain > 4.0, 'vapor generator adds water vapour at the tip, got +' + result.tipGain.toFixed(3));
    assert(result.minGainNear > 0.1 && result.minGainNear <= 6.01,
      'every cell inside the production disc gains vapour (edge cells least), worst +' + result.minGainNear.toFixed(3));
    assert(Math.abs(result.farGain) < 0.05, 'cells outside the disc are untouched, got ' + result.farGain.toFixed(5));
    // The buoyancy push is measured as an A/B within this run: the shipped
    // vaporBuoyancy (0.0045) against the same shader with it set to 0. The
    // push must be live (positive) and must double when the constant doubles,
    // so the check has no tuned bound. The water-weight pull that the rod's
    // added mass causes is common to every variant and cancels out.
    assert(result.pushNominal > 0, 'the plume gets an upward push, got +' + result.pushNominal.toExponential(3));
    const ratio = result.pushDouble / result.pushNominal;
    assert(Math.abs(ratio - 2) < 0.02, 'the push is linear in vaporBuoyancy (2x constant should give 2x push), got ' + ratio.toFixed(4));
    assert(result.plainDelta < 1e-4, 'an ordinary lightning rod emits no vapour, max delta ' + result.plainDelta);
    assert(result.offDelta < 1e-4, '0% intensity emits nothing, max delta ' + result.offDelta);
    console.log('GPU vapor generator: emission disc, falloff, buoyancy, exclusivity and off-state checks passed');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });

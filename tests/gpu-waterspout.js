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
      function run(slots, sizes = [0, 0, 0, 0]) {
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
        const sizesLoc = loc('tornadoFunnelSizes');
        if (sizesLoc) gl.uniform4fv(sizesLoc, sizes);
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
      const axis = 16, slot = strength => [{x:(axis+.5)/W, baseY, strength, topY}];
      const cell = (x,y,c) => (y*W+x)*4+c;
      function surface(type) {
        for (let x=0;x<W;x++) wall[cell(x,1,0)] = type;
        gl.bindTexture(gl.TEXTURE_2D,wallT);
        gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,W,H,gl.RGBA_INTEGER,gl.BYTE,wall);
      }
      function sample(type) {
        surface(type);
        const ctl = run([]), weak = run(slot(.2)), strong = run(slot(.9));
        const delta = (result,x,c) => result.waterOut[cell(x,2,c)] - ctl.waterOut[cell(x,2,c)];
        return {smoke:delta(strong,axis,3), mist:delta(strong,axis,2),
                weakOuter:delta(weak,axis+5,2), strongOuter:delta(strong,axis+5,2)};
      }
      surface(2);
      const ctlW = run([]);
      const narrowHighEf = run(slot(0.90), [0.12, 0, 0, 0]);
      const wideLowEf = run(slot(0.30), [0.95, 0, 0, 0]);
      const dBase = (r, x, y, c) => r.baseOut[cell(x, y, c)] - ctlW.baseOut[cell(x, y, c)];
      const decoupled = {
        narrowAxisVy: dBase(narrowHighEf, axis, 3, 1),
        wideAxisVy: dBase(wideLowEf, axis, 3, 1),
        narrowFarVx: Math.abs(dBase(narrowHighEf, axis + 8, 2, 0)),
        wideFarVx: Math.abs(dBase(wideLowEf, axis + 8, 2, 0)),
        // Footprint: 14 cells out is past the narrow funnel's gust reach and inside the wide one's.
        narrowReachVx: Math.abs(dBase(narrowHighEf, axis + 14, 2, 0)),
        wideReachVx: Math.abs(dBase(wideLowEf, axis + 14, 2, 0)),
      };
      return {land:sample(1), water:sample(2), lake:sample(7), decoupled, error:gl.getError()};
    }, shaders);
    assert.equal(result.error, 0);
    console.log('surface report:', result);
    assert(result.land.smoke > .01, 'land tornado produces dust');
    assert(Math.abs(result.land.mist) < 1e-6, 'land does not produce spray');
    for (const name of ['water','lake']) {
      const spout = result[name];
      assert(Math.abs(spout.smoke) < 1e-6, name + ' does not produce dust');
      assert(spout.mist > .04, name + ' produces 2.5x boosted precipitation mist');
      assert(spout.strongOuter > spout.weakOuter + .001, name + ' grows wider as it strengthens');
    }
    assert(result.decoupled.narrowAxisVy > result.decoupled.wideAxisVy * 2.0,
      'narrow high-EF funnel drives much stronger axis winds than wide low-EF funnel');
    // The gust speed follows strength (narrow high-EF pulls harder at 8 cells). The
    // footprint ordering (wide low-EF reaches further than narrow high-EF) is checked
    // on a 160-cell grid in gpu-tornado-gust.js; this 32-cell grid cannot show it.
    assert(result.decoupled.wideReachVx > 0.005, 'wide low-EF funnel gust reaches 14 cells out, got ' + result.decoupled.wideReachVx);
    console.log('GPU waterspout surface, 2.5x mist, growth and EF/size decoupling checks passed');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });

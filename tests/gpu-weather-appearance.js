// Execute the production tornado morphology and severe-weather rain-mask helpers
// in WebGL2. This complements the static checks with numerical GPU coverage.
'use strict';
const fs = require('fs'), assert = require('assert'), {chromium} = require('playwright-core');

const common = fs.readFileSync('shaders/common.glsl', 'utf8');
const precipitation = fs.readFileSync('shaders/vertex/precipitationShader.vert', 'utf8');
const functionSource = (source, signature) => {
  const start = source.indexOf(signature);
  assert(start >= 0, signature);
  const end = source.indexOf('\n}', start);
  assert(end >= 0, signature + ' end');
  return source.slice(start, end + 2);
};
const geometrySource = [
  functionSource(common, 'vec2 tornadoVorticityScaling('),
  functionSource(common, 'vec4 tornadoFunnelGeometry('),
  functionSource(common, 'float tornadoSurfaceRaw(')
].join('\n');
const rainSource = functionSource(precipitation, 'float severeWeatherRainMask(');

(async () => {
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath: await bin.executablePath(),
    args: [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(({geometrySource, rainSource}) => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const gl = canvas.getContext('webgl2');
      if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('float WebGL unavailable');
      const vertex = `#version 300 es
        out vec2 texCoord;
        void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);texCoord=p;gl_Position=vec4(p*2.-1.,0,1.);}`;
      const compile = (type, source) => {
        const shader = gl.createShader(type); gl.shaderSource(shader, source); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
        return shader;
      };
      const program = fragment => {
        const p = gl.createProgram();
        gl.attachShader(p, compile(gl.VERTEX_SHADER, vertex));
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragment)); gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
        return p;
      };
      const header = `#version 300 es
        #define TORNADO_MAX_WIND_RAW 0.60
        precision highp float; precision highp sampler2D;
        in vec2 texCoord; out vec4 result;
        uniform vec2 resolution, point;
        uniform bool severeWeatherWrapHorizontally;
        uniform int severeWeatherCount;
        uniform float iterNum;
        uniform sampler2D severeWeatherDataTex;
        uniform float strength, size, vort;`;
      const geometryProgram = program(header + geometrySource + `
        void main(){vec4 g=tornadoFunnelGeometry(strength,size,vort);
          result=vec4(g.x,g.y,g.z,tornadoSurfaceRaw(strength,point.x,size,vort));}`);
      const rainProgram = program(header + rainSource + `
        void main(){result=vec4(severeWeatherRainMask(point),0.,0.,1.);}`);
      const output = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, output);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1,1,0,gl.RGBA,gl.FLOAT,null);
      const framebuffer = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,output,0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('FBO');
      gl.viewport(0,0,1,1);
      const read = () => {const p=new Float32Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.FLOAT,p);return Array.from(p);};
      const geometry = (strength,size,vort,r) => {
        gl.useProgram(geometryProgram);
        gl.uniform1f(gl.getUniformLocation(geometryProgram,'strength'),strength);
        gl.uniform1f(gl.getUniformLocation(geometryProgram,'size'),size);
        gl.uniform1f(gl.getUniformLocation(geometryProgram,'vort'),vort);
        gl.uniform2f(gl.getUniformLocation(geometryProgram,'point'),r,0);
        gl.drawArrays(gl.TRIANGLES,0,3); return read();
      };
      const events = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,events);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      const rain = (kind, signedStrength, x) => {
        const data = new Float32Array([.5,.5,.1,.2, kind,.8,.2,signedStrength]);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,events);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,2,1,0,gl.RGBA,gl.FLOAT,data);
        gl.useProgram(rainProgram);
        gl.uniform1i(gl.getUniformLocation(rainProgram,'severeWeatherDataTex'),0);
        gl.uniform1i(gl.getUniformLocation(rainProgram,'severeWeatherCount'),1);
        gl.uniform1i(gl.getUniformLocation(rainProgram,'severeWeatherWrapHorizontally'),1);
        gl.uniform2f(gl.getUniformLocation(rainProgram,'resolution'),100,100);
        gl.uniform2f(gl.getUniformLocation(rainProgram,'point'),x,.5);
        gl.uniform1f(gl.getUniformLocation(rainProgram,'iterNum'),100);
        gl.drawArrays(gl.TRIANGLES,0,3); return read()[0];
      };
      const small = geometry(.8,.1,.005,0), large = geometry(.8,.9,.005,0);
      const strongVort = geometry(.8,.5,.02,0), base = geometry(.8,.5,.005,0);
      const outside = geometry(.8,.5,.005,base[2]+1), inside = geometry(.8,.5,.005,base[1]);
      const negativeLeft = rain(0,-.4,.45), negativeRight = rain(0,-.4,.55);
      const positiveLeft = rain(0,.4,.45), positiveRight = rain(0,.4,.55);
      const microburstCenter = rain(1,.4,.5), microburstOutside = rain(1,.4,.9);
      return {small,large,strongVort,base,outside,inside,negativeLeft,negativeRight,
        positiveLeft,positiveRight,microburstCenter,microburstOutside,error:gl.getError()};
    }, {geometrySource, rainSource});
    assert.equal(result.error, 0);
    for (const key of ['small','large','strongVort','base','outside','inside'])
      assert(result[key].every(Number.isFinite), key + ' must be finite');
    assert(result.large[1] > result.small[1] && result.large[2] > result.small[2], 'funnel size must grow');
    assert(result.strongVort[1] > result.base[1] && result.strongVort[2] > result.base[2], 'vorticity must widen geometry');
    assert.equal(result.outside[3], 0, 'surface wind must end at the shared influence radius');
    assert(result.inside[3] > 0, 'surface wind must exist inside the core');
    assert(result.negativeLeft > result.negativeRight, 'left-moving Derecho rain must lead left');
    assert(result.positiveRight > result.positiveLeft, 'right-moving Derecho rain must lead right');
    assert(result.microburstCenter > 0 && result.microburstOutside === 0, 'microburst rain must stay in its shaft');
    console.log('GPU tornado geometry and direction-aware severe-weather rain masks passed', result);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

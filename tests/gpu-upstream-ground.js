// Optional browser GPU test: npm install --no-save playwright-core @sparticuz/chromium
// Run the actual ordinary-CG function on a synthetic tile: drawn width, one-pixel edges,
// an unbroken minified channel, the upstream leader reveal and the rod bend; and exercise
// the actual repeated-feedback guard, without a simulated storm.
const fs=require('fs'), assert=require('assert'), {chromium}=require('playwright-core');
(async()=>{
 const source=fs.readFileSync('shaders/fragment/realisticDisplayShader.frag','utf8');
 const common=fs.readFileSync('shaders/common.glsl','utf8');
 const planck=common.slice(common.indexOf('vec3 planckBlackbody('),common.indexOf('\n}',common.indexOf('vec3 planckBlackbody('))+2);
 const cg=source.slice(source.indexOf('float boltTrunkCoverage('),source.indexOf('\n// Project the original bolt tile',source.indexOf('vec3 displayLightning(')));
 const gain=source.slice(source.indexOf('    float polarityGain ='),source.indexOf('\n\n    // The artwork supplies')) ;
 const variantLook=common.slice(common.indexOf('vec4 variantLookWithColor('),common.indexOf('\n}',common.indexOf('vec4 variantLookWithColor('))+2)+'\n'+source.slice(source.indexOf('vec4 variantLook('),source.indexOf('\n}',source.indexOf('vec4 variantLook('))+2);
 const colorize=source.slice(source.indexOf('      lightningBoltLight += look.rgb'),source.indexOf('\n',source.indexOf('      lightningBoltLight += look.rgb')));
 const loc=fs.readFileSync('shaders/fragment/lightningLocationShader.frag','utf8');
 const guard=loc.slice(loc.indexOf('bool sameNaturalStrike('),loc.indexOf('\n}',loc.indexOf('bool sameNaturalStrike('))+2);
 const bin=(await import(require.resolve('@sparticuz/chromium'))).default;
 const browser=await chromium.launch({executablePath:await bin.executablePath(),args:[...bin.args,'--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try { const page=await browser.newPage(); const result=await page.evaluate(({cg,guard,colorize,gain,variantLook,planck})=>{
  const canvas=document.createElement('canvas');canvas.width=canvas.height=64;const gl=canvas.getContext('webgl2');
  if(!gl || !gl.getExtension('EXT_color_buffer_float') || !gl.getExtension('OES_texture_float_linear'))throw Error('float WebGL unavailable');
  const vert=`#version 300 es\nprecision highp float;out vec2 texCoord;void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);texCoord=p;gl_Position=vec4(p*2.-1.,0,1);}`;
  function shader(t,s){let sh=gl.createShader(t);gl.shaderSource(sh,s);gl.compileShader(sh);if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh));return sh}
  function program(f){let p=gl.createProgram();gl.attachShader(p,shader(gl.VERTEX_SHADER,vert));gl.attachShader(p,shader(gl.FRAGMENT_SHADER,f));gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));return p}
  const prefix=`#version 300 es\nprecision highp float;precision highp sampler2D;in vec2 texCoord;out vec4 result;uniform sampler2D lightningTex;uniform vec2 aspectRatios;uniform float originalBoltBottomU;uniform float t;uniform float current;uniform float rodTip,origin;vec2 screenTexDx,screenTexDy;float sampledStrikeCoverage=0.,sampledTrunkGain=0.,capturedStrikeRodTipY;bool sampledFork=false;const float lightningTexAspect=.5;const vec3 upstreamLightningColor=vec3(.70,.57,1.);bool inLightningWorldTile(){return true;}float findCapturedRodTipY(float x){return rodTip;}float random2d(vec2 p){return 0.;}`;
  const a=program(prefix+cg+'\nvoid main(){capturedStrikeRodTipY=rodTip;screenTexDx=dFdx(texCoord);screenTexDy=dFdy(texCoord);vec3 r=displayLightning(vec2(.5,.8),origin,t,current);result=vec4(r.r,sampledStrikeCoverage,sampledTrunkGain,1.);}');
  gl.activeTexture(gl.TEXTURE0);let art=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,art);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);let pixels=new Float32Array(64*64*4);for(let y=0;y<64;y++)for(let x=0;x<64;x++){let i=(y*64+x)*4;if((x>=30 && x<=34) || (x>=39 && x<=41)){pixels[i+1]=x<=34?1:.8;pixels[i]=Math.max(pixels[i+1]-.95,0)*20;}}gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,64,64,0,gl.RGBA,gl.FLOAT,pixels);gl.generateMipmap(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE1);let out=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,out);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,64,64,0,gl.RGBA,gl.FLOAT,null);let f=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,f);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,out,0);if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('framebuffer');gl.viewport(0,0,64,64);
  function render(p,t,rodTip=-1,origin=.5,aspect=1){gl.useProgram(p);gl.uniform1i(gl.getUniformLocation(p,'lightningTex'),0);gl.uniform2f(gl.getUniformLocation(p,'aspectRatios'),aspect,1);gl.uniform1f(gl.getUniformLocation(p,'t'),t);gl.uniform1f(gl.getUniformLocation(p,'current'),2);gl.uniform1f(gl.getUniformLocation(p,'originalBoltBottomU'),.5);gl.uniform1f(gl.getUniformLocation(p,'rodTip'),rodTip);gl.uniform1f(gl.getUniformLocation(p,'origin'),origin);gl.drawArrays(gl.TRIANGLES,0,3);let out=new Float32Array(64*64*4);gl.readPixels(0,0,64,64,gl.RGBA,gl.FLOAT,out);return out}
  // Coverage from radiance: a covered return-stroke pixel is 0.05 * 2 * 100000 * 0.7 red.
  // Rows 3..48 lie inside the bolt; the trunk is 5 texels wide, the fork 3 texels at 0.8.
  const rows=[];for(let y=3;y<=48;y++)rows.push(y);
  function row(out,y,from=0,to=64){let sum=0,partial=0;for(let x=from;x<to;x++){const c=out[(y*64+x)*4]/7000;sum+=c;if(c>.02&&c<.98)partial++;}return {sum,partial};}
  const near=render(a,2,-1,.5,.23),mid=render(a,2,-1,.5,1),far=render(a,2,-1,.5,8),leader=render(a,.7,-1,.5,.2);
  const minGain=Math.min(...[near,mid,far,leader].map(out=>out.reduce((m,v,i)=>i%4===2&&v>0?Math.min(m,v):m,1e9)));
  const shape={minGain,
    near:rows.map(y=>row(near,y)),
    mid:rows.map(y=>row(mid,y)),
    far:rows.map(y=>row(far,y).sum),farShown:Math.min(1,far[(20*64+31)*4+1]*far[(20*64+31)*4+2]),farCovered:far[(20*64+31)*4+1],
    midPeak:Math.max(...Array.from({length:64},(_,x)=>Math.min(1,mid[(20*64+x)*4+1]*mid[(20*64+x)*4+2]))),
    // Leader at t=.7: the trunk has reached v<0.7, the fainter fork v<0.62.
    leader:[35,17,10].map(y=>[row(leader,y,20,42).sum>0,row(leader,y,44,56).sum>0])};
  // A captured bolt must originate in the cloud, turn toward the rod near
  // ground level, and stop at its tip. The texture is a real sampled stripe.
  const captured=render(a,2,.1,.35);
  function center(row){let sum=0,weight=0;for(let x=0;x<64;x++){let v=captured[(row*64+x)*4];sum+=(x+.5)/64*v;weight+=v;}return weight?sum/weight:-1;}
  const bend=[center(46),center(28),center(7),center(3)];
  const pre=`#version 300 es\nprecision highp float;out vec4 result;#define START_ITERNUM 2\nuniform vec4 data,meta,incoming;uniform bool manual;uniform float now;uniform vec2 cell;bool artificialMeta(float z){return z < -.5 || z >= 10.;}`.replace('result;#define','result;\n#define');
  const g=program(pre+guard+'\nvoid main(){result=vec4(sameNaturalStrike(data,meta,incoming,manual,now,cell)?1.:0.,0,0,1);}');
  function test(dx,dy,manual,age,metaZ){gl.useProgram(g);gl.uniform4f(gl.getUniformLocation(g,'data'),.3,.6,100.,2.8);gl.uniform4f(gl.getUniformLocation(g,'meta'),.3,0,metaZ,0);gl.uniform4f(gl.getUniformLocation(g,'incoming'),.3+dx,.6+dy,0,2.8);gl.uniform1i(gl.getUniformLocation(g,'manual'),manual);gl.uniform1f(gl.getUniformLocation(g,'now'),100+age);gl.uniform2f(gl.getUniformLocation(g,'cell'),.01,.01);gl.drawArrays(gl.TRIANGLES,0,3);let p=new Float32Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.FLOAT,p);return p[0]}
  const gainProgram=program(`#version 300 es
precision highp float;out vec4 result;uniform int kind;
void main(){bool isExternalPositive=kind==3;bool isPositiveIC=kind==1;bool isPositiveCC=kind==2;vec3 strikeChannel=vec3((kind==1||kind==2)?1.5:1.0);`+gain+`result=vec4(strikeChannel,1.);}`);
  const gains=[];for(let k=0;k<4;k++){gl.useProgram(gainProgram);gl.uniform1i(gl.getUniformLocation(gainProgram,'kind'),k);gl.drawArrays(gl.TRIANGLES,0,3);let p=new Float32Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.FLOAT,p);gains.push(p[0]);}
  // A recoloured strike keeps its radiance: only the hue changes with the strike type.
  const colorProgram=program(`#version 300 es
precision highp float;out vec4 result;uniform vec3 inputColor;uniform int kind;const vec3 upstreamLightningColor=vec3(.70,.57,1.);` + planck + `
` + variantLook + `
void main(){vec3 lightningBoltLight=vec3(0.);float strikePeak=max(inputColor.r,max(inputColor.g,inputColor.b));
float kelvin=30000.0+float(kind)*1000.0;vec4 look=variantLook(kelvin,kind==1||kind==2,kind==2,kind==3||kind==4,kind==4,kind==8,kind>=5&&kind<=7,kind==6||kind==7,kind==7);`+colorize+`
result=vec4(lightningBoltLight,look.a);}`);
  const colors=[];for(let kind=0;kind<9;kind++)for(const color of [[100,50,10],[10,30,100],[0,0,0]]){gl.useProgram(colorProgram);gl.uniform1i(gl.getUniformLocation(colorProgram,'kind'),kind);gl.uniform3f(gl.getUniformLocation(colorProgram,'inputColor'),...color);gl.drawArrays(gl.TRIANGLES,0,3);const p=new Float32Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.FLOAT,p);colors.push({kind,peak:Math.max(...color),out:[...p]});}
  return {shape,bend,gains,colors,duplicate:[test(0,0,0,1,0),test(.01,0,0,1,0),test(0,0,1,1,0),test(0,0,0,3,0),test(0,0,0,1,-1)],error:gl.getError()};
 },{cg,guard,colorize,gain,variantLook,planck}); assert.equal(result.error,0);for(let i=1;i<4;i++)assert(Math.abs(result.gains[i]/result.gains[0]-2.5)<1e-5,JSON.stringify(result.gains));const sh=result.shape,json=JSON.stringify(sh);for(const r of sh.near)assert(Math.abs(r.sum-5/(2.5*.23))<.7&&r.partial>0&&r.partial<=2,'magnified width and edges '+json);for(const r of sh.mid)assert(Math.abs(r.sum-2)<.4,'minified width '+json);assert(sh.far.every(sum=>sum>.02),'continuous when far out '+json);assert(sh.minGain>=.5,'composite coverage far below the HDR coverage '+json);assert(sh.farShown>2*sh.farCovered,'thin trunk brightened '+json);assert(sh.midPeak>.99,'minified peak '+json);assert.deepStrictEqual(sh.leader,[[true,true],[true,false],[false,false]],'leader reveal '+json);assert(result.bend[0]>.34 && result.bend[0]<.40,JSON.stringify(result.bend));assert(result.bend[2]>.48 && result.bend[2]<.54,JSON.stringify(result.bend));assert.equal(result.bend[3],-1);assert.deepStrictEqual(result.duplicate,[1,0,0,0,0]); for(const {kind,peak,out} of result.colors){assert(Math.abs(Math.max(out[0],out[1],out[2])-peak)<1e-4,'radiance kept '+kind);if(peak){assert(Math.abs(out[2]-peak)<1e-4,'blackbody carrier keeps the blue unit peak '+kind);assert(out[3]>0,'glow retained '+kind);}}
 assert(new Set(result.colors.filter(c=>c.peak===100).map(c=>c.out.slice(0,3).map(v=>v.toFixed(2)).join())).size>1,'different strike temperatures produce different colours');console.log('Channel width, edges, continuity, leader reveal and natural duplicate guard passed');
 } finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});

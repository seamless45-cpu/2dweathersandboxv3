// Optional browser test: the positive CG arc must draw one unbroken channel at every origin
// offset, both as artwork and as the stroke positive variants draw along the trunk's path, including a manual click (origin straight above the strike point), where an arc
// that rose and came back down the same line used to tear the artwork into pieces.
const fs=require('fs'),assert=require('assert'),{chromium}=require('playwright-core');
(async()=>{
 const s=fs.readFileSync('shaders/fragment/realisticDisplayShader.frag','utf8');
 const func=(name)=>{const a=s.indexOf(name);assert(a>=0,name);return s.slice(a,s.indexOf('\n}',a)+2)};
 const functions=['float dischargeLeader(','float groundChannelStage(','float sampleArtworkCoverage(','float adaptedUpstreamArtwork(','float extArcBend(','vec2 evalExtArc(','vec2 evalExtArcDeriv(','float extArcStart(','vec3 displayExternalLightning('].map(func).join('\n');
 const bin=(await import(require.resolve('@sparticuz/chromium'))).default;
 const browser=await chromium.launch({executablePath:await bin.executablePath(),args:[...bin.args,'--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try{const page=await browser.newPage();const result=await page.evaluate((functions)=>{
  const N=512,V=.6,pre=`#version 300 es
precision highp float;precision highp sampler2D;out vec4 outColor;uniform sampler2D lightningTex;uniform float originalBoltBottomU,hw;uniform vec4 lightningPath[128];float channelJaggedness;uniform float keep;uniform vec2 aspectRatios;
vec2 screenTexDx,screenTexDy,texCoord;float sampledStrikeCoverage=0.,capturedStrikeRodTipY=-1.;const float PI=3.14159265,lightningTexAspect=.5;
bool inLightningWorldTile(){return true;}float lightningHeightScale(){return 1.;}
`;
  // view: world x in [-.1, max(|hw|,0)+.1] around the strike point, y in [-.02, .78]
  const main=`\nuniform vec4 view;uniform int arcPass;void main(){channelJaggedness=keep;vec2 px=gl_FragCoord.xy/${N}.;if(arcPass==1){outColor=vec4(evalExtArc(gl_FragCoord.x/${N}.,hw,${V}),0,1);return;}texCoord=view.xy+px*view.zw;screenTexDx=vec2(view.z/${N}.,0);screenTexDy=vec2(0,view.w/${N}.);displayExternalLightning(vec2(0,${V}),hw,1.0,1.,vec3(1),0.);outColor=vec4(sampledStrikeCoverage);}`;
  const canvas=document.createElement('canvas');const gl=canvas.getContext('webgl2');if(!gl||!gl.getExtension('EXT_color_buffer_float'))throw Error('float framebuffer unavailable');
  const sh=(t,x)=>{const o=gl.createShader(t);gl.shaderSource(o,x);gl.compileShader(o);if(!gl.getShaderParameter(o,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(o));return o};
  const p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,'#version 300 es\nvoid main(){vec2 q=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(q*2.-1.,0,1);}'));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,pre+functions+main));gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));gl.useProgram(p);
  // A straight 8-texel trunk down the middle of a 512 x 1024 tile, mipmapped like the real one.
  const art=new Uint8Array(512*1024*2);for(let y=0;y<1024;y++)for(let x=252;x<260;x++)art[(y*512+x)*2]=255;
  gl.activeTexture(gl.TEXTURE0);const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);gl.texImage2D(gl.TEXTURE_2D,0,gl.RG8,512,1024,0,gl.RG,gl.UNSIGNED_BYTE,art);gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  const target=gl.createTexture();gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,target);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,N,N,0,gl.RGBA,gl.FLOAT,null);const fb=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target,0);
  const u=n=>gl.getUniformLocation(p,n);gl.uniform1i(u('lightningTex'),0);gl.uniform1f(u('originalBoltBottomU'),.5);gl.uniform2f(u('aspectRatios'),1,1);
  const read=(h)=>{const data=new Float32Array(N*h*4);gl.readPixels(0,0,N,h,gl.RGBA,gl.FLOAT,data);return data};
  // A kinked path down the middle of the tile, for the stroke (positive CG keeps 0.35 of it).
  const path=new Float32Array(512);for(let i=0;i<256;i++){path[2*i]=.5;path[2*i+1]=.02*Math.sin(i*.7)*Math.sin(Math.PI*i/255);}
  gl.uniform4fv(u('lightningPath'),path);
  return [1,.35].flatMap(keep=>[0,.05,.15,.6,1.5,-.15,-1.5].map(r=>{
   gl.uniform1f(u('keep'),keep);const lit_=keep<1?.05:.25; // the stroke is thinner than this tile's trunk
   const hw=r*V,x0=Math.min(hw,0)-.1,span=Math.max(Math.abs(hw)+.2,.8),view=[x0,-.02,span,span];
   gl.uniform1f(u('hw'),hw);gl.uniform4fv(u('view'),view);
   gl.viewport(0,0,N,1);gl.uniform1i(u('arcPass'),1);gl.drawArrays(gl.TRIANGLES,0,3);
   const arc=read(1),points=[];for(let i=0;i<N;i++)points.push([arc[i*4],arc[i*4+1]]);
   gl.viewport(0,0,N,N);gl.uniform1i(u('arcPass'),0);gl.drawArrays(gl.TRIANGLES,0,3);
   const img=read(N),px=span/N,litRows=new Set(),litCols=new Set();let stray=0,lit=0;
   for(let j=0;j<N;j++)for(let i=0;i<N;i++){if(!(img[(j*N+i)*4]>lit_))continue;lit++;litRows.add(j);litCols.add(i);
    const x=view[0]+(i+.5)*px,y=view[1]+(j+.5)*px;let best=1e9;for(const q of points)best=Math.min(best,Math.hypot(q[0]-x,q[1]-y));
    if(best>.0047+2.5*px)stray++;}
   // every height along the channel and, for wide arcs, every column is crossed
   let gaps=0;for(let j=0;j<N;j++){const y=view[1]+(j+.5)*px;if(y>.03*V&&y<.97*V&&!litRows.has(j))gaps++;}
   if(Math.abs(r)>=1)for(let i=0;i<N;i++){const x=view[0]+(i+.5)*px;if(x>Math.min(hw,0)+.03&&x<Math.max(hw,0)-.03&&!litCols.has(i))gaps++;}
   return {keep,r,lit,stray,gaps};
  }));
 },functions);
  for(const c of result){assert(c.lit>300,JSON.stringify(result));assert.equal(c.stray,0,JSON.stringify(result));assert.equal(c.gaps,0,JSON.stringify(result));}
  console.log('GPU positive CG arc draws one unbroken channel at every origin offset',JSON.stringify(result));
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});

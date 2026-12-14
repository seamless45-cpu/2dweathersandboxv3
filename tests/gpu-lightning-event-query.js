'use strict';
const fs=require('fs'),assert=require('assert'),{chromium}=require('playwright-core');
(async()=>{
 const shader=fs.readFileSync('shaders/fragment/lightningEventShader.frag','utf8');
 const bin=(await import(require.resolve('@sparticuz/chromium'))).default;
 const browser=await chromium.launch({executablePath:await bin.executablePath(),args:[...bin.args,'--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try {
  const page=await browser.newPage();
  const results=await page.evaluate(async frag=>{
   const gl=document.createElement('canvas').getContext('webgl2');if(!gl)throw Error('webgl2');
   function sh(type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;}
   const p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,'#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}'));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,frag));gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));gl.useProgram(p);
   const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
   gl.uniform1i(gl.getUniformLocation(p,'lightningDataTex'),0);gl.viewport(0,0,1,1);gl.colorMask(false,false,false,false);
   async function check(starts,cutoff){const data=new Float32Array(48);for(let i=0;i<starts.length;i++)data[i*4+2]=starts[i];gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,6,2,0,gl.RGBA,gl.FLOAT,data);gl.uniform1f(gl.getUniformLocation(p,'afterIteration'),cutoff);const q=gl.createQuery();gl.beginQuery(gl.ANY_SAMPLES_PASSED,q);gl.drawArrays(gl.TRIANGLES,0,3);gl.endQuery(gl.ANY_SAMPLES_PASSED);gl.flush();for(let i=0;i<200;i++){if(gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE)){const r=gl.getQueryParameter(q,gl.QUERY_RESULT);gl.deleteQuery(q);return r;}await new Promise(resolve=>setTimeout(resolve,5));}throw Error('query timeout');}
   const out=[];for(const [starts,cutoff] of [[[],0],[[10],0],[[10],10],[[5,10,11],10],[[5,10,11],11],[[0,0,0,0,0,500],499]])out.push(await check(starts,cutoff));return {out,error:gl.getError()};
  },shader);
  assert.deepEqual(results.out.map(Boolean),[false,true,false,true,false,true]);assert.equal(results.error,0);console.log('GPU lightning event predicate:',results);
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});

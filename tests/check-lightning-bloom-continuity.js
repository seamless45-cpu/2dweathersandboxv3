'use strict';
const assert=require('assert'),fs=require('fs');
const shader=fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag','utf8');
const app=fs.readFileSync('app.js','utf8');
assert.match(shader,/texture\(hdrTex, texCoord\)\.rgb/);
assert.match(shader,/max\(peak - 1\.05, 0\.0\)/);
assert.match(shader,/if \(any\(isnan\(outputCol\)\) \|\| any\(isinf\(outputCol\)\)\)/);
// Bloom remains governed by its user setting and the bright-pixel gate. The
// bounded bright/composite path changes the strike light, not that gate.
assert.match(app,/if \(!SETUP_MODE && guiControls\.bloomEnabled\) \{/);
assert.doesNotMatch(app,/guiControls\.bloomEnabled \|\| lightningActiveForFrame/);
// The reused pyramid is in the screen space of the view it was built for. It
// is remapped to the current view, so zoom, pan or shake does not leave a ghost.
assert.match(fs.readFileSync('shaders/fragment/postProcessingShader.frag','utf8'),
  /texture\(bloomTex, uv \+ uv \* bloomReprojection\.xy \+ bloomReprojection\.zw\)/);
assert.doesNotMatch(app,/lightningBloomCacheValid|skipLightningBloomFrame/);
{
  // Run app.js's remap against the vertex shader's camera: a world point must
  // be looked up at the screen position it had in the view the pyramid was built for.
  const start=app.indexOf('let bloomScale = 0'),end=app.indexOf("gl.uniform4f(getUniformLoc(postProcessingProgram, 'bloomReprojection')");
  assert(start>0&&end>start);
  const remap=new Function('bloomActiveThisFrame','bloomPyramidFrameNum','frameNum','bloomPyramidView',
    'renderViewX','renderViewY','cam','canvas_aspect',
    app.slice(start,end)+'return [bloomScale,bloomScale,bloomOffsetX,bloomOffsetY];');
  const simAspect=4,canvasAspect=1.6;
  const uvOf=(w,v)=>[((w[0]+v[0])*v[2])*.5+.5,((w[1]+v[1]*simAspect)*v[2]*canvasAspect/simAspect)*.5+.5];
  for(const [built,now] of [[[0,0,1],[0,0,1.2]],[[.3,-.2,4],[.25,-.18,3.1]],[[.99,0,2],[-.99,0,2.5]],[[-.4,.1,.6],[-.4,.1,.6]]]){
    const t=remap(true,10,11,built,now[0],now[1],{curZoom:now[2]},canvasAspect);
    for(const w of [[0,0],[.2,.4],[-.5,-.3]]){
      const u=uvOf(w,now),got=[u[0]*(1+t[0])+t[2],u[1]*(1+t[1])+t[3]];
      // across the wrap seam the built view saw the neighbouring copy of the world
      const shift=2*Math.round((built[0]-now[0])/2),want=uvOf([w[0]-shift,w[1]],built);
      assert(Math.hypot(got[0]-want[0],got[1]-want[1])<1e-9,JSON.stringify({built,now,w,got,want}));
    }
  }
  assert.deepStrictEqual(remap(false,10,11,[1,1,3],0,0,{curZoom:1},canvasAspect),[0,0,0,0]);
}
// Upstream's single bilinear sample can miss a narrow channel at large
// downsample ratios. This is the deliberate visual tradeoff of this restore.
const bilinear=(x,p)=>Math.max(0,1-Math.abs(x-(p+.5)));
assert.equal(bilinear(4,0),0);
assert(bilinear(4,3)>0);
console.log('Shared bloom state, camera reprojection and thin-channel limitation passed');

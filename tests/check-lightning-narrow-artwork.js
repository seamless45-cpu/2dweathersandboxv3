'use strict';
// Rasterize the real generator with identical seeds; only stroke width should
// change, not the random walk, fork choices, or upstream brightness function.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const {installOffscreenCanvas}=require('./ic-canvas-stub');const restore=installOffscreenCanvas();
const source=fs.readFileSync('upstreamLightningGenerator.js','utf8');
function render(widthScale){let state=12345;const math=Object.create(Math);math.random=()=>{state=(state*1664525+1013904223)>>>0;return state/4294967296};const c={Math:math,OffscreenCanvas:global.OffscreenCanvas};vm.createContext(c);vm.runInContext(source,c);const img=c.generateUpstreamLightningBolt(250,500,1,widthScale);return {img,state}}
const old=render(1),narrow=render(.7),bold=render(1.25);
assert.equal(old.state,narrow.state,'narrowing must not change random geometry');
assert.equal(old.state,bold.state,'making the channel bolder must not change random geometry');
let oldPixels=0,newPixels=0,boldPixels=0,rows=0,drift=0,boldRows=0,boldDrift=0;
for(let y=0;y<500;y++){let oldCount=0,newCount=0,boldCount=0,oldX=0,newX=0,boldX=0;for(let x=0;x<250;x++){let i=(y*250+x)*4;if(old.img.data[i]>242){oldPixels++;oldCount++;oldX+=x}if(narrow.img.data[i]>242){newPixels++;newCount++;newX+=x}if(bold.img.data[i]>242){boldPixels++;boldCount++;boldX+=x}}
 if(oldCount && newCount){drift+=Math.abs(oldX/oldCount-newX/newCount);rows++}
 if(oldCount && boldCount){boldDrift+=Math.abs(oldX/oldCount-boldX/boldCount);boldRows++}}
assert(newPixels<oldPixels*.85 && newPixels>oldPixels*.45,`old ${oldPixels} narrow ${newPixels}`);
assert(boldPixels>oldPixels*1.15 && boldPixels<oldPixels*1.35,`old ${oldPixels} bold ${boldPixels}`);
assert(rows>300 && drift/rows<1.5,`narrowed channel path shifted ${drift/rows}, rows ${rows}`);
assert(boldRows>300 && boldDrift/boldRows<0.75,`bolder channel centerline shifted ${boldDrift/boldRows}, rows ${boldRows}`);
assert.match(source,/Math\.pow\(lineWidth, 2\.0\)/);
assert.match(source,/ctx\.lineWidth = lineWidth \* channelWidthScale/);
assert.match(source,/ctx\.lineWidth = line_width \* channelWidthScale/);
const app=fs.readFileSync('app.js','utf8');
assert.match(app,/gl\.getParameter\(gl\.MAX_TEXTURE_SIZE\) >= 3200/);
assert.match(app,/width : 1600, height : 3200, logicalScale : 0\.64/);
assert.match(app,/width : 1250, height : 2500, logicalScale : 0\.5/);
assert.match(app,/const LIGHTNING_CHANNEL_WIDTH_SCALE = 1\.25;/);
assert.equal((app.match(/channelWidthScale : LIGHTNING_CHANNEL_WIDTH_SCALE/g)||[]).length,3,
  'all phone and desktop artwork variants must use the same modest width boost');
const worker=fs.readFileSync('lightningGenerator.js','utf8');
assert.match(worker,/msg\.channelWidthScale \|\| 1/);
restore();console.log('Lightning width controls preserve the seeded path; phone/desktop artwork is 25% bolder');

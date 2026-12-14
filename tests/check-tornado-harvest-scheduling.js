'use strict';
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const app=fs.readFileSync('app.js','utf8');
let start=app.indexOf('  function pollTornadoScan()'),end=app.indexOf('  // Judge the columns',start);
assert(start>=0&&end>start);const code=app.slice(start,end);let reads=[],deletes=[],analyzed=0;
const context={gl:{WAIT_FAILED:0,ALREADY_SIGNALED:1,CONDITION_SATISFIED:2,PIXEL_PACK_BUFFER:1,clientWaitSync:()=>1,bindBuffer:()=>{},getBufferSubData:(_,o,a)=>reads.push(a),deleteBuffer:b=>deletes.push(b),deleteSync:()=>{}},
 gpuProfiler:{cpuBegin:()=>{},cpuEnd:()=>{}},guiControls:{tornadoFormation:true},tornadoScanReadback:{batch:null},lastTornadoScanNote:'',iterNum:1,analyzeTornadoScan:()=>{analyzed++;return []},spawnTornadoFromColumns:()=>{}};
vm.createContext(context);vm.runInContext(code,context);
const packs=()=>['water','base','wall','curl'].map(name=>({name,pbo:name,array:name}));
context.tornadoScanReadback.batch={packs:packs(),sync:1};
for(let i=1;i<=4;i++){context.pollTornadoScan();assert.equal(reads.length,i);assert.equal(analyzed,i===4?1:0)}
assert.equal(context.tornadoScanReadback.batch,null);assert.deepEqual(reads,['water','base','wall','curl']);
context.tornadoScanReadback.batch={packs:packs(),sync:1};context.pollTornadoScan();context.guiControls.tornadoFormation=false;context.pollTornadoScan();assert.equal(reads.length,5);assert.equal(context.tornadoScanReadback.batch,null);assert.equal(deletes.length,8);
console.log('Tornado scan downloads are split per frame and cancelled without remaining downloads.');

'use strict';
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const app = fs.readFileSync('app.js','utf8');
const source = app.slice(app.indexOf('function createLightningEventGate('), app.indexOf('// Snapshot the infrequent precipitation count'));
let calls=[], resultAvailable=false, result=false, alloc=true;
const gl = new Proxy({
  createQuery:()=>alloc?{}:null, deleteQuery:()=>calls.push('delete'),
  getQueryParameter:(_,name)=>name==='QUERY_RESULT_AVAILABLE'?resultAvailable:result,
  getParameter:name=>name==='VIEWPORT'?[0,0,100,100]:name==='COLOR_WRITEMASK'?[true,true,true,true]:0,
  getUniformLocation:(_,name)=>name,
  uniform1f:(name,value)=>calls.push([name,value]),
}, {get:(obj,k)=>k in obj?obj[k]:(typeof k==='string' && k===k.toUpperCase()?k:()=>{})});
const context={};vm.createContext(context);vm.runInContext(source,context);
let gate=context.createLightningEventGate(gl,1,2,3);
assert.equal(gate.poll(1,true),false);
gate.request(4,100,1);assert.equal(gate.poll(1,true),false);
resultAvailable=true;assert.equal(gate.poll(1,true),false); // no event advances watermark
gate.request(4,120,1);assert(calls.some(v=>Array.isArray(v)&&v[0]==='afterIteration'&&v[1]===100));
result=true;assert.equal(gate.poll(1,true),true);assert.equal(gate.poll(1,true),true); // latched
gate.accepted(120);assert.equal(gate.poll(1,true),false);
gate.request(4,130,1);assert(calls.some(v=>Array.isArray(v)&&v[0]==='afterIteration'&&v[1]===120));
assert.equal(gate.poll(2,true),false); // reset discards stale query
gate.request(4,1,2);assert(calls.some(v=>Array.isArray(v)&&v[0]==='afterIteration'&&v[1]===0));
alloc=false;gate.dispose();gate.request(4,1,3);assert.equal(gate.poll(3,false),false);assert.equal(gate.poll(3,true),true); // fallback retains cadence
assert.match(app,/lightningEventGate\.accepted\(iterNum\)/);
console.log('Lightning event query quiet, latch, reset and fallback behavior passed.');

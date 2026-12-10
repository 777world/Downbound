"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {EventEmitter}=require("node:events");
const {summarizeHeapSnapshot,captureHeapSummary}=require("./heap-summary.cjs");
const fixture={snapshot:{meta:{node_fields:["type","name","self_size"],node_types:[["object","code"],"string","number"]}},nodes:[0,0,12,1,0,30,0,1,8]};
test("snapshot aggregates shallow bytes and counts without retaining names",()=>{
 assert.deepEqual(summarizeHeapSnapshot(fixture),[{type:"code",count:1,selfBytes:30},{type:"object",count:2,selfBytes:20}]);
});
test("rejects invalid schema, partial node and invalid type",()=>{
 assert.throws(()=>summarizeHeapSnapshot({}),/Invalid heap snapshot/);
 assert.throws(()=>summarizeHeapSnapshot({...fixture,nodes:[0]}),/Unsupported heap node layout/);
 assert.throws(()=>summarizeHeapSnapshot({...fixture,nodes:[3,0,12]}),/Invalid heap node/);
});
test("captures chunks and removes listener on success and failure",async()=>{
 const ws=new EventEmitter();
 const raw=JSON.stringify(fixture);
 const client={call:async(method,params)=>{assert.equal(method,"HeapProfiler.takeHeapSnapshot");assert.equal(params.reportProgress,false);for(const chunk of [raw.slice(0,10),raw.slice(10)])ws.emit("message",JSON.stringify({method:"HeapProfiler.addHeapSnapshotChunk",params:{chunk}}));}};
 assert.deepEqual(await captureHeapSummary(ws,client),summarizeHeapSnapshot(fixture));assert.equal(ws.listenerCount("message"),0);
 await assert.rejects(captureHeapSummary(ws,{call:async()=>{throw Error("disconnected")}}),/disconnected/);assert.equal(ws.listenerCount("message"),0);
});

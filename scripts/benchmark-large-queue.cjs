"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const assert = require("node:assert/strict");
const filename = path.resolve(__dirname,"../src/main/engine/DownloadQueue.js");
const root = path.resolve(__dirname,"..");
const base = execFileSync("git",["show","e826db71ae41ca0eeca7239848969fac82205ee5:src/main/engine/DownloadQueue.js"],{cwd:root,encoding:"utf8"});
const baseline = {exports:{}};
compileFunction(base,["require","module","exports"],{filename})(createRequire(filename),baseline,baseline.exports);
const variants={before:baseline.exports,after:require(filename)};
const settings={maxConcurrentDownloads:12,retryAttempts:0,defaultDownloadPath:"C:/fixture",destinationRules:{},organizeByType:true};
const make=(methods,n,status="queued")=>{
  const items=new Map();
  for(let i=0;i<n;i++)items.set(String(i),{id:String(i),queueId:"default",status,queueOrder:i+1,priority:(i*17)%13});
  const queue=status==="queued"?[...items.keys()]:[];
  return Object.assign({items,queue,queueSequence:n,queueConfigs:new Map([["default",{id:"default",paused:false,settings:{}}]]),running:new Map(),pausedEngines:new Map(),retryTimers:new Map(),settings:{...settings},snapshot(){},persist(){}},methods);
};
const cases=[
 {name:"allocate",entries:20000,iterations:2000,prepare(methods){const q=make(methods,20000,"completed");return ()=>{for(let i=0;i<2000;i++){const order=q.allocateQueueOrder();q.items.set("new-"+i,{queueOrder:order});}assert.equal(q.queueSequence,22000);return q.queueSequence;};}},
 {name:"saturated-pump",entries:10000,iterations:500,prepare(methods){const q=make(methods,10000);for(let i=0;i<12;i++)q.running.set("live-"+i,{});return ()=>{for(let i=0;i<500;i++)q.pump();assert.equal(q.running.size,12);assert.equal(q.queue.length,10000);return q.queue.length;};}},
 {name:"manual-blocked-pump",entries:10000,iterations:50,prepare(methods){const q=make(methods,10000);q.queueConfigs.get("default").settings.automaticProgression=false;return ()=>{for(let i=0;i<50;i++)q.pump();assert.equal(q.running.size,0);assert.equal(q.queue.length,10000);return q.queue.length;};}},
 {name:"manual-start-next",entries:10000,iterations:100,prepare(methods){const q=make(methods,10000);q.stopped=true;return ()=>{for(let i=0;i<100;i++)assert.equal(q.startNext("default"),true);const selected=[...q.items.values()].filter(x=>x.manualQueueStart).map(x=>x.id);assert.equal(selected.length,100);return selected;};}}
];
const results=[];
for(const c of cases){
 const trials={before:[],after:[]};let expected;
 for(let i=-1;i<5;i++)for(const mode of i%2===0?["before","after"]:["after","before"]){
  const run=c.prepare(variants[mode]);global.gc?.();
  const start=performance.now();const result=run();const ms=performance.now()-start;
  if(expected===undefined)expected=result;else assert.deepEqual(result,expected);
  if(i>=0)trials[mode].push(ms);
 }
 const median=arr=>arr.slice().sort((a,b)=>a-b)[2];
 const row={name:c.name,entries:c.entries,iterations:c.iterations,beforeMs:median(trials.before),afterMs:median(trials.after),trials};
 results.push(row);console.log(JSON.stringify(row));
}
if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(results,null,2));

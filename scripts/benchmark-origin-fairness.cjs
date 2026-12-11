"use strict";
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const assert = require("node:assert/strict");
const root=path.resolve(__dirname,"..");
const filename=path.join(root,"src/main/engine/http-connection-budget.js");
const base=execFileSync("git",["show","e826db71ae41ca0eeca7239848969fac82205ee5:src/main/engine/http-connection-budget.js"],{cwd:root,encoding:"utf8"});
const baseline={exports:{}};
compileFunction(base,["require","module","exports"],{filename})(createRequire(filename),baseline,baseline.exports);
const versions={before:baseline.exports.HttpConnectionBudget,after:require(filename).HttpConnectionBudget};
const {request}=require("../src/main/engine/http");
const payload=Buffer.alloc(65536,71), expected=createHash("sha256").update(payload).digest("hex");
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function server(wait){
 const instance=http.createServer((_req,res)=>{setTimeout(()=>{res.writeHead(200,{"Content-Length":payload.length});res.end(payload);},wait);});
 await new Promise((r,j)=>{instance.once("error",j);instance.listen(0,"127.0.0.1",r);});
 return {instance,url:"http://127.0.0.1:"+instance.address().port+"/payload.bin"};
}
async function run(Budget,a,b){
 const budget=new Budget({global:4,initial:4,maximum:4});
 let complete=0,peak=0;
 const t0=performance.now();
 async function get(url){
   const {response}=await request(url,{budget,requestOptions:{agent:false}});
   peak=Math.max(peak,budget.active);
   const hash=createHash("sha256");let bytes=0;
   for await(const chunk of response){hash.update(chunk);bytes+=chunk.length;}
   assert.equal(bytes,payload.length);assert.equal(hash.digest("hex"),expected);complete++;
 }
 const bulk=Array.from({length:48},()=>get(a));
 // Let the bulk request batch occupy all four slots before the other origin arrives.
 assert.equal(budget.active,4);
 await delay(5);
 const started=performance.now();
 await get(b);
 const otherMs=performance.now()-started;
 await Promise.all(bulk);
 const allMs=performance.now()-t0;
 assert.equal(complete,49);assert.equal(budget.active,0);assert.equal(peak,4);
 return {otherMs,allMs,complete,peak};
}
async function main(){
 const a=await server(35), b=await server(5);
 try{
  const trials={before:[],after:[]};
  for(let i=-1;i<5;i++)for(const mode of i%2===0?["before","after"]:["after","before"]){
   const row=await run(versions[mode],a.url,b.url);
   if(i>=0){trials[mode].push(row);console.log(JSON.stringify({mode,trial:i+1,...row}));}
  }
  const median=a=>a.slice().sort((a,b)=>a-b)[2];
  const summaries=Object.fromEntries(Object.entries(trials).map(([mode,t])=>[mode,{otherMedianMs:median(t.map(x=>x.otherMs)),allMedianMs:median(t.map(x=>x.allMs))}]));
  const result={baseline:"e826db71ae41ca0eeca7239848969fac82205ee5",bulkRequests:48,otherRequests:1,bytesPerRequest:payload.length,global:4,originLimit:4,bulkDelayMs:35,otherDelayMs:5,trials,summaries};
  if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(result,null,2));
  console.log(JSON.stringify(summaries,null,2));
 }finally{await Promise.all([a,b].map(({instance})=>new Promise(r=>instance.close(r))));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

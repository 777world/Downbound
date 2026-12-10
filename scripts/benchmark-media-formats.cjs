"use strict";
const fs=require("node:fs");
const path=require("node:path");
const {performance}=require("node:perf_hooks");
const {execFileSync}=require("node:child_process");
const {compileFunction}=require("node:vm");
const {createRequire}=require("node:module");
const assert=require("node:assert/strict");
const root=path.resolve(__dirname,".."), filename=path.join(root,"src/main/media/formats.js");
const base=execFileSync("git",["show","e826db71ae41ca0eeca7239848969fac82205ee5:src/main/media/formats.js"],{cwd:root,encoding:"utf8"});
const original={exports:{}};
compileFunction(base,["require","module","exports"],{filename})(createRequire(filename),original,original.exports);
const versions={before:original.exports.normalizeFormats,after:require(filename).normalizeFormats};
function fixture(n,distinct){
 const formats=Array.from({length:n},(_,i)=>{
   const k=(i*17)%distinct;
   return {format_id:String(i+1),url:"https://example.test/"+i,ext:k%5===0?"m4a":"mp4",vcodec:k%5===0?"none":k%2?"avc1":"vp9",acodec:k%5===0?"aac":k%3?"none":"aac",height:k%5===0?undefined:[360,480,720,1080,2160][k%5],width:1920,fps:k%2?30:60,tbr:100+k,language:["en","ar","fr"][k%3],format_note:k%7===0?"HDR":"",protocol:"https",has_drm:k%19===0,filesize:100000+i};
 });
 return {formats,original_language:"en"};
}
const results=[];
for(const [n,distinct,loops] of [[200,150,300],[10000,250,30]]){
 const info=fixture(n,distinct);
 const expected=versions.before(info);
 assert.deepEqual(versions.after(info),expected);
 const trials={before:[],after:[]};
 for(let trial=-1;trial<5;trial++)for(const mode of trial%2===0?["before","after"]:["after","before"]){
   global.gc?.(); const t=performance.now();
   let result;for(let i=0;i<loops;i++)result=versions[mode](info);
   const ms=performance.now()-t;
   assert.deepEqual(result,expected);
   if(trial>=0)trials[mode].push(ms);
 }
 const median=a=>a.slice().sort((a,b)=>a-b)[2];
 results.push({n,distinct,loops,outputCount:expected.length,beforeMs:median(trials.before),afterMs:median(trials.after),trials});
}
console.log(JSON.stringify(results,null,2));
if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(results,null,2));

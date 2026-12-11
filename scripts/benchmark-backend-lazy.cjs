"use strict";
const {execFileSync,spawnSync}=require("node:child_process");
const {performance}=require("node:perf_hooks");
const {EventEmitter}=require("node:events");
const {compileFunction}=require("node:vm");
const {createRequire}=require("node:module");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,"..");
const rev="e826db71ae41ca0eeca7239848969fac82205ee5";
const paths=["src/main/translate.js","src/main/ipc-handlers.js"];
function worker(mode,locale){
 // Both variants are compiled before the timer to exclude git and compilation.
 const entries=paths.map(relative=>{
  const filename=path.join(root,relative),source=mode==="before"?execFileSync("git",["show",rev+":"+relative],{cwd:root,encoding:"utf8"}):fs.readFileSync(filename,"utf8");
  const module={exports:{}},load=compileFunction(source,["require","module","exports","__dirname","__filename"],{filename});
  return ()=>{load(createRequire(filename),module,module.exports,path.dirname(filename),filename);return module.exports;};
 });
 global.gc?.();const initial=process.memoryUsage();const start=performance.now();
 const {translate}=entries[0]();const {createHandlers}=entries[1]();
 const manager=new EventEmitter();manager.getAll=()=>[];
 const handlers=createHandlers({services:{manager,settings:{},mediaDetector:{},mediaTools:{}},desktop:null});
 assert(handlers["download:add"]);
 const output=translate(locale,"updates.available",{version:"3.0"});assert(output.includes("3.0"));
 const elapsedMs=performance.now()-start;global.gc?.();const memory=process.memoryUsage();
 const files=Object.keys(require.cache),locales=files.filter(x=>/shared[\\/]locales[\\/]/.test(x));
 const optional=files.filter(x=>/[\\/](TorrentMetadata|library-tools|metadata-export|queue-media-clips)\.js$/.test(x));
 console.log(JSON.stringify({mode,locale,elapsedMs,heapDelta:memory.heapUsed-initial.heapUsed,rssDelta:memory.rss-initial.rss,localeCount:locales.length,localeBytes:locales.reduce((n,p)=>n+fs.statSync(p).size,0),optionalCount:optional.length,output}));
}
function main(){
 if(process.argv[2]==="--worker")return worker(...process.argv.slice(3));
 const results=[];
 for(const locale of ["en","fr"]){
  const trials={before:[],after:[]};
  for(let i=-1;i<7;i++)for(const mode of i%2===0?["before","after"]:["after","before"]){
   const p=spawnSync(process.execPath,["--expose-gc",__filename,"--worker",mode,locale],{encoding:"utf8",timeout:30000});
   if(p.status!==0)throw Error(p.stderr||p.error?.message);
   const row=JSON.parse(p.stdout.trim());if(i>=0)trials[mode].push(row);
  }
  assert.equal(trials.before[0].output,trials.after[0].output);
  const summary=Object.fromEntries(Object.entries(trials).map(([mode,t])=>[mode,Object.fromEntries(["elapsedMs","heapDelta","rssDelta","localeCount","localeBytes","optionalCount"].map(k=>[k,t.map(x=>x[k]).sort((a,b)=>a-b)[3]]))]));
  results.push({locale,trials,summary});console.log(JSON.stringify({locale,summary}));
 }
 if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify({rev,results},null,2));
}
main();

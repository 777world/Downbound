"use strict";
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { verifyChecksum } = require("../src/main/engine/transfer-integrity");
async function old(file, expected) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024*1024 })) hash.update(chunk);
  if (hash.digest("hex") !== expected) throw Error("Checksum mismatch");
}
async function worker() {
  const [mode,file,digest,lanes] = process.argv.slice(3);
  global.gc?.();
  const initial = process.memoryUsage();
  let peak = { ...initial };
  const sample = () => {
    const m = process.memoryUsage();
    for (const key of ["rss","external","arrayBuffers","heapUsed"]) peak[key] = Math.max(peak[key], m[key]);
  };
  const timer = setInterval(sample, 5);
  const start = performance.now();
  const cpu = process.cpuUsage();
  try {
    await Promise.all(Array.from({length:Number(lanes)}, () => (mode==="old"?old:verifyChecksum)(file,digest)));
    sample();
    console.log(JSON.stringify({mode,lanes:Number(lanes),ms:performance.now()-start,cpuMs:(()=>{const c=process.cpuUsage(cpu);return(c.user+c.system)/1000})(),peak,initial,delta:Object.fromEntries(["rss","external","arrayBuffers","heapUsed"].map(k=>[k,peak[k]-initial[k]]))}));
  } finally {clearInterval(timer);}
}
const median = values => values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
async function main(){
 if(process.argv[2]==="--worker")return worker();
 const output=process.argv[2];
 const dir=await fsp.mkdtemp(path.join(os.tmpdir(),"downbound-hash-bench-"));
 const file=path.join(dir,"payload.bin");
 try{
   const block=Buffer.alloc(1024*1024);
   for(let i=0;i<block.length;i++)block[i]=i%251;
   const hash=createHash("sha256");
   const handle=await fsp.open(file,"wx");
   try{for(let i=0;i<128;i++){await handle.writeFile(block);hash.update(block);}await handle.sync();}finally{await handle.close();}
   const digest=hash.digest("hex");
   const results=[];
   for(const lanes of [4,12]){
     const trials=[];
     for(let i=0;i<3;i++)for(const mode of i%2?["new","old"]:["old","new"]){
       const p=spawnSync(process.execPath,["--expose-gc",__filename,"--worker",mode,file,digest,String(lanes)],{encoding:"utf8",timeout:120000});
       if(p.status!==0)throw Error(p.stderr||String(p.error));
       const row=JSON.parse(p.stdout.trim()); trials.push(row);console.log(JSON.stringify(row));
     }
     const summaries={};
     for(const mode of ["old","new"]){const t=trials.filter(x=>x.mode===mode);summaries[mode]={medianMs:median(t.map(x=>x.ms)),medianCpuMs:median(t.map(x=>x.cpuMs)),medianPeakRssMiB:median(t.map(x=>x.peak.rss))/1048576,medianPeakArrayBufferDeltaMiB:median(t.map(x=>x.delta.arrayBuffers))/1048576,medianPeakExternalDeltaMiB:median(t.map(x=>x.delta.external))/1048576};}
     results.push({lanes,fileMiB:128,digest,trials,summaries});
   }
   if(output)await fsp.writeFile(output,JSON.stringify(results,null,2));
   console.log(JSON.stringify(results.map(({lanes,summaries})=>({lanes,summaries})),null,2));
 }finally{await fsp.rm(dir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

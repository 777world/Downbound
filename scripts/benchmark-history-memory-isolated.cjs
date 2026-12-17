"use strict";
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),assert=require("node:assert/strict"),{performance}=require("node:perf_hooks"),{execFileSync}=require("node:child_process");
const {Database}=require("../src/main/database/database"),{DownloadsRepo}=require("../src/main/database/downloads-repo");
async function sample(root,mode){const db=new Database(root);await db.initialize();try{const repo=new DownloadsRepo(db);global.gc();const base=process.memoryUsage();const start=performance.now(),items=new Map();let peakHeap=0,peakRss=0,seen=0;
for(const item of (mode==="old"?repo.getAll():repo.restoreEntries())){items.set(item.id,{...item,headers:{...item.headers}});if(++seen%1000===0){global.gc();const m=process.memoryUsage();peakHeap=Math.max(peakHeap,m.heapUsed-base.heapUsed);peakRss=Math.max(peakRss,m.rss-base.rss);}}
assert.equal(items.size,20000);console.log(JSON.stringify({mode,peakHeapMiB:peakHeap/1048576,peakRssMiB:peakRss/1048576,elapsedMs:performance.now()-start}));}finally{db.close();}}
(async()=>{if(process.argv[2]==="--sample"){await sample(process.argv[3],process.argv[4]);return;}
const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-memory-isolated-")),db=new Database(root);
try{await db.initialize();const repo=new DownloadsRepo(db);for(let i=0;i<20000;i+=1000)repo.saveProgressBatch(Array.from({length:1000},(_,j)=>({id:String(i+j),filename:"file-"+(i+j)+".bin",url:"https://example.test/file/"+(i+j),savePath:root,status:"completed",createdAt:new Date(1700000000000+(i+j)*1000).toISOString(),headers:{Accept:"*/*"},media:{title:"Sample "+(i+j),description:"Fixture description ".repeat(50)}})));db.close();
const trials=[];for(const mode of ["old","new","new","old","old","new"])trials.push(JSON.parse(execFileSync(process.execPath,["--expose-gc",__filename,"--sample",root,mode],{encoding:"utf8",windowsHide:true})));
const result={trials,measurement:"Independent fresh processes, GC-sampled high-water marks above each process baseline; includes synthetic media-rich history; not Electron idle RAM"};console.log(JSON.stringify(result));await fs.writeFile(process.argv[2],JSON.stringify(result,null,2));}finally{db.close();await fs.rm(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1});


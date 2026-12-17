"use strict";
const {DownloadManager}=require("../src/main/engine/DownloadManager"),{performance}=require("node:perf_hooks"),{execFileSync}=require("node:child_process"),fs=require("node:fs");
function make(){const m=new DownloadManager();for(let i=0;i<20000;i++){const id=String(i);m.items.set(id,{id,url:"https://example.test/"+i,filename:"file-"+i,createdAt:new Date(1700000000000+Math.floor(i/3)*1000).toISOString(),status:"completed",kind:"file",headers:{Accept:"*/*"},privateSession:i%11===0,sessionRequired:i%7===0});}return m;}
if(process.argv[2]==="--sample"){
 const mode=process.argv[3],m=make(),baseline=()=>{};if(mode==="before")m.on("changed",baseline);
 m.on("activity",()=>m.hasActiveTransfers());let copies=0;const pub=m.publicItem.bind(m);m.publicItem=x=>{copies++;return pub(x)};
 global.gc();const start=process.memoryUsage(),t=performance.now();let peak=start.heapUsed,rss=start.rss;
 const observe=()=>{const usage=process.memoryUsage();peak=Math.max(peak,usage.heapUsed);rss=Math.max(rss,usage.rss);};
 for(let i=0;i<12;i++){m.snapshot();observe();const items=mode==="before"?m.getAll().filter(x=>!x.privateSession&&!x.sessionRequired).slice(0,500):m.getRemoteDownloads();if(items.length!==500)throw Error("Unexpected history length");observe();}
 console.log(JSON.stringify({mode,elapsedMs:performance.now()-t,additionalHeapMiB:(peak-start.heapUsed)/1048576,additionalRssMiB:(rss-start.rss)/1048576,publicCopies:copies}));
}else{
 const rows=[];for(const mode of ["before","after","after","before","before","after"])rows.push(JSON.parse(execFileSync(process.execPath,["--expose-gc",__filename,"--sample",mode],{encoding:"utf8",windowsHide:true})));
 const result={records:20000,iterations:12,rows,measurement:"fresh-process sampled allocation high-water mark; not steady-state idle memory"};
 fs.writeFileSync(process.argv[2],JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}

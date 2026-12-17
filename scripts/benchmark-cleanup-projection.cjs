"use strict";
const {Database}=require("../src/main/database/database");
const {DownloadsRepo}=require("../src/main/database/downloads-repo");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),assert=require("node:assert/strict"),{performance}=require("node:perf_hooks");
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-cleanup-bench-"));
 const db=new Database(root);
 try{
 await db.initialize();
 const repo=new DownloadsRepo(db),count=20000;
 for(let offset=0;offset<count;offset+=1000){
 repo.saveProgressBatch(Array.from({length:1000},(_,j)=>{const i=offset+j;return{id:String(i),url:"https://example.test/download/"+i,filename:"file-"+i+".bin",savePath:root,createdAt:new Date(1700000000000+i*1000).toISOString(),status:i%2?"completed":"failed",kind:"file",resumable:i%3===0,errorCode:i%5===0?"NETWORK_ERROR":null,headers:{Accept:"*/*"},totalSize:1024,downloadedSize:1024};}));
 }
 const project=({id,status,kind,savePath,resumable,errorCode})=>({id,status,kind,savePath,resumable,errorCode});
 assert.deepEqual(repo.getAll().map(project),repo.getCleanupEntries());
 const trials=[];
 for(let i=0;i<5;i++){
  const row={};
  for(const [name,run] of (i%2?[["after",()=>repo.getCleanupEntries()],["before",()=>repo.getAll()]]:[["before",()=>repo.getAll()],["after",()=>repo.getCleanupEntries()]])){
   global.gc?.();const start=performance.now(),data=run();row[name]=performance.now()-start;assert.equal(data.length,count);
  }
  trials.push(row);
 }
 const output={count,trials,medianBeforeMs:trials.map(x=>x.before).sort((a,b)=>a-b)[2],medianAfterMs:trials.map(x=>x.after).sort((a,b)=>a-b)[2]};
 console.log(JSON.stringify(output));if(process.argv[2])await fs.writeFile(process.argv[2],JSON.stringify(output,null,2));
 }finally{db.close();await fs.rm(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});

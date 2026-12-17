"use strict";
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),assert=require("node:assert/strict"),{performance}=require("node:perf_hooks");
const {Database}=require("../src/main/database/database"),{DownloadsRepo}=require("../src/main/database/downloads-repo");
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-history-bench-")),db=new Database(root);
 try{await db.initialize();const repo=new DownloadsRepo(db),count=20000,changes=()=>db.db.prepare("SELECT total_changes() AS n").get().n;
 for(let i=0;i<count;i+=1000)repo.saveProgressBatch(Array.from({length:1000},(_,j)=>({id:String(i+j),url:"https://example.test/file/"+(i+j),filename:"file-"+(i+j)+".bin",savePath:root,status:"completed",kind:"file",totalSize:1024,downloadedSize:1024,createdAt:new Date(1700000000000+(i+j)*1000).toISOString(),headers:{Accept:"*/*"},sessionRequired:false,eta:null})));
 repo.saveProgressBatch(repo.getAll());
 const trials=[];
 for(let i=0;i<5;i++){const row={};for(const [name,run] of (i%2?[["after",x=>repo.saveRestoredHistoryBatch(x)],["before",x=>repo.saveProgressBatch(x)]]:[["before",x=>repo.saveProgressBatch(x)],["after",x=>repo.saveRestoredHistoryBatch(x)]])){
 const history=repo.getAll();global.gc?.();const start=performance.now(),prior=changes();
 for(let offset=0;offset<history.length;offset+=128)run(history.slice(offset,offset+128));
 row[name]={ms:performance.now()-start,writes:changes()-prior};
 assert.equal(row[name].writes,name==="before"?count:0);
 }trials.push(row);}
 const result={count,trials,medianBeforeMs:trials.map(x=>x.before.ms).sort((a,b)=>a-b)[2],medianAfterMs:trials.map(x=>x.after.ms).sort((a,b)=>a-b)[2],writesBefore:count,writesAfter:0};
 console.log(JSON.stringify(result));if(process.argv[2])await fs.writeFile(process.argv[2],JSON.stringify(result,null,2));
 }finally{db.close();await fs.rm(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});

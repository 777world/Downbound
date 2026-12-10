"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict");
const {performance}=require("node:perf_hooks"),{execFileSync}=require("node:child_process");
const {TransferWorker}=require("../src/main/engine/transfer-worker"),{DownloadManager}=require("../src/main/engine/DownloadManager"),{fixtureServer,waitFor,checksum}=require("../tests/helpers");
async function pair(trial){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-worker-idle-"));
 const cleanups=[],t={after:fn=>cleanups.push(fn)},workers=[],managers=[];
 try{
  const server=await fixtureServer(t,{size:8*1024*1024});
  const start=async(mode)=>{
   const worker=new TransferWorker("http");workers.push(worker);
   if(mode==="before")worker.idleTimeout=15000;
   const dir=path.join(root,mode);await fs.mkdir(dir);
   const manager=new DownloadManager({settings:{defaultDownloadPath:dir,maxConnectionsPerDownload:1,maxConcurrentDownloads:1},tempPath:path.join(dir,"work"),engineFactory:(_item,options)=>worker.createTransfer(options)});
   managers.push(manager);
   const id=await manager.addDownload({url:server.url+"/file.bin?mode="+mode});
   await waitFor(()=>worker.child);
   const child=worker.child;let exitedAt;
   const exited=new Promise(resolve=>child.once("exit",()=>{exitedAt=performance.now();resolve();}));
   await waitFor(()=>manager.requireItem(id).status==="completed"&&worker.jobs.size===0);
   const completedAt=performance.now();
   assert.equal(checksum(await fs.readFile(manager.requireItem(id).filePath)),checksum(server.state.data));
   return {mode,worker,child,exited,completedAt,get exitedAt(){return exitedAt;}};
  };
  const runs=await Promise.all((trial%2?["before","after"]:["after","before"]).map(start));
  const ids=runs.map(x=>x.child.pid);
  const command="$ids=@("+ids.join(",")+");ConvertTo-Json -Compress -InputObject @(Get-Process -Id $ids -ErrorAction SilentlyContinue|ForEach-Object{@{id=$_.Id;rss=$_.WorkingSet64;commit=$_.PrivateMemorySize64}})";
  const memory=JSON.parse(execFileSync("powershell.exe",["-NoProfile","-Command",command],{encoding:"utf8",windowsHide:true}));
  let timeout;
  try{await Promise.race([Promise.all(runs.map(r=>r.exited)),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error("Worker retirement timeout")),25000);})]);}finally{clearTimeout(timeout);}
  return runs.map(r=>{assert.equal(r.worker.child,null);const m=memory.find(x=>x.id===r.child.pid);assert(m,"Missing worker process memory snapshot");return {trial,mode:r.mode,pid:r.child.pid,idleLifetimeMs:r.exitedAt-r.completedAt,rssMiB:m.rss/1048576,commitMiB:m.commit/1048576,verified:1};});
 }finally{
  for(const manager of managers)await manager.shutdown().catch(()=>{});
  for(const worker of workers)await worker.close().catch(()=>{});
  for(const fn of cleanups.reverse())await fn();
  await fs.rm(root,{recursive:true,force:true});
 }
}
(async()=>{const results=[];for(let i=1;i<=2;i++){const rows=await pair(i);results.push(...rows);for(const row of rows)console.log(JSON.stringify(row));if(process.argv[2])await fs.writeFile(process.argv[2],JSON.stringify({results},null,2));}})().catch(e=>{console.error(e);process.exitCode=1;});

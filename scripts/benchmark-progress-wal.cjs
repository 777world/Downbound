"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const fsp=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {performance}=require("node:perf_hooks");
const {Database}=require("../src/main/database/database");
const {DownloadsRepo}=require("../src/main/database/downloads-repo");
const {DownloadManager}=require("../src/main/engine/DownloadManager");
function walStats(file){
 const data=fs.readFileSync(file);
 if(data.length<32)return {bytes:data.length,frames:0,commits:0};
 const page=data.readUInt32BE(8)||65536;
 const stride=24+page;
 assert.equal((data.length-32)%stride,0);
 let commits=0,frames=0;
 for(let offset=32;offset<data.length;offset+=stride){
   frames++;
   if(data.readUInt32BE(offset+4)!==0)commits++;
 }
 return {bytes:data.length,frames,commits};
}
async function run(mode,jobs,flushes){
 const dir=await fsp.mkdtemp(path.join(os.tmpdir(),"downbound-wal-bench-"));
 const database=new Database(dir);
 try{
  await database.initialize();
  const db=database.db;
  // Only disable auto-checkpoint in this isolated benchmark, so the complete
  // WAL can be counted. Both modes retain the actual production sync setting.
  db.pragma("wal_autocheckpoint = 0");
  const synchronous=db.pragma("synchronous",{simple:true});
  const repo=new DownloadsRepo(database);
  if(mode==="before")repo.saveProgressBatch=undefined;
  const manager=new DownloadManager({downloadsRepo:repo});
  for(let i=0;i<jobs;i++){
    const id="job-"+i;
    const item={id,url:"https://example.test/"+id,filename:id+".bin",savePath:dir,status:"downloading",totalSize:100000000,downloadedSize:0,headers:{Accept:"*/*"},queueOrder:i+1,createdAt:new Date(1700000000000+i).toISOString()};
    manager.items.set(id,item);manager.persist(item);
  }
  db.pragma("wal_checkpoint(TRUNCATE)");
  const start=performance.now(),cpu=process.cpuUsage();
  for(let j=1;j<=flushes;j++){
    for(const item of manager.items.values()){
      item.downloadedSize=j*65536;item.speed=1048576+j;manager.progressDirty.add(item.id);
    }
    manager.flushPersistence();
  }
  const ms=performance.now()-start;
  const usage=process.cpuUsage(cpu);
  const wal=walStats(database.file+"-wal");
  assert.equal(wal.commits,mode==="before"?jobs*flushes:flushes);
  assert.equal(manager.progressDirty.size,0);
  for(const item of repo.getAll())assert.equal(item.downloadedSize,flushes*65536);
  database.close();
  // Reopen the actual database and verify committed data survived closing.
  await database.initialize();
  const saved=new DownloadsRepo(database).getAll();
  assert.equal(saved.length,jobs);
  for(const item of saved){assert.equal(item.downloadedSize,flushes*65536);assert.equal(item.status,"downloading");}
  return {ms,cpuMs:(usage.user+usage.system)/1000,synchronous,...wal};
 }finally{database.close();await fsp.rm(dir,{recursive:true,force:true});}
}
async function main(){
 const results=[];
 for(const jobs of [4,12]){
  const flushes=50,trials={before:[],after:[]};
  for(let i=-1;i<5;i++)for(const mode of i%2===0?["before","after"]:["after","before"]){
   const row=await run(mode,jobs,flushes);
   if(i>=0){trials[mode].push(row);console.log(JSON.stringify({jobs,mode,trial:i+1,...row}));}
  }
  const median=a=>a.slice().sort((a,b)=>a-b)[2];
  const summaries=Object.fromEntries(Object.entries(trials).map(([mode,t])=>[mode,Object.fromEntries(["ms","cpuMs","bytes","frames","commits","synchronous"].map(k=>[k,median(t.map(x=>x[k]))]))]));
  results.push({jobs,flushes,trials,summaries});
 }
 if(process.argv[2])await fsp.writeFile(process.argv[2],JSON.stringify(results,null,2));
 console.log(JSON.stringify(results.map(({jobs,summaries})=>({jobs,summaries})),null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});

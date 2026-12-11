"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {performance}=require("node:perf_hooks");
const {execFileSync}=require("node:child_process");
const {compileFunction}=require("node:vm");
const {createRequire}=require("node:module");
const root=path.resolve(__dirname,"..");
const {Database}=require("../src/main/database/database");
const {DownloadsRepo}=require("../src/main/database/downloads-repo");
const {DownloadManager}=require("../src/main/engine/DownloadManager");
const {NativeMessagingHost}=require("../src/main/browser-integration/NativeMessagingHost");
function baseline(relative){
 const filename=path.join(root,relative), mod={exports:{}};
 const code=execFileSync("git",["show","e826db71ae41ca0eeca7239848969fac82205ee5:"+relative],{cwd:root,encoding:"utf8"});
 compileFunction(code,["require","module","exports","__dirname","__filename"],{filename})(createRequire(filename),mod,mod.exports,path.dirname(filename),filename);
 return mod.exports;
}
const OriginalHost=baseline("src/main/browser-integration/NativeMessagingHost.js").NativeMessagingHost;
const oldRestore=baseline("src/main/engine/DownloadPersistence.js").restoreDownloads;
const median=a=>a.slice().sort((a,b)=>a-b)[2];
async function history(mode,n){
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-startup-bench-"));
 const db=new Database(folder);
 try{
  await db.initialize();
  const repo=new DownloadsRepo(db);
  const items=Array.from({length:n},(_,i)=>({id:"job-"+i,url:"https://example.test/"+i,filename:"file-"+i+".bin",savePath:folder,status:i%10===0?"cancelled":"completed",totalSize:100,downloadedSize:i%10===0?0:100,queueOrder:i+1,headers:{}}));
  repo.saveProgressBatch(items);
  db.db.pragma("wal_checkpoint(TRUNCATE)");
  db.db.pragma("wal_autocheckpoint=0");
  const manager=new DownloadManager({downloadsRepo:repo,settings:{resumeOnStartup:false}});
  manager.pump=()=>{};
  const start=performance.now();
  await (mode==="before"?oldRestore.call(manager):manager.restoreDownloads());
  const ms=performance.now()-start;
  assert.equal(manager.items.size,n);
  assert.equal(manager.items.get("job-0").status,"cancelled");
  assert.equal(repo.get("job-1").status,"completed");
  assert.equal(repo.get("job-1").downloadedSize,100);
  const wal=await fs.readFile(db.file+"-wal");
  const page=wal.readUInt32BE(8)||65536;
  let commits=0;
  for(let p=32;p<wal.length;p+=24+page)if(wal.readUInt32BE(p+4))commits++;
  assert.equal(commits,mode==="before"?n:Math.ceil(n/128));
  return {ms,commits,walBytes:wal.length};
 }finally{db.close();await fs.rm(folder,{recursive:true,force:true});}
}
async function registration(mode){
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-registration-bench-"));
 try{
  const bin=path.join(folder,"bin");await fs.mkdir(bin);await fs.writeFile(path.join(bin,"Downbound.NativeHost.exe"),"MZfixture");
  const calls=[];let active=0,peak=0;
  const Host=mode==="before"?OriginalHost:NativeMessagingHost;
  const host=new Host({userDataPath:folder,platform:"win32",appPath:process.execPath,binPath:bin,token:"a".repeat(64),registryViews:["64","32"],run:async(command,args)=>{
   assert.equal(command,"reg.exe");assert.equal(args[0],"add");
   calls.push(args);active++;peak=Math.max(peak,active);
   // Simulate an equally delayed registry runner without changing the user's registry.
   await new Promise(r=>setTimeout(r,25));active--;return {stdout:""};
  }});
  const start=performance.now();const result=await host.register("brave");const ms=performance.now()-start;
  assert.equal(result.registered,true);assert.equal(calls.length,4);
  assert.equal(new Set(calls.map(x=>x[1]+x.at(-1))).size,4);
  const manifest=JSON.parse(await fs.readFile(result.path,"utf8"));assert.equal(manifest.name,"com.downbound.native");
  return {ms,calls:calls.length,peak};
 }finally{await fs.rm(folder,{recursive:true,force:true});}
}
async function main(){
 const results=[];
 for(const [name,run] of [["restore-5000",m=>history(m,5000)],["brave-registration-fixture",registration]]){
  const trials={before:[],after:[]};
  for(let i=-1;i<5;i++)for(const mode of i%2===0?["before","after"]:["after","before"]){
   const row=await run(mode);if(i>=0)trials[mode].push(row);
  }
  const summary=Object.fromEntries(Object.entries(trials).map(([k,t])=>[k,Object.fromEntries(Object.keys(t[0]).map(key=>[key,median(t.map(x=>x[key]))]))]));
  results.push({name,trials,summary});console.log(JSON.stringify({name,summary}));
 }
 if(process.argv[2])await fs.writeFile(process.argv[2],JSON.stringify(results,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1});

"use strict";
const fs=require("node:fs/promises"),path=require("node:path");
const MARKER="supervisor-profile-v1",LOCK="supervisor-owner.lock",CONTENT="Downbound isolated supervisor profile v1\n";
// Explicitly reserved candidate profiles only. Never adopt an ordinary desktop
// profile or automatically remove a stale lock after an uncertain shutdown.
async function startIsolatedOwner({profile,downloadPath,binPath,extensionPath,createServices,createRuntime,preview=true,compatibility=false,safeStorage=null,serviceOptions={},createCompatibilityDesktop=null}){
 if(![profile,downloadPath,binPath,extensionPath].every(x=>typeof x==="string"&&path.isAbsolute(x)))throw Error("Explicit absolute supervisor paths required.");
 profile=path.resolve(profile);
 let created=false;
 try{await fs.mkdir(profile);created=true;}catch(e){if(e.code!=="EEXIST")throw e;}
 const stat=await fs.lstat(profile);
 if(!stat.isDirectory()||stat.isSymbolicLink())throw Error("Use a real isolated supervisor directory.");
 // Resolve Windows short-name aliases before placing reserved profile files.
 profile=await fs.realpath(profile);
 const marker=path.join(profile,MARKER),lockPath=path.join(profile,LOCK);
 if(created)await fs.writeFile(marker,CONTENT,{flag:"wx"});
 else{
  const info=await fs.lstat(marker).catch(()=>null);
  if(!info?.isFile()||info.isSymbolicLink()||info.size!==Buffer.byteLength(CONTENT)||await fs.readFile(marker,"utf8")!==CONTENT)throw Error("Existing directory is not a reserved supervisor profile.");
 }
 const lock=await fs.open(lockPath,"wx").catch(()=>{throw Error("Supervisor profile already locked; review prior owner before recovery.");});
 let services,runtime,attempted=false,closing;
 const close=()=>closing??=(async()=>{
  let failure;
  try{await runtime?.close();}catch(e){failure=e;}
  try{if(attempted&&!services)throw Error("Service initialization uncertain.");await services?.close();}catch(e){failure??=e;}
  try{await lock.close();}catch(e){failure??=e;}
  if(failure)throw failure;
  await fs.unlink(lockPath);
 })();
 try{
  await lock.writeFile(String(process.pid));await lock.sync();attempted=true;
  services=await (createServices||require("../services").createServices)({userDataPath:profile,downloadPath,binPath,extensionPath,port:0,safeStorage,publishDownloadSnapshots:false,...serviceOptions});
  runtime=await (createRuntime||require("./owner-runtime").createOwnerRuntime)(services,{preview,compatibility,compatibilityDesktop:createCompatibilityDesktop?.(services)});
  return {services,runtime,close};
 }catch(e){await close().catch(()=>{});throw e;}
}
module.exports={startIsolatedOwner,MARKER,LOCK,CONTENT};
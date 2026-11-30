"use strict";
const fs=require("node:fs/promises"),path=require("node:path");
const {RemoteControlServer}=require("./RemoteControlServer");
async function startHeadless({profile,downloadPath,binPath,extensionPath,key,cert,token,port=0,lan=null,createServices}){
 if(![profile,downloadPath,binPath,extensionPath].every(x=>typeof x==="string"&&path.isAbsolute(x)))throw Error("Explicit absolute headless paths required.");
 if(typeof token!=="string"||!/^[A-Za-z0-9_-]{43,128}$/.test(token))throw Error("Explicit strong control token required.");
 // An isolated headless profile must not be shared with a running desktop.
 let created=false;
 try{await fs.mkdir(profile);created=true}catch(e){if(e.code!=="EEXIST")throw e}
 if((await fs.lstat(profile)).isSymbolicLink()||!(await fs.stat(profile)).isDirectory())throw Error("Use a dedicated real directory for the headless profile.");
 const marker=path.join(profile,"headless-profile-v1");
 if(created)await fs.writeFile(marker,"Downbound dedicated headless profile\n",{flag:"wx"});
 else if(await fs.readFile(marker,"utf8").catch(()=>null)!=="Downbound dedicated headless profile\n")throw Error("Existing folder is not a dedicated headless profile.");
 const lockPath=path.join(profile,"headless.lock");
 const lock=await fs.open(lockPath,"wx").catch(()=>{throw Error("The headless profile is already locked. Check the previous process before recovery.")});
 let services,control,closed=false;
 const close=async()=>{
  if(closed)return;closed=true;
  try{try{await control?.close()}finally{await services?.close()}}
  finally{await lock.close();await fs.rm(lockPath,{force:true})}
 };
 try{
  await lock.writeFile(String(process.pid));await lock.sync();
  services=await (createServices||require("../services").createServices)({userDataPath:profile,downloadPath,binPath,extensionPath,port:0,startTransfers:true});
  control=new RemoteControlServer({manager:services.manager,key,cert,token,port,lan});
  const address=await control.start();
  return {address,manager:services.manager,close};
 }catch(e){await close().catch(()=>{});throw e}
}
module.exports={startHeadless};

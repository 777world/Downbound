"use strict";
const path=require("node:path"),fs=require("node:fs/promises"),{spawnSync}=require("node:child_process"),{openSession}=require("./native-session"),r=require("./background-rendezvous");
async function connect(root,resources,{execPath=process.execPath,full=false,allowLaunch=true}={}){
 await r.validateRoot(root);const helper=r.helperPath(resources),entry=path.join(resources,"headless-launcher.js");
 let config,launched=false;
 const deadline=Date.now()+15000;
 while(!config){
  try{config=await r.read(root);break;}catch(e){if(e.code!=="ENOENT")throw e;}
  if(!allowLaunch)throw Error("No live background connection.");
  if(!launched){
   const locked=await fs.lstat(path.join(root,"owner","supervisor-owner.lock")).catch(e=>{if(e.code==="ENOENT")return null;throw e;});
   if(!locked){
    const p=spawnSync(helper,full?["launch-engine",execPath,root]:["launch",execPath,entry,root],{stdio:"ignore",windowsHide:true,timeout:5000});
    if(p.status!==0||p.error)throw Error("Native background launch failed.");
   }
   launched=true;
  }
  if(Date.now()>deadline)throw Error("Background owner unavailable; inspect its lock.");
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 const key=r.protect(helper,"unseal",root,Buffer.from(config.sealed,"base64"));
 try{if(key.length!==32)throw Error("Invalid owner key.");let failure;for(let i=0;i<3;i++){const session=openSession({...config,helper},key);try{await session.initialized;return session;}catch(e){failure=e;await session.close();if(i<2)await new Promise(resolve=>setTimeout(resolve,150));}}throw failure;}finally{key.fill(0);}
}
module.exports={connect};
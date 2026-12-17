"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{app}=require("electron"),{ensureProductionRoot}=require("./production-profile"),{connect}=require("./background-client"),r=require("./background-rendezvous");
const exists=async p=>{try{await fs.lstat(p);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}};
async function stop(root,resources){
 const lock=path.join(root,"owner","supervisor-owner.lock"),connection=path.join(root,r.NAME);
 if(!(await exists(connection))){const end=Date.now()+10000;while(await exists(lock)&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,200));if(await exists(lock))throw Error("Background ownership requires recovery.");return;}
 let session,config;const deadline=Date.now()+15000;
 while(!session){if(!(await exists(connection))){while(await exists(lock)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,200));if(await exists(lock))throw Error("Owner shutdown incomplete.");return;}
  try{config=await r.read(root);session=await connect(root,resources,{full:true,allowLaunch:false});}catch(e){if(Date.now()>=deadline)throw e;await new Promise(resolve=>setTimeout(resolve,250));}
 }
 try{await session.request("background.retire");}finally{await session.close();}
 const end=Date.now()+30000;
 while(await exists(lock)||await exists(connection)){if(Date.now()>end)throw Error("Owner shutdown incomplete.");await new Promise(resolve=>setTimeout(resolve,100));}
}
function start({root,args}){
 app.whenReady().then(async()=>{
  const resources=process.resourcesPath,profile=path.join(root,"owner"),binPath=path.join(resources,"bin"),extensionPath=path.join(resources,"extension");
  if(args.includes("--stop-background-owner")){await stop(root,resources);return;}
  if(args.includes("--unregister-browser-hosts")){
   await stop(root,resources);
   if(!(await exists(root)))return;
   await r.validateRoot(root);
   const {NativeMessagingHost}=require("../browser-integration/NativeMessagingHost");
   const native=new NativeMessagingHost({userDataPath:profile,appPath:process.execPath,isPackaged:true,binPath});
   const result=await native.unregisterAll();
   if(!result.removed)throw Error("Browser unregister failed.");
   await fs.rm(path.join(profile,"extensions"),{recursive:true,force:true,maxRetries:10,retryDelay:150});
   await fs.rm(path.join(profile,"browser-integration-state.json"),{force:true});
   await new (require("../settings/WindowsWakeSchedule").WindowsWakeSchedule)({executable:process.execPath}).remove();
   app.setLoginItemSettings({openAtLogin:false});return;
  }
  ensureProductionRoot(app.getPath("appData"));
  if(args.includes("--scheduled-downloads")){
   if(await exists(path.join(root,r.NAME)))return;
   const client=await connect(root,resources,{full:true});await client.close();return;
  }
  const report=await require("../browser-integration/BrowserIntegrationSetup").setupBrowserIntegration({userDataPath:profile,extensionPath,binPath,appPath:process.execPath,isPackaged:true,port:29615,version:app.getVersion()});
  if(!report.directReady)throw Error("Browser setup failed.");
 }).then(()=>app.exit(0),()=>app.exit(1));
}
module.exports={start,stop};
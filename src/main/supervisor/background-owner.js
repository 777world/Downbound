"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{spawn}=require("node:child_process"),{randomBytes}=require("node:crypto");
const {startIsolatedOwner}=require("./owner-startup"),{parseRequest,parseReply,validResult,bounded}=require("./protocol"),rendezvous=require("./background-rendezvous");
async function run(root,resources,options={}){
 await rendezvous.validateRoot(root);
 const connection=path.join(root,rendezvous.NAME),helper=rendezvous.helperPath(resources);
 if(await fs.lstat(connection).catch(e=>{if(e.code==="ENOENT")return null;throw e;}))throw Error("Existing connection requires review.");
 const startup=await startIsolatedOwner({profile:path.join(root,"owner"),downloadPath:path.join(root,"downloads"),binPath:path.join(resources,"bin"),extensionPath:path.join(resources,"extension"),compatibility:true,safeStorage:require("./native-vault").createNativeVault(helper,root),...options.startup});
 let broker,done,closing,idleMaintenance,published=false,ready=false,publishing=null,stopRequested=false,quitPrompt=false;
 const close=()=>closing??=(async()=>{
  await idleMaintenance?.close();
  // Retire rendezvous before releasing owner ownership. Never adopt stale state.
  await publishing?.catch(()=>{});if(published)await fs.unlink(connection);
  if(broker&&broker.exitCode===null){broker.stdin.write(rendezvous.frame(Buffer.from("Q")),()=>{});const timer=setTimeout(()=>broker.kill(),3000);try{await done;}finally{clearTimeout(timer);}}
  await done?.catch(()=>{});
  await startup.close();options.onClosed?.();
 })();
 try{
  const key=randomBytes(32),pipeName="downbound-test-"+randomBytes(16).toString("hex");
  let sealed;
  try{
   sealed=rendezvous.protect(helper,"seal",root,key).toString("base64");
   broker=spawn(helper,["tray",pipeName,process.execPath,path.join(resources,"supervisor-icon.ico"),root],{stdio:["pipe","pipe","ignore"],windowsHide:true});
   done=new Promise((resolve,reject)=>{broker.once("close",resolve);broker.once("error",reject);});done.catch(()=>{});
   broker.stdin.on("error",()=>{});const boot=rendezvous.frame(key);broker.stdin.write(boot,()=>boot.fill(0));
  }finally{key.fill(0);}
  const transfersActive=()=>[...startup.services.manager.items.values()].some(i=>["queued","connecting","downloading","retrying","processing","seeding","pending"].includes(i.status)||i.stage==="seeding");
  const busy=()=>startup.runtime.hasPending()||transfersActive();
  const userQuit=()=>{require("./explicit-quit").mark(root);startup.services.wsServer.explicitExit=true;};
 let buffer=Buffer.alloc(0);
  const fail=()=>{void close().then(()=>{process.exitCode=1;},()=>{process.exitCode=1;});};
  broker.stdout.on("data",chunk=>{
   try{
    buffer=Buffer.concat([buffer,chunk]);
    while(buffer.length>=4){
     const n=buffer.readUInt32LE(0);if(n<1||n>8192)throw Error("Invalid native frame.");
     if(buffer.length<n+4)break;
     const m=JSON.parse(buffer.subarray(4,n+4).toString("utf8"));buffer=buffer.subarray(n+4);
     if(!ready){if(m.ready!==true||m.pid!==broker.pid)throw Error("Invalid broker identity.");ready=true;
      publishing=(async()=>{const temp=connection+"."+randomBytes(8).toString("hex")+".tmp";await fs.writeFile(temp,JSON.stringify({pipeName,pipePid:broker.pid,ownerPid:process.pid,sealed}),{flag:"wx"});try{await fs.link(temp,connection);published=true;}finally{await fs.unlink(temp);}})();publishing.catch(fail);continue;}
     if(typeof m.event==="string"){
      if(m.event==="already-running"||m.event==="launched")startup.services.events.emit("event","owner:activate",null);
      if(m.event==="quit-request"&&!stopRequested&&!quitPrompt){
       quitPrompt=true;
       void (async()=>{
        try{
         const active=transfersActive();
         if(active&&!(await options.confirmQuit?.()))return;
         if(startup.runtime.hasPending()){await options.quitBlocked?.();return;}
         userQuit();
         stopRequested=true;
         await close();
        }catch(e){await options.quitBlocked?.();if(stopRequested)process.exitCode=1;}
        finally{quitPrompt=false;}
       })();
      }
      continue;
     }
     let reply,stop=false;
     try{
      if(!bounded(m))throw Error("Invalid frame");
      if(stopRequested)throw Object.assign(Error("Stopping"),{code:"UNAVAILABLE"});
      if(["background.stop","background.retire","background.quit"].includes(m.op)){
       // Private authenticated transport only. No renderer route.
       if(m.v!==1||!Number.isSafeInteger(m.id)||m.id<1||Object.keys(m).length!==4||!m.args||Object.keys(m.args).length!==0)throw Error("Invalid stop.");
       const active=m.op==="background.stop"?busy():startup.runtime.hasPending();
       if(!active&&m.op!=="background.stop")userQuit();
       reply=active?{v:1,id:m.id,ok:false,code:"BUSY"}:{v:1,id:m.id,ok:true,result:{stopping:true}};stop=!active;
      }else{
       const req=parseRequest(m),result=startup.runtime.handle(req);
       if(!validResult(req.op,result))throw Error("Invalid result.");
       reply={v:1,id:req.id,ok:true,result};parseReply(reply,req);
      }
     }catch(e){reply={v:1,id:m.id,ok:false,code:["INVALID_REQUEST","NOT_FOUND","BUSY","UNAVAILABLE"].includes(e.code)?e.code:"UNAVAILABLE"};}
     if(!bounded(reply)||!Number.isSafeInteger(reply.id))throw Error("Invalid reply.");
     broker.stdin.write(rendezvous.frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));
     if(stop){stopRequested=true;setTimeout(()=>void close().catch(()=>{process.exitCode=1;}),250);}
    }
   }catch{fail();}
  });
  done.then(async code=>{try{await publishing;const intentional=!!closing;if(!intentional)await close();if(code!==0&&!intentional)process.exitCode=1;}catch{process.exitCode=1;}},fail);
  process.once("SIGTERM",()=>void close().catch(()=>{process.exitCode=1;}));
  idleMaintenance=require("./owner-idle").startOwnerIdleMaintenance({
   canIdle:()=>!closing&&!stopRequested&&!busy(),
   release:()=>startup.services.releaseIdleResources()
  });
  return{close,show(){if(!closing&&ready){startup.services.events.emit("event","owner:activate",null);broker.stdin.write(rendezvous.frame(Buffer.from("S")));}}};
 }catch(e){await close().catch(()=>{});throw e;}
}
module.exports={run};
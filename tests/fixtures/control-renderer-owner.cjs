"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto");
const {createServices}=require("../../src/main/services"),{createReadModel}=require("../../src/main/supervisor/read-model"),{parseRequest,validResult}=require("../../src/main/supervisor/protocol"),{createProvider}=require("./dpapi-provider.cjs");
function frame(value){const b=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
let lifecycle,services,broker,brokerDone,interval,closing,control;
function close(){return closing??=(async()=>{clearInterval(interval);await lifecycle?.close();if(broker&&broker.exitCode===null)broker.kill();await brokerDone?.catch(()=>{});await control?.close();await services?.close();})();}
function finish(code){close().then(()=>{process.exitCode=code;if(process.connected)process.disconnect();},()=>{process.exitCode=1;if(process.connected)process.disconnect();});}
process.once("disconnect",()=>{void close();});
process.on("message",m=>{if(m?.type==="stop")finish(0);else if(lifecycle&&["show","quit"].includes(m?.type)){try{lifecycle[m.type]();}catch{finish(1);}}});
(async()=>{
 if(!process.connected)throw Error("Inherited test IPC required");
 const [root,url,dotnet,pipeDll,vaultDll,nativeExe,electronExe]=process.argv.slice(2);
 const clientRoot=path.join(root,"client");
 services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:process.env.QA_SUPERVISOR_SNAPSHOTS!=="off"});
 const id=await services.manager.addDownload({url,startImmediately:false,filename:"resume-fixture.bin"});
 const libraryMode=process.env.QA_LIBRARY_RENDERER==="1";
 const secondId=await services.manager.addDownload({url:url+"?fixture=second",filename:"cancel-fixture.bin",startImmediately:false});
 control=require("../../src/main/supervisor/control").createControl(services.manager,{pauseUndo:require("../../src/main/engine/pause-undo").createPauseUndo(services.manager,{event:"activity"})});
 const ids=secondId?[id,secondId]:[id];
 const read=createReadModel(services.manager),key=randomBytes(32),pipeName="downbound-test-"+randomBytes(16).toString("hex");
 const protection={dotnet,dll:vaultDll,binding:randomUUID()};
 const provider=createProvider(protection);
 const sealed=await provider.encryptStringAsync(key.toString("base64url"));
 await fs.writeFile(path.join(clientRoot,"connection.sealed"),sealed,{flag:"wx"});
 broker=spawn(nativeExe,["tray",pipeName,electronExe,path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 brokerDone=new Promise((resolve,reject)=>{broker.once("error",reject);broker.once("close",resolve);});brokerDone.catch(()=>{});
 broker.stderr.resume();broker.stdin.on("error",()=>{});
 lifecycle=require("./forked-renderer-lifecycle.cjs").createRendererLifecycle({broker,electron:electronExe,script:path.resolve("tests/fixtures/control-renderer-client.cjs"),root:clientRoot,hasActiveTransfers:()=>services.manager.hasActiveTransfers(),approveQuit:()=>broker.stdin.write(frame(Buffer.from("Q"))),report:message=>{if(process.connected)process.send(message);}});
 broker.stdin.write(frame(key));key.fill(0);
 let pending=Buffer.alloc(0),ready=false,queries=0;
 broker.stdout.on("data",chunk=>{
  pending=Buffer.concat([pending,chunk]);
  while(pending.length>=4){
   const length=pending.readUInt32LE(0);if(length<1||length>8192){finish(1);return;}
   if(pending.length<length+4)break;
   const message=JSON.parse(pending.subarray(4,length+4).toString("utf8"));pending=pending.subarray(length+4);
   if(message.ready===true&&!ready){
    ready=true;
    const config={dotnet,pipeDll,pipeName,pipePid:message.pid,ownerPid:process.pid,transferId:id,transferIds:ids,protection};
    fs.writeFile(path.join(clientRoot,"connection.json"),JSON.stringify(config),{flag:"wx"}).then(()=>process.send({type:"ready",id,ids,pipePid:message.pid,ownerPid:process.pid}),()=>finish(1));continue;
   }
   if(typeof message.event==="string"){lifecycle.nativeEvent(message);continue;}
   let reply;
   try{const req=parseRequest(message),result=req.op.startsWith("control.")?control.handle(req):read(req);if(!validResult(req.op,result))throw Error("Invalid result");reply={v:1,id:req.id,ok:true,result};queries++;}
   catch(error){reply={v:1,id:message.id,ok:false,code:["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(error.code)?error.code:"UNAVAILABLE"};}
   broker.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));
   process.send({type:"query",count:queries});
  }
 });
 brokerDone.then(code=>{if(code!==0&&!closing)finish(1);else if(!closing)process.send({type:"broker-exit",code});},()=>finish(1));
 interval=setInterval(()=>{
  const items=ids.map(id=>services.manager.requireItem(id)),item=items[0];
  if(items.every(x=>["completed","failed","cancelled"].includes(x.status))){clearInterval(interval);process.send({type:"terminal",status:item.status,bytes:item.downloadedSize,items:items.map(x=>({id:x.id,status:x.status,bytes:x.downloadedSize,filename:x.filename}))});}
 },50);
})().catch(()=>finish(1));

"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto");
const {createServices}=require("../../src/main/services"),{createReadModel}=require("../../src/main/supervisor/read-model"),{parseRequest,validResult}=require("../../src/main/supervisor/protocol"),{createProvider}=require("./dpapi-provider.cjs");
function frame(value){const b=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
let services,broker,brokerDone,interval,closing;
function close(){return closing??=(async()=>{clearInterval(interval);if(broker&&broker.exitCode===null)broker.kill();await brokerDone?.catch(()=>{});await services?.close();})();}
function finish(code){close().then(()=>{process.exitCode=code;if(process.connected)process.disconnect();},()=>{process.exitCode=1;if(process.connected)process.disconnect();});}
process.once("disconnect",()=>{void close();});
process.on("message",m=>{if(m?.type==="stop")finish(0);});
(async()=>{
 if(!process.connected)throw Error("Inherited test IPC required");
 const [root,url,dotnet,pipeDll,vaultDll]=process.argv.slice(2);
 const clientRoot=path.join(root,"client");
 services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0});
 const id=await services.manager.addDownload({url,startImmediately:true});
 const read=createReadModel(services.manager),key=randomBytes(32),pipeName="downbound-test-"+randomBytes(16).toString("hex");
 const protection={dotnet,dll:vaultDll,binding:randomUUID()};
 const provider=createProvider(protection);
 const sealed=await provider.encryptStringAsync(key.toString("base64url"));
 await fs.writeFile(path.join(clientRoot,"connection.sealed"),sealed,{flag:"wx"});
 broker=spawn(dotnet,[pipeDll,"server",pipeName,"2"],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 brokerDone=new Promise((resolve,reject)=>{broker.once("error",reject);broker.once("close",resolve);});brokerDone.catch(()=>{});
 broker.stderr.resume();broker.stdin.on("error",()=>{});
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
    const config={dotnet,pipeDll,pipeName,pipePid:message.pid,ownerPid:process.pid,transferId:id,protection};
    fs.writeFile(path.join(clientRoot,"connection.json"),JSON.stringify(config),{flag:"wx"}).then(()=>process.send({type:"ready",id,pipePid:message.pid,ownerPid:process.pid}),()=>finish(1));continue;
   }
   let reply;
   try{const req=parseRequest(message),result=read(req);if(!validResult(req.op,result))throw Error("Invalid result");reply={v:1,id:req.id,ok:true,result};queries++;}
   catch(error){reply={v:1,id:message.id,ok:false,code:error.code==="INVALID_REQUEST"?"INVALID_REQUEST":"UNAVAILABLE"};}
   broker.stdin.write(frame(reply));
   process.send({type:"query",count:queries});
  }
 });
 brokerDone.then(code=>{if(code!==0&&!closing)finish(1);else if(!closing)process.send({type:"broker-exit",code});},()=>finish(1));
 interval=setInterval(()=>{
  const item=services.manager.requireItem(id);
  if(["completed","failed"].includes(item.status)){clearInterval(interval);process.send({type:"terminal",status:item.status,bytes:item.downloadedSize});}
 },50);
})().catch(()=>finish(1));

"use strict";
const {randomUUID,createHash}=require("node:crypto"),path=require("node:path"),{SupervisorError}=require("./protocol"),w=require("./queues-wire"),{createLibrary}=require("./library"),{QUEUE_SETTINGS_DEFAULTS}=require("../database/download-queues-repo"),{project}=require("./unified-library");
function queueRow(q){
 const settings=Object.fromEntries(w.settingsKeys.map(k=>[k,q.settings?.[k]??QUEUE_SETTINGS_DEFAULTS[k]??false]));
 return{id:q.id,name:q.name,paused:q.paused,settings,createdAt:q.createdAt,updatedAt:q.updatedAt};
}
function createQueuesControl(service,{now=Date.now}={}){
 const epoch=randomUUID(),ledger=new Map(),destinations=new Map();let active=null,closing=false;
 const fail=code=>{throw new SupervisorError(code);};
 const library=createLibrary({ErrorType:SupervisorError,readRows:()=>{const rows=service.list().map(queueRow);if(rows.length>100||!rows.every(w.row))fail("UNAVAILABLE");return rows;}});
 const receipt=e=>({epoch,commandId:e.commandId,action:e.action,state:e.state,value:e.value});
 function handle({op,args,id}){
  if(!w.validRequest(op,args))fail("INVALID_REQUEST");
  if(op==="queues.info")return{epoch};
  if(["queues.open","queues.page","queues.close"].includes(op)){if(closing)fail("UNAVAILABLE");return library({id,op:op.replace("queues.","library."),args});}
  if(args.epoch!==epoch)fail("NOT_FOUND");
  const prior=ledger.get(args.commandId);
  if(op==="queues.status"){if(!prior)fail("NOT_FOUND");return receipt(prior);}
  const fingerprint=createHash("sha256").update(JSON.stringify(args)).digest("hex");
  if(prior){if(prior.fingerprint!==fingerprint)fail("INVALID_REQUEST");return receipt(prior);}
  if(closing||active||ledger.size>=1024)fail("BUSY");
  const queue=args.action==="create"?null:service.list().find(q=>q.id===args.id);if(args.action!=="create"&&!queue)fail("NOT_FOUND");if(args.action==="start-next"&&queue.paused)fail("INVALID_REQUEST");
  const items=service.manager.items;
  const canTouch=i=>!!project(i,service.manager);
  const check=()=>args.action==="move"?args.downloadIds.every(id=>canTouch(items.get(id))&&!["connecting","downloading","processing","seeding"].includes(items.get(id).status)):["pause","resume","delete","update","start-next"].includes(args.action)?[...items.values()].filter(i=>(i.queueId||"default")===args.id).every(canTouch):true;
  if(!check())fail("INVALID_REQUEST");
  let resolved=null,tokens=[];
  if(args.destination){
   tokens=[args.destination.root,...Object.values(args.destination.rules)];
   const paths=tokens.map(id=>destinations.get(id));if(paths.some(d=>!d||d.expires<=now()||d.queueId!==args.id))fail("NOT_FOUND");
   resolved={defaultDownloadPath:paths[0].path,destinationRules:Object.fromEntries(Object.keys(args.destination.rules).map((k,i)=>[k,paths[i+1].path]))};
   if(args.id==="default")fail("INVALID_REQUEST");
  }
  const e={commandId:args.commandId,fingerprint,action:args.action,state:"pending",value:null};ledger.set(e.commandId,e);
  for(const token of tokens)destinations.delete(token);
  active=Promise.resolve().then(async()=>{
   if(!check()){e.state="rejected";return;}
   try{
    const id=args.id;
    if(e.action==="create")e.value=queueRow(await service.create(args.name));
    else if(e.action==="rename")e.value=queueRow(await service.rename(id,args.name));
    else if(e.action==="update")e.value=queueRow(await service.updateSettings(id,{...args.settings,...resolved}));
    else if(e.action==="move")e.value=await service.moveDownloads(args.downloadIds,id);
    else if(e.action==="delete")e.value=await service.delete(id);
    else if(e.action==="pause")e.value=await service.pause(id);
    else if(e.action==="resume")e.value=await service.resume(id);
    else e.value=await service.startNext(id);
    e.state="applied";if(!w.validResult("queues.submit",receipt(e)))throw Error("Invalid queue result");
   }catch{e.state="uncertain";e.value=null;}
  }).finally(()=>{active=null;});
  return receipt(e);
 }
 return{handle,approveDestination(queueId,folder){
  if(closing||queueId==="default"||!service.list().some(q=>q.id===queueId)||typeof folder!=="string"||!path.isAbsolute(folder)||folder.includes("\0"))throw Error("Invalid approved destination.");
  for(const [id,d] of destinations)if(d.expires<=now())destinations.delete(id);
  if(destinations.size>=32)fail("BUSY");
  const id=randomUUID();destinations.set(id,{queueId,path:folder,expires:now()+600000});return id;
 },async close(){closing=true;await active;ledger.clear();destinations.clear();}};
}
module.exports={createQueuesControl,queueRow};
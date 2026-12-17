"use strict";
const {randomUUID}=require("node:crypto"),{readLibrary}=require("./library"),w=require("./queues-wire");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function createDesktopQueues({request,epoch,resolveDestination=null,now=Date.now,wait=sleep}){
 let tail=Promise.resolve(),closed=false;
 const serial=fn=>{const task=tail.then(()=>{if(closed)throw Error("Queue client closed.");return fn();});tail=task.catch(()=>{});return task;};
 const list=()=>serial(()=>readLibrary((op,args)=>request(op.replace("library.","queues."),args)));
 const uncertain=()=>Error("Queue operation outcome uncertain. Refresh queues before retrying.");
 async function submit(action,payload){
  const args={epoch,commandId:randomUUID(),action,...payload};
  if(!w.validRequest("queues.submit",args))throw Error("Invalid queue options.");
  let r;const status={epoch,commandId:args.commandId},deadline=now()+45000;
  try{r=await request("queues.submit",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))throw Error("Queue operation unavailable.");}
  while(!r||r.state==="pending"){
   if(now()>=deadline)throw uncertain();
   try{r=await request("queues.status",status);}catch(e){if(e.code==="NOT_FOUND")throw uncertain();}
   if(!r||r.state==="pending")await wait(100);
  }
  if(r.state==="rejected")throw Error("Queue operation no longer available.");
  if(r.state!=="applied"||r.epoch!==epoch||r.commandId!==args.commandId||r.action!==action)throw uncertain();
  return r.value;
 }
 return{list,create:({name})=>serial(()=>submit("create",{name})),rename:({id,name})=>serial(()=>submit("rename",{id,name})),update:({id,settings})=>serial(async()=>{
  const {defaultDownloadPath,destinationRules,...changes}=settings;
  let destination;
  if(defaultDownloadPath!==undefined||destinationRules!==undefined){
   if(!resolveDestination)throw Error("Choose an approved queue destination.");
   destination=await resolveDestination(id,{defaultDownloadPath,destinationRules});
   if(!destination)throw Error("Choose an approved queue destination.");
  }
  return submit("update",{id,settings:changes,...(destination?{destination}:{})});
 }),delete:id=>serial(()=>submit("delete",{id})),move:({downloadIds,queueId})=>serial(()=>submit("move",{id:queueId,downloadIds})),pause:id=>serial(()=>submit("pause",{id})),resume:id=>serial(()=>submit("resume",{id})),startNext:id=>serial(()=>submit("start-next",{id})),async close(){closed=true;await tail;}};
}
module.exports={createDesktopQueues};
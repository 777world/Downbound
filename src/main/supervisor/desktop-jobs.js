"use strict";
const {randomUUID}=require("node:crypto");
const {validAdd,MAX_BATCH}=require("./protocol");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const unavailable=()=>new Error("Operation could not be confirmed. Refresh the library before trying again.");
function createDesktopJobs({request,epoch,refresh,autoStart=true,now=Date.now,wait=sleep,deadlineMs=12000}){
 let active=false;
 async function submit(kind,payload){
  if(active)throw Error("Another library operation is running.");
  active=true;const commandId=randomUUID(),args={epoch,commandId,...payload};
  let receipt;
  try{
   const deadline=now()+deadlineMs;
   try{receipt=await request("control."+kind,args);}catch(error){
    if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(error.code))throw Error("Operation unavailable.");
   }
   while(!receipt||receipt.state==="pending"){
    if(now()>=deadline)throw unavailable();
    try{receipt=await request("control.job-status",{epoch,commandId});}catch(error){if(error.code==="NOT_FOUND")throw unavailable();}
    if(!receipt||receipt.state==="pending")await wait(100);
   }
   if(receipt.epoch!==epoch||receipt.commandId!==commandId||receipt.kind!==kind||receipt.state!=="applied")throw unavailable();
   return kind==="add"?receipt.result.id:receipt.result;
  }finally{try{await refresh();}catch{throw unavailable();}finally{active=false;}}
 }
 return{
  add(options){
   const permitted=new Set(["url","filename","startImmediately","queueId","headers","browserTransferId","browserSource"]);
   if(!options||typeof options!=="object"||Array.isArray(options)||Object.keys(options).some(k=>!permitted.has(k))||(options.queueId!==undefined&&!require("./queue-selection").validQueueId(options.queueId))||["headers","browserTransferId","browserSource"].some(k=>options[k]!==undefined))throw Error("Unsupported download options in the experimental supervisor.");
   const input={url:options.url,filename:options.filename??"",startImmediately:options.startImmediately??autoStart,...require("./queue-selection").queueOption(options.queueId)};
   if(!validAdd(input))throw Error("Only direct HTTP/HTTPS downloads with valid file names are supported.");
   return submit("add",{input});
  },
  bulk(action,options){
   if(!options||typeof options!=="object"||Object.keys(options).some(k=>!["ids","kind"].includes(k))||options.kind!=="all"||!Array.isArray(options.ids)||options.ids.length>MAX_BATCH||!options.ids.every(id=>typeof id==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))||new Set(options.ids).size!==options.ids.length||!["pause","resume"].includes(action))throw Error("Select at most 64 ordinary downloads.");
   return submit("bulk",{action,ids:options.ids.slice()});
  }
 };
}
module.exports={createDesktopJobs};

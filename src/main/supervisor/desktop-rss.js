"use strict";
const {randomUUID}=require("node:crypto"),w=require("./rss-wire"),{readLibrary}=require("./library");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function createDesktopRss({request,epoch,now=Date.now,wait=sleep}){
 let tail=Promise.resolve(),closed=false;
 const serial=fn=>{const task=tail.then(()=>{if(closed)throw Error("RSS client closed.");return fn();});tail=task.catch(()=>{});return task;};
 const uncertain=()=>Error("RSS operation could not be confirmed. Review subscriptions before retrying.");
 const list=()=>serial(()=>readLibrary((op,args)=>request(op.replace("library.","rss."),args)));
 function submit(action,payload){return serial(async()=>{
  const args={epoch,commandId:randomUUID(),action,...payload};
  if(!w.validRequest("rss.submit",args))throw Error("Invalid RSS options.");
  const status={epoch,commandId:args.commandId},deadline=now()+45000;let r;
  try{r=await request("rss.submit",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))throw Error("RSS operation unavailable.");}
  while(!r||r.state==="pending"){
   if(now()>=deadline)throw uncertain();
   try{r=await request("rss.status",status);}catch(e){if(e.code==="NOT_FOUND")throw uncertain();}
   if(!r||r.state==="pending")await wait(100);
  }
  if(r.state!=="applied"||r.epoch!==epoch||r.commandId!==args.commandId||r.action!==action)throw uncertain();
  if(action!=="preview")return r.value;
  const rows=[],seen=new Set();
  try{for(let offset=0;offset<r.value;){
   if(now()>=deadline)throw uncertain();
   const p=await request("rss.preview-page",{...status,offset});
   if(p.total!==r.value||p.offset!==offset||p.next<=offset||p.next!==offset+p.rows.length||p.next>r.value)throw Error("Inconsistent RSS preview.");
   for(const row of p.rows){if(seen.has(row.key))throw Error("Duplicate preview entry.");seen.add(row.key);rows.push(row);}offset=p.next;
  }return rows;}finally{try{await request("rss.preview-release",status);}catch{}}
 });}
 return{list,add:config=>submit("add",{config}),enable:(id,enabled)=>submit("enable",{id,enabled}),remove:id=>submit("remove",{id}),preview:id=>submit("preview",{id}),poll:id=>submit("poll",{id}),async close(){closed=true;await tail;}};
}
module.exports={createDesktopRss};
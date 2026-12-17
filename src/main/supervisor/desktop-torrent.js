"use strict";
const {randomUUID}=require("node:crypto");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function createDesktopTorrent({request,epoch,refresh=async()=>{},now=Date.now,wait=sleep}){
 let tail=Promise.resolve();const active=new Set();
 const send=(op,args)=>{const task=tail.then(()=>request(op,args));tail=task.then(()=>undefined,()=>undefined);return task;};
 async function get(id){const {epoch:_,...row}=await send("torrent.get",{epoch,id});return row;}
 async function pieces(id){
  const args={epoch,id,queryId:randomUUID()},deadline=now()+4000;
  try{let r=await send("torrent.pieces",args);while(r.state==="pending"){if(now()>=deadline)return null;await wait(80);r=await send("torrent.pieces",args);}return r.map;}catch{return null;}
 }
 async function action(id,action){
  if(active.has(id))return false;active.add(id);
  try{
   const row=await get(id),args={epoch,id,commandId:randomUUID(),action,expected:row.status},deadline=now()+12000;let receipt;
   try{receipt=await send("torrent.submit",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))return false;}
   while(!receipt||receipt.state==="pending"){
    if(now()>=deadline)throw Error("Torrent action outcome uncertain. Refresh before retrying.");
    try{receipt=await send("torrent.status",{epoch,commandId:args.commandId});}catch(e){if(e.code==="NOT_FOUND")throw Error("Torrent action outcome uncertain. Refresh before retrying.");}
    if(!receipt||receipt.state==="pending")await wait(100);
   }
   if(receipt.id!==id||receipt.action!==action||receipt.state==="uncertain")throw Error("Torrent action outcome uncertain. Refresh before retrying.");
   return receipt.state==="applied";
  }finally{active.delete(id);await refresh(id);}
 }
 return {get,pieces,pause:id=>action(id,"pause"),resume:id=>action(id,"resume"),cancel:id=>action(id,"cancel"),finishSeeding:id=>action(id,"finish-seeding")};
}
module.exports={createDesktopTorrent};
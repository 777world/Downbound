"use strict";
const {randomUUID}=require("node:crypto");
// Short-lived capabilities. Never resurrect removed files or reverse cancellation.
function createPauseUndo(manager,{now=Date.now,ttl=12000,event="changed"}={}){
 const entries=new Map();
 function prune(){
  for(const [token,e] of entries)if(e.expires<=now()||manager.items.get(e.id)!==e.item||e.item.status!=="paused"||e.item.updatedAt!==e.updatedAt||e.item.pausedByQueue!==e.pausedByQueue)entries.delete(token);
 }
 manager.on(event,prune);
 return {
  async pause(id){
   prune();
   const result=await manager.pause(id);
   const item=manager.items.get(id);
   if(result!==true||!item||item.status!=="paused")return {paused:result===true,token:null};
   for(const [token,e] of entries)if(e.id===id)entries.delete(token);
   while(entries.size>=32)entries.delete(entries.keys().next().value);
   const token=randomUUID();
   entries.set(token,{id,item,updatedAt:item.updatedAt,pausedByQueue:item.pausedByQueue,expires:now()+ttl});
   return {paused:true,token};
  },
  dispose(){manager.off?.(event,prune);entries.clear();},
  undo(token){
   prune();
   if(typeof token!=="string"||!entries.has(token))return false;
   const e=entries.get(token);entries.delete(token);
   return manager.resume(e.id);
  }
 };
}
module.exports={createPauseUndo};

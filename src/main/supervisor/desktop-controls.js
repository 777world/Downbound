"use strict";
const {randomUUID}=require("node:crypto");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function createDesktopControls({request,refresh,epoch,now=Date.now,deadlineMs=8000,wait=sleep}){
 const tokens=new Map(),active=new Set();
 let closed=false,tail=Promise.resolve();
 const unavailable=()=>new Error("Transfer state could not be confirmed. Refresh before trying again.");
 function serial(fn){const result=tail.then(fn);tail=result.then(()=>undefined,()=>undefined);return result;}
 async function action(id,kind,token){
  if(closed||active.has(id))return false;
  active.add(id);
  try{return await serial(async()=>{
   if(closed)return false;
   let receipt,submitted=false;
   try{
    const row=await request("transfers.get",{id});
    const expected=row.status;
    const args={epoch,commandId:randomUUID(),id,action:kind,expected,...(kind==="undo"?{undoToken:token}:{})};
    const expires=now()+deadlineMs;
    submitted=true;
    try{receipt=await request("control.submit",args);}
    catch(error){
     if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(error.code))return false;
     // Never retry a mutation blindly. Query the original receipt.
    }
    while(!receipt||receipt.state==="pending"){
     if(now()>=expires)throw unavailable();
     try{receipt=await request("control.status",{epoch,commandId:args.commandId});}
     catch(error){if(error.code==="NOT_FOUND")throw unavailable();if(now()>=expires)throw unavailable();}
     if(!receipt||receipt.state==="pending")await wait(100);
    }
    if(receipt.id!==id||receipt.action!==kind||receipt.commandId!==args.commandId||receipt.epoch!==epoch)throw unavailable();
    if(receipt.state==="uncertain")throw unavailable();
    if(receipt.state!=="applied")return false;
    for(const [old,e] of tokens)if(e.id===id||e.expires<=now())tokens.delete(old);
    if(kind==="pause"){
     if(receipt.undoToken)tokens.set(receipt.undoToken,{id,expires:now()+12000});
     return {paused:true,token:receipt.undoToken||null};
    }
    return true;
   }finally{
    // Reconcile with authoritative state even after rejection or ambiguous reply.
    try{await refresh(id);}catch{if(submitted)throw unavailable();}
   }
  });}finally{active.delete(id);}
 }
 return {
  pause:id=>action(id,"pause"),
  resume:id=>action(id,"resume"),
  cancel:id=>action(id,"cancel"),
  undo:token=>{const entry=tokens.get(token);if(!entry||entry.expires<=now())return Promise.resolve(false);tokens.delete(token);return action(entry.id,"undo",token);},
  close(){closed=true;tokens.clear();return tail;}
 };
}
module.exports={createDesktopControls};

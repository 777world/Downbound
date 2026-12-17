"use strict";
const {randomUUID}=require("node:crypto"),w=require("./transfer-actions-wire");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function createDesktopTransferActions({request,epoch,refresh=async()=>{},now=Date.now,wait=sleep}){
 let tail=Promise.resolve(),closed=false;const tokens=new Map();
 const serial=fn=>{const task=tail.then(()=>{if(closed)throw Error("Transfer client closed.");return fn();});tail=task.catch(()=>{});return task;};
 const uncertain=()=>Error("Transfer outcome uncertain. Refresh before retrying.");
 async function submit(action,payload){
  const args={epoch,commandId:randomUUID(),action,...payload};
  if(!w.validRequest("actions.submit",args))throw Error("Invalid transfer action.");
  let r;const status={epoch,commandId:args.commandId},deadline=now()+30000;
  try{r=await request("actions.submit",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))return false;}
  while(!r||r.state==="pending"){
   if(now()>=deadline)throw uncertain();
   try{r=await request("actions.status",status);}catch(e){if(e.code==="NOT_FOUND")throw uncertain();}
   if(!r||r.state==="pending")await wait(100);
  }
  if(!w.validResult("actions.status",r)||!w.matches("actions.submit",r,args)||r.state==="uncertain")throw uncertain();
  return r.state==="applied"?r.value:false;
 }
 async function one(id,action,undoToken){
  try{
   const row=await request("unified.get",{id}),r=await submit(action,{id,expected:row.status,...(undoToken?{undoToken}:{})});
   if(r){for(const [token,e] of tokens)if(e.id===id||e.expires<=now())tokens.delete(token);if(action==="pause"&&r.token)tokens.set(r.token,{id,expires:now()+12000});}
   return action==="pause"?(r||{paused:false,token:null}):r;
  }finally{await refresh();}
 }
 const act=(id,action)=>serial(()=>one(id,action));
 const bulk=(action,ids)=>serial(async()=>{
  if(!Array.isArray(ids)||!ids.length||ids.length>64||new Set(ids).size!==ids.length)throw Error("Invalid transfer selection.");
  try{
   const targets=[];for(const id of ids){const r=await request("unified.get",{id});targets.push({id,expected:r.status});}
   const r=await submit(action,{targets});
   if(!r) return{count:0,total:ids.length,failed:ids.length};
   for(const [token,e] of tokens)if(ids.includes(e.id))tokens.delete(token);
   return r;
  }finally{await refresh();}
 });
 return{pause:id=>act(id,"pause"),resume:id=>act(id,"resume"),retry:id=>act(id,"retry"),cancel:id=>act(id,"cancel"),finishSeeding:id=>act(id,"finish-seeding"),pauseMany:ids=>bulk("pause-many",ids),resumeMany:ids=>bulk("resume-many",ids),undo:token=>serial(async()=>{const e=tokens.get(token);tokens.delete(token);return e&&e.expires>now()?one(e.id,"undo",token):false;}),async close(){closed=true;tokens.clear();await tail;}};
}
module.exports={createDesktopTransferActions};
"use strict";
const {randomUUID,createHash}=require("node:crypto"),{SupervisorError}=require("./protocol"),w=require("./transfer-actions-wire"),{project}=require("./unified-library"),{isSensitiveHeader}=require("../utils/sensitive-headers"),{createPauseUndo}=require("../engine/pause-undo");
const allowed={pause:new Set(["connecting","downloading","queued","retrying","processing"]),resume:new Set(["paused"]),retry:new Set(["failed","cancelled"]),cancel:new Set(["connecting","downloading","queued","retrying","paused","failed","processing"]),undo:new Set(["paused"]),"finish-seeding":new Set(["processing","seeding","downloading"])};
function eligible(i,manager){
 if(!project(i,manager)||Object.keys(i.headers||{}).some(isSensitiveHeader)||i.pendingBrowserReconciliation||i.awaitingBrowserConfirmation)return false;
 if(i.kind==="file")return require("./browser-transfer-policy").isBrowser(i)?require("./browser-transfer-policy").eligibleBrowser(i,manager):require("./control").eligible(i);
 if(i.kind==="media")return !!require("./media-wire").publicWatch(i.url)&&!i.media?.live;
 return require("./torrent-control").eligible(i);
}
function permitted(i,action,expected,manager){
 if(!eligible(i,manager)||i.status!==expected||!allowed[action]?.has(expected))return false;
 if(action==="finish-seeding")return i.kind==="torrent"&&i.stage==="seeding";
 if(i.stage==="seeding"||i.status==="seeding")return false;
 // Processing may be noninterruptible (merging/publishing); defer actual engine decision.
 if(i.status==="processing"&&i.kind!=="media")return false;
 return true;
}
function createTransferActions(manager,{pauseUndo=createPauseUndo(manager)}={}){
 const epoch=randomUUID(),ledger=new Map();let active=null,closing=false;
 const fail=code=>{throw new SupervisorError(code);};
 const receipt=e=>({epoch,commandId:e.commandId,action:e.action,state:e.state,value:e.value,...(e.id?{id:e.id}:{})});
 function handle({op,args}){
  if(!w.validRequest(op,args))fail("INVALID_REQUEST");
  if(op==="actions.info")return{epoch};
  if(args.epoch!==epoch)fail("NOT_FOUND");
  const old=ledger.get(args.commandId);
  if(op==="actions.status"){if(!old)fail("NOT_FOUND");return receipt(old);}
  const fingerprint=createHash("sha256").update(JSON.stringify(args)).digest("hex");
  if(old){if(old.fingerprint!==fingerprint)fail("INVALID_REQUEST");return receipt(old);}
  if(closing||active||ledger.size>=1024)fail("BUSY");
  const many=args.action.endsWith("-many"),action=many?args.action.slice(0,-5):args.action;
  const targets=(many?args.targets:[{id:args.id,expected:args.expected}]).map(t=>({...t,item:manager.items.get(t.id)}));
  const valid=t=>manager.items.get(t.id)===t.item&&permitted(t.item,action,t.expected,manager);
  if(!targets.every(t=>eligible(t.item,manager)))fail("NOT_FOUND");
  if(!targets.every(valid))fail("INVALID_REQUEST");
  if(action==="undo"&&![...ledger.values()].some(e=>e.id===args.id&&e.action==="pause"&&e.state==="applied"&&e.value?.token===args.undoToken))fail("NOT_FOUND");
  if(action==="finish-seeding"&&!manager.running.get(args.id)?.finishSeeding)fail("INVALID_REQUEST");
  const entry={commandId:args.commandId,action:args.action,id:many?null:args.id,fingerprint,state:"pending",value:null};ledger.set(entry.commandId,entry);
  active=Promise.resolve().then(async()=>{
   if(!targets.every(valid)){entry.state="rejected";return;}
   try{
    if(many){
     const result=await manager[action==="pause"?"pauseAll":"resumeAll"]({ids:targets.map(t=>t.id),kind:"all"});
     if(!result||!Number.isSafeInteger(result.count)||result.count<0||result.count>targets.length)throw Error("Unconfirmed batch");
     entry.value={count:result.count,total:targets.length,failed:targets.length-result.count};entry.state="applied";
    }else{
     let result;
     if(action==="pause"){const r=await pauseUndo.pause(args.id);result=r.paused;if(result===true&&manager.items.get(args.id)?.status==="paused")entry.value={paused:true,token:r.token||null};}
     else if(action==="undo")result=await pauseUndo.undo(args.undoToken);
     else if(action==="finish-seeding")result=await manager.running.get(args.id)?.finishSeeding?.();
     else result=await manager[action](args.id);
     if(result===false){entry.state="rejected";return;}
     const status=manager.items.get(args.id)?.status;
     const confirmed=action==="finish-seeding"?result===true||status==="completed":result===true&&(action==="pause"?status==="paused"&&!!entry.value:action==="cancel"?status==="cancelled":true);
     if(!confirmed)throw Error("Unconfirmed transfer");
     if(action!=="pause")entry.value=true;entry.state="applied";
    }
    if(!w.validResult("actions.submit",receipt(entry)))throw Error("Invalid receipt");
   }catch{entry.state="uncertain";entry.value=null;}
  }).finally(()=>{active=null;});
  return receipt(entry);
 }
 return{handle,async close(){closing=true;await active;pauseUndo.dispose();}};
}
module.exports={createTransferActions,eligible,permitted};
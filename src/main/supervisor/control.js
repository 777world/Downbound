"use strict";
const {randomUUID}=require("node:crypto");
const {SupervisorError,CONTROL_ACTIONS,MAX_PENDING,MAX_BATCH,validAdd}=require("./protocol");
const MAX_COMMANDS=1024;
const transitions={
 pause:new Set(["connecting","downloading","queued","retrying"]),
 resume:new Set(["paused"]),
 undo:new Set(["paused"]),
 cancel:new Set(["connecting","downloading","queued","retrying","paused","failed"])
};
function eligible(item){
 if(!item||item.kind!=="file"||item.privateSession||item.sessionRequired||item.sessionHeaders||item.networkPolicy||item.playbackUrl||item.playbackRequired||item.browserPayloadPath||item.browserTransferId||item.browserSource||item.returnedToBrowser)return false;
 try{const url=new URL(item.url);return ["http:","https:"].includes(url.protocol)&&!url.username&&!url.password&&!require("../engine/mega-links").isMegaShare(item.url)&&!Object.keys(item.headers||{}).some(k=>/^(authorization|cookie|proxy-authorization)$/i.test(k));}catch{return false;}
}
// Opt-in experimental owner capability; never attach this to the external API.
// Receipts are memory-only and scoped to this exact owner generation.
function createControl(manager,{pauseUndo,enableJobs=false}={}){
 const epoch=randomUUID(),ledger=new Map(),busy=new Map();
 let closing=false,jobTask=null;
 const jobs=new Map();
 const fail=code=>{throw new SupervisorError(code);};
 const receipt=entry=>({epoch,commandId:entry.commandId,id:entry.id,action:entry.action,state:entry.state,...(entry.token?{undoToken:entry.token}:{})});
 function job(request){
  const {op,args}=request;if(!enableJobs||args.epoch!==epoch)fail("NOT_FOUND");
  const prior=jobs.get(args.commandId),view=e=>({epoch,commandId:args.commandId,kind:e.kind,state:e.state,result:e.result});
  if(op==="control.job-status"){if(!prior)fail("NOT_FOUND");return view(prior);}
  const kind=op.slice(8),fingerprint=require("node:crypto").createHash("sha256").update(JSON.stringify(args)).digest("hex");
  if(prior){if(prior.kind!==kind||prior.fingerprint!==fingerprint)fail("INVALID_REQUEST");return view(prior);}
  if(closing||jobTask||busy.size||ledger.has(args.commandId)||jobs.size+ledger.size>=MAX_COMMANDS)fail("BUSY");
  if(kind==="add"&&(!validAdd(args.input)||!require("./queue-selection").queueExists(manager,args.input.queueId)))fail("INVALID_REQUEST");
  if(kind==="bulk"&&(!["pause","resume"].includes(args.action)||args.ids.length>MAX_BATCH))fail("INVALID_REQUEST");
  const entry={kind,fingerprint,state:"pending",result:null};jobs.set(args.commandId,entry);
  jobTask=Promise.resolve().then(async()=>{try{
    if(kind==="add"){
      const input=args.input;const id=await manager.addDownload({url:input.url,...(input.filename?{filename:input.filename}:{}),startImmediately:input.startImmediately,...require("./queue-selection").queueOption(input.queueId)});
      if(typeof id!=="string"||!manager.items.has(id))throw Error("Unconfirmed add");entry.result={id};
    }else{
      const targets=args.ids.filter(id=>{const item=manager.items.get(id);return !item||transitions[args.action].has(item.status);});
      const ids=targets.filter(id=>eligible(manager.items.get(id)));
      const result=await manager[args.action==="pause"?"pauseAll":"resumeAll"]({ids,kind:"all"});
      if(!result||!Number.isSafeInteger(result.count)||result.count<0||result.count>ids.length)throw Error("Unconfirmed batch");
      entry.result={count:result.count,total:targets.length,failed:targets.length-result.count};
    }entry.state="applied";
  }catch{entry.state="uncertain";entry.result=null;}}).finally(()=>{jobTask=null;});
  return view(entry);
 }
 function handle(request){
  const {op,args}=request;
  if(op==="control.info")return {epoch};
  if(["control.add","control.bulk","control.job-status"].includes(op))return job(request);
  if(args.epoch!==epoch)fail("NOT_FOUND");
  const old=ledger.get(args.commandId);
  if(op==="control.status"){
   if(!old)fail("NOT_FOUND");
   return receipt(old);
  }
  if(op!=="control.submit"||!CONTROL_ACTIONS.has(args.action))fail("INVALID_REQUEST");
  if(old){
   if(old.id!==args.id||old.action!==args.action||old.expected!==args.expected||old.undoToken!==args.undoToken)fail("INVALID_REQUEST");
   return receipt(old);
  }
  if(closing||jobTask||jobs.has(args.commandId)||ledger.size+jobs.size>=MAX_COMMANDS||busy.size>=MAX_PENDING||busy.has(args.id))fail("BUSY");
  if(args.action==="undo"&&(!pauseUndo||![...ledger.values()].some(e=>e.id===args.id&&e.token===args.undoToken&&e.state==="applied")))fail("NOT_FOUND");
  const item=manager.items.get(args.id);
  if(!eligible(item))fail("NOT_FOUND");
  if(item.status!==args.expected||!transitions[args.action]?.has(item.status))fail("INVALID_REQUEST");
  const entry={commandId:args.commandId,id:args.id,action:args.action,expected:args.expected,undoToken:args.undoToken,state:"pending"};
  ledger.set(entry.commandId,entry);
  const task=Promise.resolve().then(async()=>{
   const current=manager.items.get(entry.id);
   if(current!==item||!eligible(current)||current.status!==entry.expected){entry.state="rejected";return;}
   try{
    let result;
    if(entry.action==="pause"&&pauseUndo){const paused=await pauseUndo.pause(entry.id);result=paused.paused;entry.token=paused.token||undefined;}
    else if(entry.action==="undo")result=await pauseUndo.undo(entry.undoToken);
    else result=await manager[entry.action](entry.id);
    if(result===false){entry.state="rejected";return;}
    const status=manager.items.get(entry.id)?.status;
    // A successful resume means accepted by the existing queue, not completed.
    entry.state=result===true&&(entry.action==="pause"?status==="paused":entry.action==="cancel"?status==="cancelled":true)?"applied":"uncertain";
   }catch{entry.state="uncertain";}
  }).finally(()=>{if(entry.state!=="applied")delete entry.token;busy.delete(entry.id);});
  busy.set(entry.id,task);
  return receipt(entry);
 }
 return {handle,async close(){closing=true;await Promise.all([...busy.values(),jobTask]);pauseUndo?.dispose();}};
}
module.exports={createControl,MAX_COMMANDS,eligible};

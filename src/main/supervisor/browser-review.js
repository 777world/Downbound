"use strict";
const {randomUUID}=require("node:crypto"),{publicWatch}=require("./media-wire"),{browsers}=require("../browser-integration/catalog"),{isSensitiveHeader}=require("../utils/sensitive-headers");
const known=new Set(browsers.map(b=>b.id));
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
function project(r){
 if(!r||r.kind!=="media"||!known.has(r.source)||!uuid(r.id)||r.privateSession||r.intercepted||r.retainsBrowserCopy||r.playback||r.websiteAttribution||r.overlaySelection||r.overlayFormats||r.cookieJar?.length||Object.keys(r.headers||{}).some(isSensitiveHeader))return null;
 const url=publicWatch(r.url);
 if(!url||!Number.isSafeInteger(r.createdAt)||r.createdAt<0)return null;
 return{id:r.id,kind:"media",source:r.source,url,createdAt:r.createdAt};
}
const row=r=>exact(r,["id","kind","source","url","createdAt"])&&uuid(r.id)&&r.kind==="media"&&known.has(r.source)&&publicWatch(r.url)===r.url&&Number.isSafeInteger(r.createdAt)&&r.createdAt>=0;
function validRequest(op,a){
 if(["review.info","review.list"].includes(op))return exact(a,[]);
 if(op==="review.status")return exact(a,["epoch","commandId"])&&uuid(a.epoch)&&uuid(a.commandId);
 return op==="review.submit"&&exact(a,["epoch","commandId","id"])&&uuid(a.epoch)&&uuid(a.commandId)&&uuid(a.id);
}
function validResult(op,r){
 if(op==="review.info")return exact(r,["epoch"])&&uuid(r.epoch);
 if(op==="review.list")return exact(r,["rows","restricted"])&&Array.isArray(r.rows)&&r.rows.length<=20&&r.rows.every(row)&&new Set(r.rows.map(x=>x.id)).size===r.rows.length&&Number.isSafeInteger(r.restricted)&&r.restricted>=0&&r.restricted+r.rows.length<=20;
 return ["review.submit","review.status"].includes(op)&&exact(r,["epoch","commandId","id","state","found"])&&uuid(r.epoch)&&uuid(r.commandId)&&uuid(r.id)&&["pending","applied","uncertain","rejected"].includes(r.state)&&(r.state==="applied"?r.found===true:r.found===null);
}
function matches(op,r,a){return !a.epoch||r.epoch===a.epoch&&r.commandId===a.commandId&&(!a.id||r.id===a.id);}
function createBrowserReview(services){
 const {SupervisorError}=require("./protocol"),epoch=randomUUID(),ledger=new Map();let active=null,closed=false;
 const fail=code=>{throw new SupervisorError(code);};
 const receipt=e=>({epoch,commandId:e.commandId,id:e.id,state:e.state,found:e.found});
 function handle({op,args}){
  if(!validRequest(op,args))fail("INVALID_REQUEST");
  if(closed)fail("UNAVAILABLE");
  if(op==="review.info")return{epoch};
  const pending=services.pendingBrowserRequests;
  if(op==="review.list"){const rows=pending.map(project).filter(Boolean);return{rows,restricted:pending.length-rows.length};}
  if(args.epoch!==epoch)fail("NOT_FOUND");
  const old=ledger.get(args.commandId);
  if(op==="review.status"){if(!old)fail("NOT_FOUND");return receipt(old);}
  if(old){if(old.id!==args.id)fail("INVALID_REQUEST");return receipt(old);}
  if(active||ledger.size>=1024)fail("BUSY");
  const item=pending.find(r=>r.id===args.id);
  if(!project(item))fail("NOT_FOUND");
  const entry={id:args.id,commandId:args.commandId,state:"pending",found:null};ledger.set(entry.commandId,entry);
  active=Promise.resolve().then(async()=>{
   if(!pending.includes(item)||!project(item)){entry.state="rejected";return;}
   try{const result=await services.ackBrowserRequest(item.id);if(result.found===true&&!pending.includes(item)){entry.state="applied";entry.found=true;}else entry.state="uncertain";}catch{entry.state="uncertain";}
  }).finally(()=>{active=null;});
  return receipt(entry);
 }
 return{handle,async close(){closed=true;await active;ledger.clear();}};
}
function createDesktopReview(request){
 let tail=Promise.resolve(),closed=false;
 const serial=fn=>{const task=tail.then(()=>{if(closed)throw Error("Browser review unavailable.");return fn();});tail=task.catch(()=>{});return task;};
 return{list:()=>serial(()=>request("review.list",{})),ack:id=>serial(async()=>{
  if(!uuid(id))throw Error("Invalid review.");
  const {epoch}=await request("review.info",{}),args={epoch,commandId:randomUUID(),id};let r;const deadline=Date.now()+12000;
  try{r=await request("review.submit",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))throw Error("Review unavailable.");}
  while(!r||r.state==="pending"){
   if(Date.now()>=deadline)throw Error("Review outcome uncertain.");
   try{r=await request("review.status",{epoch,commandId:args.commandId});}catch(e){if(e.code==="NOT_FOUND")throw Error("Review outcome uncertain.");}
   if(!r||r.state==="pending")await new Promise(resolve=>setTimeout(resolve,50));
  }
  if(!validResult("review.status",r)||!matches("review.submit",r,args)||r.state!=="applied")throw Error("Review outcome uncertain.");
  return{found:true};
 }),async close(){closed=true;await tail;}};
}
module.exports={project,validRequest,validResult,matches,createBrowserReview,createDesktopReview};
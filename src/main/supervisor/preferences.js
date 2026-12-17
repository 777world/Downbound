"use strict";
const {randomUUID,createHash}=require("node:crypto"),{validateSetting}=require("../settings/schema");
const keys=["maxConcurrentDownloads","maxConnectionsPerDownload","speedLimit","adaptiveSpeedLimit","activeSpeedLimit","idleSpeedLimit","idleAfterSeconds","requestTimeoutSeconds","retryAttempts","retryDelaySeconds","autoStartDownloads","resumeOnStartup","scheduleEnabled","scheduleStartMinute","scheduleEndMinute","organizeByType","theme","language","compactList","interfaceSize","interfaceFont","reduceMotion","animationMode","browserIntegrationEnabled","mediaIntegration","autoDownloadSocialMedia","preferredBrowser","identifyAsDownbound","mediaPreferences"];
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
function validValue(key,value){
 if(!keys.includes(key))return false;
 if(key==="mediaPreferences"&&!exact(value,["height","container","audioLanguage","subtitleLanguage","requireAudio"]))return false;
 try{validateSetting(key,value);return true;}catch{return false;}
}
function validRequest(op,a){
 if(["preferences.info","preferences.get"].includes(op))return exact(a,[]);
 if(op==="preferences.status")return exact(a,["epoch","commandId"])&&uuid(a.epoch)&&uuid(a.commandId);
 return op==="preferences.submit"&&exact(a,["epoch","commandId","key","value"])&&uuid(a.epoch)&&uuid(a.commandId)&&validValue(a.key,a.value);
}
function validResult(op,r){
 if(op==="preferences.info")return exact(r,["epoch"])&&uuid(r.epoch);
 if(op==="preferences.get")return exact(r,keys)&&keys.every(k=>validValue(k,r[k]));
 return ["preferences.submit","preferences.status"].includes(op)&&exact(r,["epoch","commandId","state","key"])&&uuid(r.epoch)&&uuid(r.commandId)&&keys.includes(r.key)&&["pending","applied","uncertain"].includes(r.state);
}
function matches(op,r,a){return !a.epoch||r.epoch===a.epoch&&r.commandId===a.commandId&&(!a.key||r.key===a.key);}
function createPreferences(settings){
 const {SupervisorError}=require("./protocol"),epoch=randomUUID(),ledger=new Map();let active=null,closing=false;
 const fail=code=>{throw new SupervisorError(code);};
 const receipt=e=>({epoch,commandId:e.commandId,state:e.state,key:e.key});
 function handle({op,args}){
  if(!validRequest(op,args))fail("INVALID_REQUEST");
  if(closing)fail("UNAVAILABLE");
  if(op==="preferences.info")return{epoch};
  if(op==="preferences.get"){
   const saved=settings.getAll(),result=Object.fromEntries(keys.map(k=>[k,validateSetting(k,saved[k])]));
   if(!validResult(op,result))fail("UNAVAILABLE");
   return result;
  }
  if(args.epoch!==epoch)fail("NOT_FOUND");
  const old=ledger.get(args.commandId);
  if(op==="preferences.status"){if(!old)fail("NOT_FOUND");return receipt(old);}
  const fingerprint=createHash("sha256").update(JSON.stringify(args)).digest("hex");
  if(old){if(old.fingerprint!==fingerprint)fail("INVALID_REQUEST");return receipt(old);}
  if(active||ledger.size>=1024)fail("BUSY");
  const entry={commandId:args.commandId,key:args.key,fingerprint,state:"pending"};ledger.set(entry.commandId,entry);
  active=Promise.resolve().then(async()=>{try{await settings.set(args.key,args.value);entry.state="applied";}catch{entry.state="uncertain";}}).finally(()=>{active=null;});
  return receipt(entry);
 }
 return{handle,async close(){closing=true;await active;ledger.clear();}};
}
function createDesktopPreferences(request){
 let tail=Promise.resolve(),closed=false;
 const serial=fn=>{const task=tail.then(()=>{if(closed)throw Error("Preferences unavailable.");return fn();});tail=task.catch(()=>{});return task;};
 const get=()=>request("preferences.get",{});
 return{get:()=>serial(get),set:(key,value)=>serial(async()=>{
  if(!validValue(key,value))throw Error("This preference is not migrated or the value is invalid.");
  const {epoch}=await request("preferences.info",{}),args={epoch,commandId:randomUUID(),key,value};
  let r;const deadline=Date.now()+15000;
  try{r=await request("preferences.submit",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))throw Error("Preference unavailable.");}
  while(!r||r.state==="pending"){
   if(Date.now()>=deadline)throw Error("Preference outcome uncertain.");
   try{r=await request("preferences.status",{epoch,commandId:args.commandId});}catch(e){if(e.code==="NOT_FOUND")throw Error("Preference outcome uncertain.");}
   if(!r||r.state==="pending")await new Promise(resolve=>setTimeout(resolve,50));
  }
  if(!validResult("preferences.status",r)||!matches("preferences.submit",r,args)||r.state!=="applied")throw Error("Preference outcome uncertain.");
  return get();
 }),async close(){closed=true;await tail;}};
}
module.exports={keys,validRequest,validResult,matches,createPreferences,createDesktopPreferences};
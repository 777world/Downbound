"use strict";
// Only the authenticated, local desktop transport can expose these existing
// renderer operations. Never expose this bridge to the read-only/phone API.
// No method-name traversal, executable commands, or generic service proxy.
const {randomUUID}=require("node:crypto"),{EventEmitter}=require("node:events");
const MAX=16*1024*1024,CHUNK=4096,MAX_JOBS=8,TTL=120000;
const channels=Object.freeze({
 "media:get-formats":[1,2],"media:cancel-analysis":[1,1],"media:preview":[1,1],
 "media:captured":[1,1],"media:download-captured":[1,1],"media:get-playlist":[1,2],
 "media:download":[1,1],"media:download-clips":[1,1],"media:download-subtitle":[1,1],
 "media:download-thumbnail":[1,1],"media:provider-status":[0,0],
 "media:tools-status":[0,0],"media:tools-cancel":[0,0],
 "download:get-all":[0,0],"download:add":[1,1],"download:pause":[1,1],"download:pause-undoable":[1,1],"download:undo-pause":[1,1],"download:resume":[1,1],"download:cancel":[1,1],"download:retry":[1,1],"download:pause-all":[0,1],"download:resume-all":[0,1],"download:authenticate-sftp":[1,1],"download:finish-recording":[1,1],
 "download:destination":[0,1],"download:configure":[1,1],"download:reorder":[1,1],
 "download-tags:list":[0,0],"download-tags:create":[1,1],"download-tags:rename":[1,1],
 "download-tags:assign":[1,1],"download-tags:unassign":[1,1],"download-tags:delete":[1,1],
 "download:verify":[1,1],"download:verify-cancel":[1,1]
});
const desktopChannels=Object.freeze({
 "app:bootstrap":[0,0],"debrid:status":[0,0],"debrid:connect":[1,1],"debrid:disconnect":[0,0],"debrid:analyze":[1,1],"debrid:queue":[1,1],
 "phone:addresses":[0,0],"phone:status":[0,0],"phone:start":[1,1],"phone:stop":[0,0],
 "vpn:interfaces":[0,0],"vpn:status":[0,0],"vpn:enable":[1,1],"vpn:refresh":[0,0],"vpn:disable":[0,0],
 "archive:extract":[1,1],"torrent:inspect":[1,1],"torrent:finish-seeding":[1,1],"storage:free-space":[1,1],"storage:clear-temp":[0,0],
 "download:add-torrent":[1,1],"download:recover":[1,1],"download:browser-fallback":[1,1],"download:remove":[1,1],"download:clear-completed":[0,0],"download:clear-history":[0,1],
 "download-queues:list":[0,0],"download-queues:create":[1,1],"download-queues:rename":[1,1],"download-queues:update":[1,1],"download-queues:delete":[1,1],"download-queues:move":[1,1],"download-queues:pause":[1,1],"download-queues:resume":[1,1],"download-queues:start-next":[1,1],
 "rss:list":[0,0],"rss:add":[1,1],"rss:enable":[2,2],"rss:remove":[1,1],"rss:preview":[1,1],"rss:poll":[1,1],
 "download-tags:export":[0,0],"download-tags:import":[0,0],"download:preview":[1,1],"download:local-preview":[1,1],"torrent:piece-map":[1,1],"queue:action":[0,1],
 "download:open-file":[1,1],"download:open-folder":[1,1],"download:open-origin":[1,1],"download:open-working-folder":[1,1],
 "media:tools-check":[0,0],"media:tools-install":[0,0],"media:provider-update-check":[1,1],"media:provider-update-stage":[1,1],
 "media:export-metadata":[1,1],"media:recent-metadata":[0,0],"media:export-metadata-batch":[1,1],
 "settings:get-all":[0,0],"settings:set":[1,1],"settings:reset":[0,0],"settings:export":[0,0],"settings:import":[0,0],"app:diagnostics":[0,0],
 "browser:status":[0,1],"browser:bridge-status":[0,0],"browser:detect":[0,0],"browser:prepare":[1,1],"browser:open-extensions":[1,1],"browser:open-store":[1,1],"browser:open-package":[1,1],"browser:locate":[1,1],"browser:pairing-key":[1,1],"browser:ack-request":[1,1],"browser:commit-request":[1,1],
 "dialog:select-folder":[0,0],"dialog:select-torrent":[0,0],"app:open-external":[1,1],"app:open-data-folder":[0,0],"app:toggle-pulse":[0,0]
});
const allChannels=Object.freeze({...channels,...desktopChannels});
const internalChannels=Object.freeze({"owner:events":[1,1]});
const fullChannels=Object.freeze({...allChannels,...internalChannels});
const eventNames=new Set(["owner:activate","downloads:changed","download:added","download:progress","download:progress-batch","download:status","download:complete","download:error","settings:changed","browser:request","browser:handoff","browser:changed","media:captured","media:tools-progress","media:playlist-progress","media:social-batch-progress","queue:action-state","download:completion-alert"]);
const uuid=x=>typeof x==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const int=(x,max=MAX)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
function validRequest(op,a){
 if(op==="compat.begin")return exact(a,["id","channel","bytes"])&&uuid(a.id)&&Object.hasOwn(fullChannels,a.channel)&&int(a.bytes)&&a.bytes>=2;
 if(op==="compat.chunk")return exact(a,["id","offset","data"])&&uuid(a.id)&&int(a.offset)&&typeof a.data==="string"&&a.data.length>0&&a.data.length<=Math.ceil(CHUNK/3)*4&&Buffer.from(a.data,"base64").toString("base64")===a.data&&Buffer.from(a.data,"base64").length<=CHUNK;
 if(op==="compat.read")return exact(a,["id","offset"])&&uuid(a.id)&&int(a.offset);
 return ["compat.commit","compat.release"].includes(op)&&exact(a,["id"])&&uuid(a.id);
}
function validResult(op,r){
 if(op==="compat.begin"||op==="compat.chunk")return exact(r,["id","next"])&&uuid(r.id)&&int(r.next);
 if(op==="compat.commit")return exact(r,["id","accepted"])&&uuid(r.id)&&r.accepted===true;
 if(op==="compat.release")return exact(r,["id","released"])&&uuid(r.id)&&r.released===true;
 if(op==="compat.read")return exact(r,["id","state","offset","next","total","data"])&&uuid(r.id)&&["pending","ready","failed"].includes(r.state)&&[r.offset,r.next,r.total].every(n=>int(n))&&r.offset<=r.next&&r.next<=r.total&&typeof r.data==="string"&&r.data.length<=Math.ceil(CHUNK/3)*4&&Buffer.from(r.data,"base64").toString("base64")===r.data&&Buffer.from(r.data,"base64").length===r.next-r.offset&&(r.state==="ready"?(r.next>r.offset||r.next===r.total):r.offset===0&&r.next===0&&r.total===0&&r.data==="");
 return false;
}
function matches(op,r,a){return r.id===a.id&&(op!=="compat.read"||r.offset===a.offset);}
function createCompatibility(services,{desktop:realDesktop=null}={}){
 const {SupervisorError}=require("./protocol"),fail=code=>{throw new SupervisorError(code);};
 // Existing desktop-only guard for non-OS operations (SFTP authentication,
 // recording finalization). No native shell/dialog/OS execution facade here.
 const lifecycle=new EventEmitter(),desktop=realDesktop||Object.freeze({app:lifecycle,mainWindow:()=>null}),allowed=realDesktop?fullChannels:channels;
 const handlers=require("../ipc-handlers").createHandlers({services,desktop});
 const jobs=new Map();let closed=false,sequence=0,journal=[],journalBytes=0;
 const record=(channel,value)=>{
  if(!realDesktop||!eventNames.has(channel)||closed)return;
  let text;try{text=JSON.stringify({sequence:++sequence,channel,value});}catch{return;}
  const size=Buffer.byteLength(text,"utf8");
  if(size>4*1024*1024){journal=[];journalBytes=0;return;}
  journal.push({text,size,sequence});journalBytes+=size;
  while(journal.length>128||journalBytes>8*1024*1024)journalBytes-=journal.shift().size;
 };
 if(realDesktop)services.events.on("event",record);
 function eventPage(after){
  if(!Number.isSafeInteger(after)||after<0||after>sequence)return{cursor:sequence,gap:true,events:[]};
  if(after===sequence)return{cursor:sequence,gap:false,events:[]};
  if(!journal.length||after<journal[0].sequence-1)return{cursor:sequence,gap:true,events:[]};
  const events=journal.filter(e=>e.sequence>after).slice(0,32).map(e=>JSON.parse(e.text));
  return{cursor:events.at(-1)?.sequence??after,gap:false,events};
 }
 function dispose(e){e.input?.fill(0);e.output?.fill(0);jobs.delete(e.id);}
 function sweep(){const now=Date.now();for(const e of jobs.values())if(e.state!=="pending"&&e.expires<=now)dispose(e);}
 function handle({op,args:a}){
  if(!validRequest(op,a))fail("INVALID_REQUEST");if(closed)fail("UNAVAILABLE");sweep();
  const old=jobs.get(a.id);
  if(op==="compat.begin"){
   if(!Object.hasOwn(allowed,a.channel))fail("NOT_FOUND");if(old)fail("INVALID_REQUEST");if(jobs.size>=MAX_JOBS)fail("BUSY");
   jobs.set(a.id,{id:a.id,channel:a.channel,input:Buffer.alloc(a.bytes),next:0,state:"staging",expires:Date.now()+TTL});return{id:a.id,next:0};
  }
  if(!old)fail("NOT_FOUND");
  if(op==="compat.chunk"){
   if(old.state!=="staging"||a.offset!==old.next)fail("INVALID_REQUEST");
   const bytes=Buffer.from(a.data,"base64");try{if(old.next+bytes.length>old.input.length)fail("INVALID_REQUEST");bytes.copy(old.input,old.next);old.next+=bytes.length;}finally{bytes.fill(0);}
   old.expires=Date.now()+TTL;return{id:a.id,next:old.next};
  }
  if(op==="compat.commit"){
   if(old.state!=="staging"||old.next!==old.input.length)fail("INVALID_REQUEST");
   let input;try{input=JSON.parse(old.input.toString("utf8"));const [min,max]=allowed[old.channel];if(!Array.isArray(input)||input.length<min||input.length>max)fail("INVALID_REQUEST");}catch{dispose(old);fail("INVALID_REQUEST");}finally{old.input?.fill(0);old.input=null;}
   old.state="pending";
   old.task=Promise.resolve().then(()=>old.channel==="owner:events"?eventPage(input[0]):handlers[old.channel](...input)).then(result=>{
    const output=Buffer.from(JSON.stringify(result===undefined?null:result),"utf8");
    if(output.length>MAX){output.fill(0);throw Error("Result too large");}
    old.output=output;old.state="ready";
   }).catch(()=>{old.state="failed";}).finally(()=>{old.expires=Date.now()+TTL;});
   return{id:a.id,accepted:true};
  }
  if(op==="compat.release"){if(old.state==="pending")fail("BUSY");dispose(old);return{id:a.id,released:true};}
  if(old.state==="staging")fail("INVALID_REQUEST");
  if(old.state!=="ready"){if(a.offset!==0)fail("INVALID_REQUEST");return{id:a.id,state:old.state,offset:0,next:0,total:0,data:""};}
  if(a.offset>old.output.length)fail("INVALID_REQUEST");
  const next=Math.min(a.offset+CHUNK,old.output.length);old.expires=Date.now()+TTL;
  return{id:a.id,state:"ready",offset:a.offset,next,total:old.output.length,data:old.output.subarray(a.offset,next).toString("base64")};
 }
 return{handle,busy:()=>[...jobs.values()].some(e=>e.state==="pending"),async close(){closed=true;services.events?.off("event",record);journal=[];journalBytes=0;lifecycle.emit("before-quit");await Promise.allSettled([...jobs.values()].map(e=>e.task));for(const e of jobs.values())dispose(e);}};
}
function createCompatibilityClient(request,{full=false}={}){
 const allowed=full?fullChannels:channels;
 async function invoke(channel,...args){
  if(!Object.hasOwn(allowed,channel))throw Error("Unsupported desktop operation.");
  const id=randomUUID(),bytes=Buffer.from(JSON.stringify(args),"utf8");
  if(bytes.length>MAX){bytes.fill(0);throw Error("Request too large.");}
  let begun=false;
  try{
   await request("compat.begin",{id,channel,bytes:bytes.length});begun=true;
   for(let offset=0;offset<bytes.length;){const data=bytes.subarray(offset,offset+CHUNK),r=await request("compat.chunk",{id,offset,data:data.toString("base64")});if(r.next!==offset+data.length)throw Error("Invalid request receipt.");offset=r.next;}
   await request("compat.commit",{id}); // no blind retry, including lost acknowledgement
   const deadline=Date.now()+90000;let r;
   do{r=await request("compat.read",{id,offset:0});if(r.state==="pending"){if(Date.now()>=deadline)throw Error("Operation outcome uncertain.");await new Promise(resolve=>setTimeout(resolve,100));}}while(r.state==="pending");
   if(r.state!=="ready")throw Error("Operation failed in the background owner.");
   const total=r.total,out=Buffer.alloc(total);try{for(;;){Buffer.from(r.data,"base64").copy(out,r.offset);if(r.next===total)break;r=await request("compat.read",{id,offset:r.next});if(r.state!=="ready"||r.total!==total)throw Error("Invalid response.");}return JSON.parse(out.toString("utf8"));}finally{out.fill(0);}
  }finally{bytes.fill(0);if(begun)await request("compat.release",{id}).catch(()=>{});}
 }
 return{invoke,channels:full?allChannels:channels};
}
module.exports={channels,allChannels,validRequest,validResult,matches,createCompatibility,createCompatibilityClient};
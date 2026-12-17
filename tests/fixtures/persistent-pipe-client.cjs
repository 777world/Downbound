"use strict";
const {spawn}=require("node:child_process"),{parseRequest,parseReply,SupervisorError}=require("../../src/main/supervisor/protocol");
function frame(b){if(!Buffer.isBuffer(b))b=Buffer.from(JSON.stringify(b));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function openSession(cfg,key){
 const proc=spawn(cfg.dotnet,[cfg.pipeDll,"client",cfg.pipeName,String(cfg.pipePid),cfg.longSession?"long-session":"session"],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 let closed=false,ready=false,seq=0,pending=null,buffer=Buffer.alloc(0),resolveReady,rejectReady;
 const initialized=new Promise((r,j)=>{resolveReady=r;rejectReady=j;});
 const done=new Promise(r=>proc.once("close",r));
 const startup=setTimeout(()=>fail("TIMEOUT"),5000);
 function fail(code){if(closed)return;closed=true;clearTimeout(startup);const e=new SupervisorError(code);if(!ready)rejectReady(e);if(pending){clearTimeout(pending.timer);pending.reject(e);pending=null;}proc.kill();}
 proc.on("error",()=>fail("DISCONNECTED"));proc.stdin.on("error",()=>fail("DISCONNECTED"));proc.stderr.resume();
 proc.once("close",()=>{if(!closed)fail("DISCONNECTED");});
 proc.stdout.on("data",chunk=>{
  if(closed)return;buffer=Buffer.concat([buffer,chunk]);
  while(buffer.length>=4){
   const n=buffer.readUInt32LE(0);if(n<1||n>8192){fail("PROTOCOL_ERROR");return;}if(buffer.length<n+4)break;
   let value;try{value=JSON.parse(buffer.subarray(4,n+4).toString("utf8"));}catch{fail("PROTOCOL_ERROR");return;}buffer=buffer.subarray(n+4);
   if(!ready){if(value.ready!==true||Object.keys(value).length!==1){fail("PROTOCOL_ERROR");return;}ready=true;clearTimeout(startup);resolveReady();continue;}
   if(!pending){fail("PROTOCOL_ERROR");return;}
   const p=pending;pending=null;clearTimeout(p.timer);
   try{p.resolve(parseReply(value,p.request));}catch(e){p.reject(e);if(e.code==="PROTOCOL_ERROR"){fail(e.code);return;}}
  }
 });
 const boot=frame(key);proc.stdin.write(boot,()=>boot.fill(0));
 async function request(op,args={}){
  await initialized;if(closed)throw new SupervisorError("DISCONNECTED");if(pending)throw new SupervisorError("BUSY");
  const request=parseRequest({v:1,id:++seq,op,args});
  return new Promise((resolve,reject)=>{pending={request,resolve,reject,timer:setTimeout(()=>fail("TIMEOUT"),3500)};proc.stdin.write(frame(request));});
 }
 async function close(){if(!closed){if(pending)fail("DISCONNECTED");else{closed=true;clearTimeout(startup);proc.stdin.end();if(!ready)rejectReady(new SupervisorError("DISCONNECTED"));}}const timer=setTimeout(()=>proc.kill(),4000);try{return await done;}finally{clearTimeout(timer);}}
 return {request,close,initialized,pid:proc.pid};
}
module.exports={openSession};

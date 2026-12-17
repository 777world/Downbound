"use strict";
const {VERSION,MAX_PENDING,SupervisorError,parseRequest,parseReply,validResult,id,bounded}=require("./protocol");
// Private inherited Node IPC only. This module never opens a listener.
function serve(channel,readModel) {
  let closed=false, lastId=0, inflight=0;
  function close(){
    if(closed)return;closed=true;
    channel.off("message",onMessage);channel.off("disconnect",close);channel.off("error",close);
  }
  function send(reply){
    if(closed)return;
    inflight++;
    try{channel.send(reply,error=>{inflight--;if(error)close();});}
    catch{inflight--;close();}
  }
  function onMessage(raw){
    if(closed)return;
    // A congested channel is retired rather than accumulating unbounded replies.
    if(inflight>=MAX_PENDING){close();return;}
    if(!bounded(raw)||!id(raw?.id)||raw.id<=lastId){close();return;}
    lastId=raw.id;
    try{
      const request=parseRequest(raw),result=readModel(request);
      if(!validResult(request.op,result))throw new SupervisorError("UNAVAILABLE");
      send({v:VERSION,id:request.id,ok:true,result});
    }catch(error){
      const code=error instanceof SupervisorError&&["INVALID_REQUEST","NOT_FOUND","UNAVAILABLE","BUSY"].includes(error.code)?error.code:"UNAVAILABLE";
      send({v:VERSION,id:raw.id,ok:false,code});
    }
  }
  channel.on("message",onMessage);channel.on("disconnect",close);channel.on("error",close);
  return {close};
}
function createClient(channel,{timeoutMs=1500}={}){
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw new RangeError("Invalid request deadline");
  const pending=new Map();let nextId=0,closed=false;
  function close(code="DISCONNECTED"){
    if(closed)return;closed=true;
    channel.off("message",onMessage);channel.off("disconnect",onDisconnect);channel.off("error",onDisconnect);
    for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(new SupervisorError(code));}
    pending.clear();
  }
  function onDisconnect(){close();}
  function onMessage(raw){
    if(!bounded(raw)||!id(raw?.id)||raw.id>nextId){close("PROTOCOL_ERROR");return;}
    const entry=pending.get(raw.id);
    if(!entry)return; // expired read-only request
    pending.delete(raw.id);clearTimeout(entry.timer);
    try{entry.resolve(parseReply(raw,entry.request));}catch(error){entry.reject(error);if(error.code==="PROTOCOL_ERROR")close("PROTOCOL_ERROR");}
  }
  channel.on("message",onMessage);channel.on("disconnect",onDisconnect);channel.on("error",onDisconnect);
  function request(op,args={}){
    if(closed||channel.connected===false)return Promise.reject(new SupervisorError("DISCONNECTED"));
    if(pending.size>=MAX_PENDING)return Promise.reject(new SupervisorError("BUSY"));
    if(nextId>=Number.MAX_SAFE_INTEGER){close("PROTOCOL_ERROR");return Promise.reject(new SupervisorError("PROTOCOL_ERROR"));}
    let value;
    try{const parsed=parseRequest({v:VERSION,id:nextId+1,op,args});value={...parsed,args:{...parsed.args}};}catch(error){return Promise.reject(error);}
    nextId++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(value.id);reject(new SupervisorError("TIMEOUT"));close("DISCONNECTED");},timeoutMs);
      pending.set(value.id,{request:value,resolve,reject,timer});
      try{channel.send(value,error=>{if(error)close();});}catch{close();}
    });
  }
  return {request,close};
}
module.exports={serve,createClient};

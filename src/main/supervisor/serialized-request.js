"use strict";
const {SupervisorError}=require("./protocol");
// Share one instance across every desktop adapter using a single-flight transport.
function createSerializedRequest(send,{limit=32}={}){
 if(typeof send!=="function"||!Number.isSafeInteger(limit)||limit<1||limit>128)throw TypeError("Invalid request queue");
 let tail=Promise.resolve(),pending=0,closed=false;
 const request=(op,args={})=>{
  if(closed)return Promise.reject(new SupervisorError("DISCONNECTED"));
  if(pending>=limit)return Promise.reject(new SupervisorError("BUSY"));
  pending++;
  const task=tail.then(()=>send(op,args)).finally(()=>{pending--;});
  tail=task.then(()=>undefined,()=>undefined);
  return task;
 };
 request.close=()=>{closed=true;return tail;};
 return request;
}
module.exports={createSerializedRequest};
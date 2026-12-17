"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto"),path=require("node:path");
const {createQueuesControl}=require("../src/main/supervisor/queues-control"),{createDesktopQueues}=require("../src/main/supervisor/desktop-queues"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{QUEUE_SETTINGS_DEFAULTS}=require("../src/main/database/download-queues-repo");
function setup(){
 const q={id:randomUUID(),name:"Fixture",settings:{...QUEUE_SETTINGS_DEFAULTS,defaultDownloadPath:path.resolve("private")},paused:false,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 const second={...q,id:randomUUID(),name:"Second"},items=new Map(),calls=[];
 const service={manager:{items},list:()=>[q,second],updateSettings(id,changes){calls.push(changes);const target=this.list().find(x=>x.id===id);target.settings={...target.settings,...changes};return target;},moveDownloads(ids,id){calls.push(ids);return ids.length;},pause(){calls.push("pause");return{paused:0,total:0,failed:0};},delete(){calls.push("delete");return{deleted:true,moved:0};}};
 let now=0,seq=0;const owner=createQueuesControl(service,{now:()=>now}),request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);};
 return{owner,request,items,q,second,calls,expire:()=>now=600001};
}
test("queue settings exclude raw paths, bind one-use destination grants to queue and command identity",async()=>{
 const x=setup();try{
 const {epoch}=await x.request("queues.info"),desktop=createDesktopQueues({epoch,request:x.request});
 assert.doesNotMatch(JSON.stringify(await desktop.list()),/defaultDownloadPath|private/);
 await assert.rejects(desktop.update({id:x.q.id,settings:{priority:2,defaultDownloadPath:path.resolve("private")}}),/approved/);
 const args={epoch,commandId:randomUUID(),action:"update",id:x.q.id,settings:{priority:3},destination:{root:x.owner.approveDestination(x.q.id,path.resolve("approved")),rules:{}}};
 await assert.rejects(x.request("queues.submit",{...args,id:x.second.id}),{code:"NOT_FOUND"});
 await assert.rejects(x.request("queues.submit",{...args,settings:{defaultDownloadPath:path.resolve("unapproved")}}),{code:"INVALID_REQUEST"});
 await x.request("queues.submit",args);await new Promise(setImmediate);
 const r=await x.request("queues.submit",args);assert.equal(r.state,"applied");assert.equal(x.calls.length,1);assert.equal(x.calls[0].defaultDownloadPath,path.resolve("approved"));
 await assert.rejects(x.request("queues.submit",{...args,commandId:randomUUID()}),{code:"NOT_FOUND"});
 await assert.rejects(x.request("queues.submit",{...args,settings:{priority:4}}),{code:"INVALID_REQUEST"});
 const expired=x.owner.approveDestination(x.q.id,path.resolve("expired"));x.expire();
 await assert.rejects(x.request("queues.submit",{...args,commandId:randomUUID(),destination:{root:expired,rules:{}}}),{code:"NOT_FOUND"});
 assert.equal(x.calls.length,1);
 }finally{await x.owner.close();}
});
test("queue-wide commands and membership operations fail closed for excluded or active transfers",async()=>{
 const x=setup();try{
 const {epoch}=await x.request("queues.info"),id=randomUUID(),base={id,kind:"file",filename:"file.bin",createdAt:new Date().toISOString(),status:"paused",url:"https://example.test/file",queueId:x.q.id};
 x.items.set(id,{...base,privateSession:true});
 for(const action of ["pause","delete","update","move"]){
  const args={epoch,commandId:randomUUID(),action,id:x.q.id,...(action==="update"?{settings:{priority:1}}:action==="move"?{downloadIds:[id]}:{})};
  await assert.rejects(x.request("queues.submit",args),{code:"INVALID_REQUEST"});
 }
 x.items.set(id,{...base,status:"downloading"});await assert.rejects(x.request("queues.submit",{epoch,commandId:randomUUID(),action:"move",id:x.second.id,downloadIds:[id]}),{code:"INVALID_REQUEST"});
 x.items.set(id,base);const args={epoch,commandId:randomUUID(),action:"move",id:x.second.id,downloadIds:[id]};await x.request("queues.submit",args);await new Promise(setImmediate);assert.equal((await x.request("queues.submit",args)).value,1);
 assert.equal(x.calls.length,1);assert.throws(()=>createReadModel({items:x.items})({op:"queues.info",args:{}}),{code:"NOT_FOUND"});
 }finally{await x.owner.close();}
});
test("queue wire rejects invalid schedule, oversized moves, default deletion and mismatched receipts",async()=>{
 const x=setup();try{
 const {epoch}=await x.request("queues.info"),base={epoch,commandId:randomUUID(),action:"update",id:x.q.id,settings:{scheduleStartMinute:1440}};
 for(const args of [base,{...base,settings:{speedLimit:-1}},{...base,settings:{maxConcurrentDownloads:65}},{epoch,commandId:randomUUID(),action:"delete",id:"default"},{epoch,commandId:randomUUID(),action:"move",id:x.q.id,downloadIds:Array.from({length:129},randomUUID)}])await assert.rejects(x.request("queues.submit",args),{code:"INVALID_REQUEST"});
 const args={...base,settings:{scheduleStartMinute:1439,scheduleEndMinute:0,scheduleEnabled:true}},req=parseRequest({v:1,id:1,op:"queues.submit",args});const r=await x.request("queues.submit",args);
 assert.throws(()=>parseReply({v:1,id:1,ok:true,result:{...r,commandId:randomUUID()}},req),{code:"PROTOCOL_ERROR"});
 }finally{await x.owner.close();}
});
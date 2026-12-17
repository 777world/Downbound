"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{createDesktopIncrementalLibrary}=require("../src/main/supervisor/incremental-library");
function row(i){return{id:randomUUID(),kind:["file","media","torrent"][i%3],category:"Other",filename:"fixture-"+i+".bin",createdAt:new Date(1700000000000+i*1000).toISOString(),status:"completed",downloadedSize:100,totalSize:100,speed:0,url:"https://example.test/source?token=secret",filePath:"C:\\private"};}
function setup(items){
 const manager={items:new Map(items.map(r=>[r.id,r]))},model=createReadModel(manager,{enableUnified:true,enableIncremental:true});let seq=0,calls=0,bytes=0;
 const request=async(op,args={})=>{calls++;const req=parseRequest({v:1,id:++seq,op,args}),reply={v:1,id:req.id,ok:true,result:model(req)},json=JSON.stringify(reply);bytes+=Buffer.byteLength(json);assert.ok(Buffer.byteLength(json)<=8192);assert.doesNotMatch(json,/secret|filePath/);return parseReply(JSON.parse(json),req);};
 return{manager,model,request,stats:()=>({calls,bytes}),client:createDesktopIncrementalLibrary({request})};
}
test("20,000 mixed rows synchronize atomically, then only changed rows and removals travel",async t=>{
 const rows=Array.from({length:20000},(_,i)=>row(i)),x=setup(rows);
 try{
 let start=performance.now();const full=await x.client.refresh(),fullMs=performance.now()-start,initial=x.stats();
 assert.equal(full.mode,"full");assert.equal(full.total,20000);assert.equal(x.client.snapshot().length,20000);
 const before=x.stats();start=performance.now();const idle=await x.client.refresh(),idleMs=performance.now()-start;assert.equal(idle.changes,0);assert.equal(idle.revision,full.revision);assert.equal(x.stats().calls-before.calls,2);
 rows[0].status="paused";rows[1].stage="merging";rows[1].stageProgress=70;rows[2].peers=4;rows[3].privateSession=true;x.manager.items.delete(rows[4].id);const added=row(20001);x.manager.items.set(added.id,added);
 const prev=x.stats();start=performance.now();const delta=await x.client.refresh(),deltaMs=performance.now()-start,after=x.stats();
 assert.equal(delta.mode,"delta");assert.equal(delta.changes,6);assert.equal(delta.total,19999);assert.equal(x.client.get(rows[0].id).status,"paused");assert.equal(x.client.get(rows[1].id).stageProgress,70);assert.equal(x.client.get(rows[2].id).peers,4);assert.equal(x.client.get(rows[3].id),null);assert.equal(x.client.get(rows[4].id),null);assert.equal(x.client.get(added.id).id,added.id);
 const snapshot=x.client.snapshot();snapshot[0].filename="tampered";assert.notEqual(x.client.get(snapshot[0].id).filename,"tampered");
 t.diagnostic(JSON.stringify({rows:full.total,fullMs,fullRequests:initial.calls,fullBytes:initial.bytes,idleMs,deltaMs,deltaRequests:after.calls-prev.calls,deltaBytes:after.bytes-prev.bytes,changes:delta.changes}));
 }finally{await x.client.close();x.model.close();}
});
test("abandoned page or close preserves old revision; restart and evicted cursor recover with full snapshot",async()=>{
 const rows=Array.from({length:70},(_,i)=>row(i)),x=setup(rows);let failPage=false,failClose=false,requests=x.request;
 const client=createDesktopIncrementalLibrary({request:async(op,args)=>{const r=await requests(op,args);if(failPage&&op==="sync.page"){failPage=false;throw Error("disconnect");}if(failClose&&op==="sync.close"){failClose=false;throw Error("lost close");}return r;}});
 let replacement;
 try{
 const full=await client.refresh();rows[0].status="paused";failPage=true;
 await assert.rejects(client.refresh(),/disconnect/);assert.equal(client.get(rows[0].id).status,"completed");
 assert.equal((await client.refresh()).changes,1);assert.equal(client.get(rows[0].id).status,"paused");
 rows[1].status="failed";failClose=true;await assert.rejects(client.refresh(),/lost close/);assert.equal(client.get(rows[1].id).status,"completed");
 assert.equal((await client.refresh()).changes,1);assert.equal(client.get(rows[1].id).status,"failed");
 // Two new generations evict the original revision.
 rows[2].status="paused";await client.refresh();rows[3].status="paused";await client.refresh();
 const old=await x.request("sync.open",{revision:full.revision});assert.equal(old.mode,"full");await x.request("sync.close",{token:old.token});
 replacement=setup(rows);requests=replacement.request;
 assert.equal((await client.refresh()).mode,"full");assert.equal(client.get(rows[3].id).status,"paused");
 }finally{await client.close();await x.client.close();x.model.close();replacement?.model.close();await replacement?.client.close();}
});
test("leases are stable and superseded; malformed or mismatched replies cannot mutate client cache",async()=>{
 const rows=[row(1),row(2)],x=setup(rows);
 try{
 const a=await x.request("sync.open",{revision:null});rows[0].status="failed";
 const p=await x.request("sync.page",{token:a.token,offset:0});assert.equal(p.rows[0].row.status,"completed");
 const b=await x.request("sync.open",{revision:a.revision});assert.equal(b.changes,1);await assert.rejects(x.request("sync.page",{token:a.token,offset:0}),{code:"NOT_FOUND"});
 const req=parseRequest({v:1,id:1,op:"sync.page",args:{token:b.token,offset:0}}),page=await x.request("sync.page",req.args);
 assert.throws(()=>parseReply({v:1,id:1,ok:true,result:{...page,token:randomUUID()}},req),{code:"PROTOCOL_ERROR"});
 assert.throws(()=>parseReply({v:1,id:1,ok:true,result:{...page,rows:[{id:randomUUID(),row:page.rows[0].row}]}},req),{code:"PROTOCOL_ERROR"});
 await x.request("sync.close",{token:b.token});
 assert.throws(()=>createReadModel(x.manager,{enableUnified:true})({op:"sync.open",args:{revision:null}}),{code:"NOT_FOUND"});
 }finally{await x.client.close();x.model.close();}
});
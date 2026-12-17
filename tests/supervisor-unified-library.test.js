"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{readUnifiedLibrary}=require("../src/main/supervisor/unified-library");
function item(i,extra={}){
 const kind=["file","media","torrent"][i%3];
 return {id:randomUUID(),kind,filename:"fixture-"+i+".bin",category:"Other",url:"https://example.test/source?token=secret",filePath:"C:\\private\\file",createdAt:new Date(1700000000000+Math.floor(i/3)*1000).toISOString(),status:"completed",downloadedSize:i,totalSize:i,speed:0,...(kind==="media"?{media:{audioOnly:i%2===0},stage:"merging",stageProgress:50,approximateSize:true}:{}),...(kind==="torrent"?{peers:4,seeds:3,uploadSpeed:123,seedRemaining:7}:{}),...extra};
}
function transport(model,inspect=()=>{}){let id=0;return async(op,args={})=>{const req=parseRequest({v:1,id:++id,op,args}),reply={v:1,id:req.id,ok:true,result:model(req)};inspect(reply);return parseReply(reply,req);};}
test("mixed 20,000 row snapshot is stable, bounded, source-free and preserves queue membership",async t=>{
 const queueId=randomUUID(),items=Array.from({length:20000},(_,i)=>item(i,{queueId}));
 const hidden=[{privateSession:true},{sessionRequired:true},{networkPolicy:"debrid-private"},{headers:{Authorization:"secret"}},{browserSource:"brave"},{playbackUrl:"https://secret.test"}];
 hidden.forEach((flags,i)=>Object.assign(items[i],flags));items[6].filename="https://secret.test";items[7].filename="界".repeat(255);
 const manager={items:new Map(items.map(i=>[i.id,i]))};let pages=0,maxBytes=0;
 const req=transport(createReadModel(manager,{enableUnified:true}),reply=>{if(reply.result.rows){pages++;maxBytes=Math.max(maxBytes,Buffer.byteLength(JSON.stringify(reply)));assert.ok(maxBytes<=7900);assert.doesNotMatch(JSON.stringify(reply),/secret|filePath|browserSource/);}});
 const start=performance.now(),rows=await readUnifiedLibrary(req),ms=performance.now()-start;
 const expected=items.slice(hidden.length).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
 assert.deepEqual(rows.map(x=>x.id),expected.map(x=>x.id));assert.ok(rows.every(x=>x.queueId===queueId));
 assert.equal(rows.find(x=>x.id===items[6].id).filename,"Transfer");assert.equal(rows.find(x=>x.id===items[8].id).peers,4);
 assert.equal(rows.find(x=>x.id===items[7].id).stageProgress,50);
 const summary=await req("unified.summary");assert.equal(summary.total,rows.length);for(const kind of ["file","media","torrent"])assert.equal(summary[kind],rows.filter(x=>x.kind===kind).length);
 for(const x of items.slice(0,hidden.length))await assert.rejects(req("unified.get",{id:x.id}),{code:"NOT_FOUND"});
 t.diagnostic(JSON.stringify({rows:rows.length,pages,maxBytes,localSyncMs:ms,counts:summary}));
});
test("mixed lease stays coherent during updates and does not grant mutation authority",async()=>{
 const a=item(0),b=item(1),c=item(2),manager={items:new Map([a,b,c].map(i=>[i.id,i]))},req=transport(createReadModel(manager,{enableUnified:true}));
 const open=await req("unified.open");a.status="failed";manager.items.delete(b.id);
 const page=await req("unified.page",{token:open.token,offset:0});assert.equal(page.rows.length,3);assert.equal(page.rows.find(r=>r.id===a.id).status,"completed");
 await req("unified.close",{token:open.token});assert.equal((await req("unified.get",{id:a.id})).status,"failed");assert.equal((await readUnifiedLibrary(req)).length,2);
 await assert.rejects(req("unified.pause",{id:a.id}),{code:"INVALID_REQUEST"});await assert.rejects(req("control.info"),{code:"NOT_FOUND"});
 await assert.rejects(transport(createReadModel(manager))("unified.open"),{code:"NOT_FOUND"});
 const request=parseRequest({v:1,id:1,op:"unified.get",args:{id:a.id}}),row=await req("unified.get",{id:a.id});
 for(const bad of [{...row,id:randomUUID()},{...row,url:"https://secret.test"},{...row,peers:4},{...row,queueId:"C:\\private"}])assert.throws(()=>parseReply({v:1,id:1,ok:true,result:bad},request),{code:"PROTOCOL_ERROR"});
});

test("queue catalog snapshot omits destination settings, enforces row schema and remains independent of transfer lease",async()=>{
 const {readUnifiedQueues}=require("../src/main/supervisor/unified-library"),queueId=randomUUID(),items=new Map(),queues=[{id:"default",name:"Default",settings:{defaultDownloadPath:"C:\\private"}},{id:queueId,name:"Fixture",settings:{speedLimit:123}}];
 const req=transport(createReadModel({items},{enableUnified:true,listQueues:()=>queues}));
 const transfer=await req("unified.open");const catalog=await req("unified.queues-open");queues[1].name="Changed";
 const page=await req("unified.queues-page",{token:catalog.token,offset:0});assert.deepEqual(page.rows,[{id:"default",name:"Default"},{id:queueId,name:"Fixture"}]);
 await req("unified.queues-close",{token:catalog.token});await req("unified.close",{token:transfer.token});
 assert.equal((await readUnifiedQueues(req))[1].name,"Changed");
 queues[1].name="https://secret.test";await assert.rejects(req("unified.queues-open"),{code:"UNAVAILABLE"});
});

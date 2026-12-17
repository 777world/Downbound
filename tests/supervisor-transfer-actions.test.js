"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto"),{EventEmitter}=require("node:events");
const {createTransferActions}=require("../src/main/supervisor/transfer-actions"),{createDesktopTransferActions}=require("../src/main/supervisor/desktop-transfer-actions"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
function row(kind="file",extra={}){return{id:randomUUID(),kind,filename:"fixture.bin",createdAt:new Date().toISOString(),url:kind==="media"?"https://www.youtube.com/watch?v=abcdefghijk":"https://example.test/file",status:"downloading",...extra};}
function setup(rows){
 const calls=[],m=Object.assign(new EventEmitter(),{items:new Map(rows.map(r=>[r.id,r])),running:new Map(),pause:async id=>{calls.push(["pause",id]);m.items.get(id).status="paused";m.emit("changed");return true;},resume:id=>{calls.push(["resume",id]);m.items.get(id).status="queued";m.emit("changed");return true;},retry:id=>{calls.push(["retry",id]);m.items.get(id).status="queued";return true;},cancel:async id=>{calls.push(["cancel",id]);m.items.get(id).status="cancelled";return true;},pauseAll:async({ids})=>{for(const id of ids)await m.pause(id);return{count:ids.length,total:ids.length,failed:0};},resumeAll:({ids})=>{for(const id of ids)m.resume(id);return{count:ids.length,total:ids.length,failed:0};}});
 const owner=createTransferActions(m),read=createReadModel(m,{enableUnified:true});let seq=0;
 const request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:op.startsWith("actions.")?owner.handle(req):read(req)},req);};
 return{m,owner,request,calls,read};
}
test("mixed bulk actions, lost acknowledgment, short-lived one-use undo and retry",async()=>{
 const a=row(),b=row("media"),c=row("torrent"),x=setup([a,b,c]);let lost=false,queries=0;
 try{
 const {epoch}=await x.request("actions.info"),d=createDesktopTransferActions({epoch,request:async(op,args)=>{const r=await x.request(op,args);if(op==="actions.status")queries++;if(op==="actions.submit"&&args.action==="pause-many"&&!lost){lost=true;throw Error("lost ack");}return r;}});
 const ids=[a.id,b.id,c.id];assert.deepEqual(await d.pauseMany(ids),{count:3,total:3,failed:0});assert.ok(lost&&queries);assert.equal(x.calls.length,3);
 assert.deepEqual(await d.resumeMany(ids),{count:3,total:3,failed:0});
 const p=await d.pause(b.id);assert.ok(p.paused&&p.token);assert.equal(await d.undo(p.token),true);assert.equal(await d.undo(p.token),false);
 assert.equal(await d.cancel(b.id),true);assert.equal(await d.retry(b.id),true);assert.equal(b.status,"queued");await d.close();
 }finally{await x.owner.close();}
});
test("denies sensitive, stale and seeding mutations; read model stays read-only",async()=>{
 const a=row(),secret=row("media",{headers:{"X-API-Key":"secret"}}),privateRow=row("torrent",{privateSession:true}),seed=row("torrent",{status:"processing",stage:"seeding"}),x=setup([a,secret,privateRow,seed]);
 try{
 const {epoch}=await x.request("actions.info"),base={epoch,commandId:randomUUID(),action:"pause",id:a.id,expected:"downloading"};
 for(const id of [secret.id,privateRow.id])await assert.rejects(x.request("actions.submit",{...base,id}),{code:"NOT_FOUND"});
 await assert.rejects(x.request("actions.submit",{...base,expected:"paused"}),{code:"INVALID_REQUEST"});
 await assert.rejects(x.request("actions.submit",{...base,action:"cancel",id:seed.id,expected:"processing"}),{code:"INVALID_REQUEST"});
 await assert.rejects(x.request("actions.submit",{epoch,commandId:randomUUID(),action:"pause-many",targets:[{id:a.id,expected:"downloading"},{id:secret.id,expected:"downloading"}]}),{code:"NOT_FOUND"});
 assert.equal(x.calls.length,0);assert.throws(()=>x.read({op:"actions.info",args:{}}),{code:"NOT_FOUND"});
 x.m.running.set(seed.id,{finishSeeding:async()=>{seed.status="completed";return true;}});
 const args={...base,id:seed.id,expected:"processing",action:"finish-seeding"};await x.request("actions.submit",args);await new Promise(setImmediate);assert.equal((await x.request("actions.submit",args)).state,"applied");
 await assert.rejects(x.request("actions.submit",{...args,action:"cancel"}),{code:"INVALID_REQUEST"});
 }finally{await x.owner.close();}
});
test("stale queued action rejects without mutation; uncertain receipt stays source-free",async()=>{
 const a=row(),x=setup([a]);try{
 const {epoch}=await x.request("actions.info"),args={epoch,commandId:randomUUID(),id:a.id,action:"pause",expected:"downloading"};
 // Direct call, before microtask execution.
 const pending=x.owner.handle({op:"actions.submit",args});assert.equal(pending.state,"pending");a.status="completed";await new Promise(setImmediate);
 assert.equal((await x.request("actions.status",{epoch,commandId:args.commandId})).state,"rejected");assert.equal(x.calls.length,0);
 a.status="downloading";x.m.pause=()=>{throw Error("C:\\private\\secret");};
 const next={...args,commandId:randomUUID()};await x.request("actions.submit",next);await new Promise(setImmediate);const r=await x.request("actions.submit",next);assert.equal(r.state,"uncertain");assert.equal(r.value,null);
 const req=parseRequest({v:1,id:1,op:"actions.submit",args:next});assert.throws(()=>parseReply({v:1,id:1,ok:true,result:{...r,id:randomUUID()}},req),{code:"PROTOCOL_ERROR"});
 }finally{await x.owner.close();}
});
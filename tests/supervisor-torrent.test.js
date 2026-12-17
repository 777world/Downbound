"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrent}=require("../src/main/supervisor/desktop-torrent"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{createReadModel}=require("../src/main/supervisor/read-model"),{validMap}=require("../src/main/supervisor/torrent-wire");
function row(extra={}){return{id:randomUUID(),kind:"torrent",filename:"fixture.bin",createdAt:new Date().toISOString(),status:"downloading",...extra};}
function setup(rows){
 const manager={items:new Map(rows.map(r=>[r.id,r])),running:new Map(),pausedEngines:new Map()};
 const owner=createTorrentControl(manager);let seq=0;
 const request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);};
 return{manager,owner,request};
}
test("torrent read and control are separate from ordinary read model and omit source data",async()=>{
 const good=row({filename:"magnet:?xt=secret",url:"magnet:?xt=private",filePath:"C:\\private\\fixture",torrentTrackers:["https://secret.test"]}),priv=row({privateSession:true}),file=row({kind:"file"}),auth=row({headers:{Cookie:"secret"}});
 const x=setup([good,priv,file,auth]);try{
 const {epoch}=await x.request("torrent.info"),r=await x.request("torrent.get",{epoch,id:good.id});
 assert.equal(r.filename,"Torrent");assert.equal(r.kind,"torrent");assert.doesNotMatch(JSON.stringify(r),/private|secret|magnet:|filePath/);
 for(const item of [priv,file,auth])await assert.rejects(x.request("torrent.get",{epoch,id:item.id}),{code:"NOT_FOUND"});
 assert.throws(()=>createReadModel(x.manager)(parseRequest({v:1,id:1,op:"torrent.get",args:{epoch,id:good.id}})),{code:"NOT_FOUND"});
 for(const args of [{epoch,id:"../file"},{epoch,id:good.id,path:"C:\\secret"}])await assert.rejects(x.request("torrent.get",args),{code:"INVALID_REQUEST"});
 }finally{await x.owner.close();}
});
test("piece maps are bounded, asynchronous, deduplicated and correlated",async()=>{
 const a=row(),b=row(),x=setup([a,b]);let count=0,release;
 x.manager.running.set(a.id,{pieceMap:async()=>{count++;await new Promise(r=>release=r);return{total:2,verified:1,cells:[{total:1,verified:1},{total:1,verified:0}]};}});
 try{
 const {epoch}=await x.request("torrent.info"),q={epoch,id:a.id,queryId:randomUUID()};
 assert.equal((await x.request("torrent.pieces",q)).state,"pending");assert.equal((await x.request("torrent.pieces",q)).state,"pending");assert.equal(count,1);
 await assert.rejects(x.request("torrent.pieces",{...q,id:b.id}),{code:"INVALID_REQUEST"});release();await new Promise(setImmediate);
 const r=await x.request("torrent.pieces",q);assert.equal(r.map.verified,1);
 for(const bad of [{...r.map,verified:2},{...r.map,cells:[{total:2,verified:1}]},{...r.map,cells:[{total:1,verified:2},{total:1,verified:0}]}])assert.equal(validMap(bad),false);
 const req=parseRequest({v:1,id:1,op:"torrent.pieces",args:q});assert.throws(()=>parseReply({v:1,id:1,ok:true,result:{...r,queryId:randomUUID()}},req),{code:"PROTOCOL_ERROR"});
 }finally{await x.owner.close();}
});
test("torrent controls recover receipts and reject stale state, wrong kind and conflicting replay",async()=>{
 const a=row(),x=setup([a]);let calls=0;
 x.manager.pause=async()=>{calls++;a.status="paused";return true;};x.manager.resume=async()=>{a.status="queued";return true;};
 try{
 const {epoch}=await x.request("torrent.info"),p={epoch,id:a.id,commandId:randomUUID(),action:"pause",expected:"downloading"};
 await assert.rejects(x.request("torrent.submit",{...p,expected:"paused"}),{code:"INVALID_REQUEST"});
 await x.request("torrent.submit",p);await new Promise(setImmediate);assert.equal((await x.request("torrent.submit",p)).state,"applied");assert.equal(calls,1);
 await assert.rejects(x.request("torrent.submit",{...p,action:"cancel"}),{code:"INVALID_REQUEST"});
 let lost=false,queries=0;const d=createDesktopTorrent({epoch,request:async(op,args)=>{const r=await x.request(op,args);if(op==="torrent.submit"&&!lost){lost=true;throw Error("lost ack");}if(op==="torrent.status")queries++;return r;}});
 assert.equal(await d.resume(a.id),true);assert.equal(a.status,"queued");assert.ok(lost&&queries>0);
 assert.equal((await x.request("torrent.submit",p)).state,"applied");assert.equal(a.status,"queued");
 }finally{await x.owner.close();}
});
test("seeding can only be finished through current owner engine, with ambiguous outcomes preserved",async()=>{
 const a=row({status:"processing",stage:"seeding"}),x=setup([a]);let calls=0;
 x.manager.running.set(a.id,{finishSeeding:async()=>{calls++;a.status="completed";return true;}});
 try{
 const {epoch}=await x.request("torrent.info"),p={epoch,id:a.id,commandId:randomUUID(),action:"finish-seeding",expected:"processing"};
 await assert.rejects(x.request("torrent.submit",{...p,action:"cancel"}),{code:"INVALID_REQUEST"});
 await x.request("torrent.submit",p);await new Promise(setImmediate);assert.equal((await x.request("torrent.status",{epoch,commandId:p.commandId})).state,"applied");assert.equal(calls,1);
 const b=row({status:"paused"});x.manager.items.set(b.id,b);x.manager.cancel=async()=>{throw Error("private path");};
 const q={epoch,id:b.id,commandId:randomUUID(),action:"cancel",expected:"paused"};await x.request("torrent.submit",q);await new Promise(setImmediate);assert.equal((await x.request("torrent.status",{epoch,commandId:q.commandId})).state,"uncertain");
 }finally{await x.owner.close();}
});
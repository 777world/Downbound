"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto"),path=require("node:path"),WebSocket=require("ws");
const {temporary}=require("./helpers"),{browsers,CHROMIUM_ID,FIREFOX_ID}=require("../src/main/browser-integration/catalog"),{startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime"),{createSupervisorHandlers}=require("../src/main/supervisor/desktop-ipc"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{project,createBrowserReview}=require("../src/main/supervisor/browser-review");
function message(socket,payload){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.off("message",receive);reject(Error("Bridge response timed out"));},5000);function receive(raw){const m=JSON.parse(raw);if(m.type==="theme"||m.type==="pong")return;clearTimeout(timer);socket.off("message",receive);resolve(m);}socket.on("message",receive);socket.send(JSON.stringify(payload));});}
test("all nine authenticated browser identities restore public media reviews after desktop reconnect and dismiss once",async t=>{
 const root=await temporary(t,"db-review-"),sockets=[];let owner,desktop,seq=0,lost=false,queries=0;
 try{
 owner=await startIsolatedOwner({profile:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false});
 const s=owner.services,port=s.wsServer.status().port;
 const request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args}),r=parseReply({v:1,id:req.id,ok:true,result:owner.runtime.handle(req)},req);if(op==="review.status")queries++;if(op==="review.submit"&&!lost){lost=true;throw Error("lost acknowledgment");}return r;};
 desktop=await createDesktopRuntime({request,heartbeatMs:0});assert.equal((await desktop.review.list()).rows.length,0);
 const start=performance.now();
 for(const b of browsers){
  const socket=new WebSocket("ws://127.0.0.1:"+port);sockets.push(socket);await new Promise((r,j)=>{socket.once("open",r);socket.once("error",j);});
  assert.equal((await message(socket,{type:"authenticate",token:s.identity.clientTokens[b.id]})).success,true);
  assert.equal((await message(socket,{type:"hello",browserId:b.id,extensionId:b.family==="firefox"?FIREFOX_ID:CHROMIUM_ID,protocol:2})).connected,true);
  const result=await message(socket,{type:"download",url:"https://www.youtube.com/watch?v=abcdefghijk",kind:"media",transferId:randomUUID()});assert.equal(result.success,true,b.id);
 }
 assert.equal(s.pendingBrowserRequests.length,9);
 await desktop.close();desktop=null;desktop=await createDesktopRuntime({request,heartbeatMs:0});
 const h=createSupervisorHandlers({runtime:desktop,bootstrap:()=>({settings:{}})}),boot=await h["app:bootstrap"]();
 assert.equal(boot.pendingRequests.length,9);assert.deepEqual(boot.pendingRequests.map(r=>r.source),browsers.map(b=>b.id));
 assert.doesNotMatch(JSON.stringify(boot.pendingRequests),/sessionId|transferId|headers|cookieJar/);
 const elapsed=performance.now()-start;
 for(const r of boot.pendingRequests)assert.deepEqual(await h["browser:ack-request"](r.id),{found:true});
 assert.equal(s.pendingBrowserRequests.length,0);assert.equal((await desktop.review.list()).rows.length,0);assert.equal(s.manager.items.size,0);assert.ok(lost&&queries>0);
 t.diagnostic(JSON.stringify({browserIdentities:9,reviewsRecovered:9,elapsedMs:elapsed,receiptQueries:queries,duplicateDownloads:0}));
 }finally{for(const socket of sockets)socket.terminate();await desktop?.close();await owner?.close();}
});
test("review rejects private and retained copies, and binds acknowledgment receipts",async()=>{
 const r={id:randomUUID(),kind:"media",source:"helium",url:"https://youtu.be/abcdefghijk",createdAt:Date.now(),sessionId:"secret",transferId:"secret"};
 const excluded=[{privateSession:true},{intercepted:true},{retainsBrowserCopy:true},{cookieJar:[{}]},{headers:{Authorization:"secret"}},{playback:{}},{websiteAttribution:{}},{url:"https://www.youtube.com/watch?v=abcdefghijk&token=secret"},{source:"unknown"}].map(x=>({...r,id:randomUUID(),...x}));
 const pending=[r,...excluded];let calls=0;const c=createBrowserReview({pendingBrowserRequests:pending,ackBrowserRequest:async id=>{calls++;pending.splice(pending.findIndex(x=>x.id===id),1);return{found:true};}});
 try{
 assert.equal(project(r).url,"https://www.youtube.com/watch?v=abcdefghijk");
 const list=c.handle({op:"review.list",args:{}});assert.equal(list.rows.length,1);assert.equal(list.restricted,excluded.length);assert.doesNotMatch(JSON.stringify(list),/secret/);
 const {epoch}=c.handle({op:"review.info",args:{}}),args={epoch,commandId:randomUUID(),id:r.id};
 for(const x of excluded)assert.throws(()=>c.handle({op:"review.submit",args:{...args,id:x.id}}),{code:"NOT_FOUND"});
 assert.equal(c.handle({op:"review.submit",args}).state,"pending");await new Promise(setImmediate);
 assert.equal(c.handle({op:"review.submit",args}).state,"applied");assert.equal(calls,1);
 assert.throws(()=>c.handle({op:"review.submit",args:{...args,id:excluded[0].id}}),{code:"INVALID_REQUEST"});
 assert.throws(()=>require("../src/main/supervisor/read-model").createReadModel({items:new Map()})({op:"review.list",args:{}}),{code:"NOT_FOUND"});
 }finally{await c.close();}
});
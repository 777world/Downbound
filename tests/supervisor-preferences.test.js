"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises"),WebSocket=require("ws");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers"),{startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime"),{createSupervisorHandlers}=require("../src/main/supervisor/desktop-ipc"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{keys}=require("../src/main/supervisor/preferences"),{CHROMIUM_ID}=require("../src/main/browser-integration/catalog");
function send(socket,msg){return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{socket.off("message",receive);reject(Error("No reply"));},5000);function receive(raw){const r=JSON.parse(raw);if(r.type==="theme")return;clearTimeout(timeout);socket.off("message",receive);resolve(r);}socket.on("message",receive);socket.send(JSON.stringify(msg));});}
test("owner settings apply live, survive restart, and recover lost acknowledgment without duplicate mutation",async t=>{
 const root=await temporary(t,"db-preferences-"),fixture=await fixtureServer(t,{size:1024*1024}),opts={profile:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false};
 let owner,desktop,socket,seq=0,lost=false,statusQueries=0;
 const request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args}),r=parseReply({v:1,id:req.id,ok:true,result:owner.runtime.handle(req)},req);if(op==="preferences.status")statusQueries++;if(op==="preferences.submit"&&!lost){lost=true;throw Error("lost response");}return r;};
 try{
 owner=await startIsolatedOwner(opts);desktop=await createDesktopRuntime({request,heartbeatMs:0});
 const handlers=createSupervisorHandlers({runtime:desktop,bootstrap:()=>({settings:{defaultDownloadPath:opts.downloadPath,theme:"contrast"}})});
 const s=owner.services,port=s.wsServer.status().port;
 socket=new WebSocket("ws://127.0.0.1:"+port);await new Promise((r,j)=>{socket.once("open",r);socket.once("error",j);});
 assert.equal((await send(socket,{type:"authenticate",token:s.identity.clientTokens.helium})).success,true);
 assert.equal((await send(socket,{type:"hello",browserId:"helium",extensionId:CHROMIUM_ID,protocol:2})).connected,true);
 const initial=await desktop.preferences.get();assert.equal(Object.keys(initial).length,keys.length);assert.ok(!Object.hasOwn(initial,"defaultDownloadPath"));
 const set=(key,value)=>handlers["settings:set"]({key,value});
 const started=performance.now();await set("autoStartDownloads",false);assert.ok(lost&&statusQueries>0);
 const changeMs=performance.now()-started;
 await set("theme","graphite");await set("maxConcurrentDownloads",2);
 const closed=new Promise(r=>socket.once("close",r));await set("browserIntegrationEnabled",false);await closed;socket=null;
 assert.equal((await desktop.browser.status()).enabled,false);
 assert.equal((await handlers["app:bootstrap"]()).settings.theme,"graphite");
 assert.equal(s.manager.settings.maxConcurrentDownloads,2);
 for(const [key,value] of [["defaultDownloadPath",root],["vpnKillSwitch",{}],["maxConcurrentDownloads",0],["unknown",true]])await assert.rejects(set(key,value),/not migrated|invalid/);
 const id=await desktop.jobs.add({url:fixture.url+"/file.bin",filename:"fixture.bin"});
 assert.equal(s.manager.requireItem(id).status,"paused");assert.equal(fixture.state.requests.length,0);
 assert.equal(await desktop.actions.resume(id),true);await waitFor(()=>s.manager.requireItem(id).status==="completed",15000);
 assert.equal(checksum(await fs.readFile(s.manager.requireItem(id).filePath)),checksum(fixture.state.data));
 await desktop.close();desktop=null;await owner.close();owner=null;
 owner=await startIsolatedOwner(opts);desktop=await createDesktopRuntime({request,heartbeatMs:0});const restored=await desktop.preferences.get();
 assert.equal(restored.autoStartDownloads,false);assert.equal(restored.theme,"graphite");assert.equal(restored.maxConcurrentDownloads,2);assert.equal(restored.browserIntegrationEnabled,false);
 assert.equal((await desktop.browser.status()).enabled,false);await desktop.preferences.set("browserIntegrationEnabled",true);assert.equal((await desktop.browser.status()).enabled,true);
 t.diagnostic(JSON.stringify({migratedKeys:keys.length,changeMs,statusQueries,hashMatch:true,settingsPersisted:true,browserDisconnect:true}));
 }finally{socket?.terminate();await desktop?.close();await owner?.close();}
});
test("preferences receipts bind key and value; legacy read model denies writes",async()=>{
 const {createPreferences}=require("../src/main/supervisor/preferences"),{defaults}=require("../src/main/settings/schema");const values=defaults(path.resolve("out"));let count=0;
 const c=createPreferences({getAll:()=>values,set:async(k,v)=>{count++;values[k]=v;}});
 try{const {epoch}=c.handle({op:"preferences.info",args:{}}),args={epoch,commandId:randomUUID(),key:"theme",value:"graphite"};
 assert.equal(c.handle({op:"preferences.submit",args}).state,"pending");await new Promise(setImmediate);assert.equal(c.handle({op:"preferences.submit",args}).state,"applied");assert.equal(count,1);
 assert.throws(()=>c.handle({op:"preferences.submit",args:{...args,value:"contrast"}}),{code:"INVALID_REQUEST"});
 assert.throws(()=>c.handle({op:"preferences.submit",args:{...args,commandId:randomUUID(),key:"defaultDownloadPath",value:path.resolve("private")}}),{code:"INVALID_REQUEST"});
 const req=parseRequest({v:1,id:1,op:"preferences.submit",args});assert.throws(()=>parseReply({v:1,id:1,ok:true,result:{epoch,commandId:args.commandId,state:"applied",key:"language"}},req),{code:"PROTOCOL_ERROR"});
 assert.throws(()=>require("../src/main/supervisor/read-model").createReadModel({items:new Map()})({op:"preferences.get",args:{}}),{code:"NOT_FOUND"});
 }finally{await c.close();}
});
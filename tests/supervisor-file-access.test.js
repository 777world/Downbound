"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers"),{startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime"),{createSupervisorHandlers}=require("../src/main/supervisor/desktop-ipc"),{createDesktopDialogs}=require("../src/main/supervisor/desktop-dialogs"),{createDesktopDestinations}=require("../src/main/supervisor/desktop-destinations"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{verifyOutput,createFileAccess}=require("../src/main/supervisor/file-access");
test("approved folder grants and actual completed download reveal, open confirmation, history removal and persistence",async t=>{
 const root=await temporary(t),dest=path.join(root,"selected"),other=path.join(root,"unapproved");await fs.mkdir(dest);await fs.mkdir(other);
 const f=await fixtureServer(t,{size:1024*1024}),opts={profile:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false};
 let owner,desktop,dialogs,seq=0,confirm=false,lost=false,queries=0;const shellCalls=[];
 const request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args}),r=parseReply({v:1,id:req.id,ok:true,result:owner.runtime.handle(req)},req);if(op==="files.status")queries++;if(op==="files.submit"&&args.action==="forget"&&!lost){lost=true;throw Error("lost ack");}return r;};
 const ui={showOpenDialog:async()=>({canceled:false,filePaths:[dest]}),showMessageBox:async()=>({response:confirm?1:0})};
 try{
 owner=await startIsolatedOwner(opts);
 dialogs=createDesktopDialogs({dialog:ui,mainWindow:()=>null});
 const destinations=createDesktopDestinations({dialogs,approveTorrentDestination:async folder=>(await request("destinations.torrent",{folder})).grant,approveQueueDestination:async(queueId,folder)=>(await request("destinations.queue",{queueId,folder})).grant});
 desktop=await createDesktopRuntime({request,heartbeatMs:0,dialogs,fileShell:{dialog:ui,mainWindow:()=>null,shell:{showItemInFolder:p=>shellCalls.push(["reveal",p]),openPath:async p=>{shellCalls.push(["open",p]);return "";}}}});
 const h=createSupervisorHandlers({runtime:desktop,dialogs,bootstrap:()=>({settings:{}})});
 const q=await desktop.queues.create({name:"Approved folder"});
 assert.equal(h["destinations.queue"],undefined);
 await assert.rejects(request("destinations.torrent",{folder:path.join(root,"missing")}),{code:"NOT_FOUND"});
 await assert.rejects(request("destinations.queue",{folder:dest,queueId:"default"}),{code:"INVALID_REQUEST"});
 await assert.rejects(desktop.queues.update({id:q.id,settings:{priority:1,defaultDownloadPath:other,destinationRules:{}}}),/picker/);
 await h["dialog:select-folder"]();
 await desktop.queues.update({id:q.id,settings:{priority:1,defaultDownloadPath:dest,destinationRules:{}}});
 await assert.rejects(desktop.queues.update({id:q.id,settings:{priority:1,defaultDownloadPath:dest,destinationRules:{}}}),/picker/);
 await h["dialog:select-folder"]();assert.match(await destinations.resolveTorrentDestination(dest),/^[a-f0-9-]{36}$/i);
 await assert.rejects(destinations.resolveTorrentDestination(dest),/picker/);
 const id=await desktop.jobs.add({url:f.url+"/file.bin",filename:"fixture.bin",queueId:q.id,startImmediately:true});
 await waitFor(()=>owner.services.manager.requireItem(id).status==="completed",15000);
 const file=owner.services.manager.requireItem(id).filePath;assert.equal(path.dirname(file),await fs.realpath(dest));assert.equal(checksum(await fs.readFile(file)),checksum(f.state.data));
 const start=performance.now();assert.deepEqual(await h["download:open-folder"](id),{opened:true});assert.deepEqual(await h["download:open-file"](id),{opened:false});confirm=true;assert.deepEqual(await h["download:open-file"](id),{opened:true});const shellMs=performance.now()-start;
 assert.deepEqual(shellCalls,[["reveal",file],["open",file]]);
 assert.throws(()=>h["download:remove"]({id,deleteFile:true}),/invalid options/);
 assert.equal(await h["download:remove"]({id,deleteFile:false}),true);assert.ok(lost&&queries);assert.equal(desktop.library.get(id),null);assert.equal(checksum(await fs.readFile(file)),checksum(f.state.data));
 await desktop.close();desktop=null;await owner.close();owner=null;owner=await startIsolatedOwner(opts);assert.equal(owner.services.manager.items.has(id),false);assert.equal(checksum(await fs.readFile(file)),checksum(f.state.data));
 t.diagnostic(JSON.stringify({bytes:f.state.data.length,shellMs,receiptQueries:queries,lostAckRecovered:lost,historyRemoved:true,outputPreserved:true,destinationVerified:true}));
 }finally{dialogs?.close();await desktop?.close();await owner?.close();}
});
test("file access refuses outside paths, directories, restricted transfers and destructive request options",async t=>{
 const root=await temporary(t),folder=path.join(root,"folder"),outside=path.join(root,"outside.bin");await fs.mkdir(folder);await fs.writeFile(outside,"fixture");
 await assert.rejects(verifyOutput({savePath:folder,filePath:outside}),/unavailable/);
 await assert.rejects(verifyOutput({savePath:root,filePath:folder}),/unavailable/);
 const item={id:randomUUID(),kind:"file",filename:"file.bin",url:"https://example.test/file",createdAt:new Date().toISOString(),status:"completed",privateSession:true};
 const manager={items:new Map([[item.id,item]]),running:new Map()},c=createFileAccess(manager);
 try{const {epoch}=c.handle({op:"files.info",args:{}}),args={epoch,commandId:randomUUID(),id:item.id,action:"locate"};
 assert.throws(()=>c.handle({op:"files.submit",args}),{code:"NOT_FOUND"});assert.throws(()=>c.handle({op:"files.submit",args:{...args,action:"forget",deleteFile:true}}),{code:"INVALID_REQUEST"});
 }finally{await c.close();}
});

test("file identity is lossless over Windows uint64 identifiers",async t=>{
 const {validResult}=require("../src/main/supervisor/file-access"),root=await temporary(t),file=path.join(root,"file.bin");await fs.writeFile(file,"test");
 const identity=await verifyOutput({savePath:root,filePath:file}),stat=await fs.lstat(file,{bigint:true});
 assert.equal(identity.ino,String(stat.ino));assert.equal(identity.dev,String(stat.dev));
 const result={epoch:randomUUID(),commandId:randomUUID(),id:randomUUID(),action:"locate",state:"applied",value:{file,dev:"2864798923",ino:"18446744073709551615"}};
 assert.equal(validResult("files.status",result),true);
 for(const ino of ["18446744073709551616","01","-1",Number.MAX_SAFE_INTEGER+1])assert.equal(validResult("files.status",{...result,value:{...result.value,ino}}),false);
});

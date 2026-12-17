"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {temporary}=require("./helpers"),{createDesktopDialogs}=require("../src/main/supervisor/desktop-dialogs"),{createSupervisorHandlers,registerSupervisorIpc}=require("../src/main/supervisor/desktop-ipc"),{installRendererSecurity}=require("../src/main/renderer-security");
test("native picker stages only selected metadata, not a later replacement, and consumes approval once",async t=>{
 const root=await temporary(t),file=path.join(root,"fixture.torrent"),other=path.join(root,"other.torrent"),bytes=Buffer.from("approved metadata");await fs.writeFile(file,bytes);await fs.writeFile(other,"other");
 const dialogs=createDesktopDialogs({dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[file]})},mainWindow:()=>null});
 try{
 await assert.rejects(dialogs.readApprovedMetadata(file),/picker/);
 assert.equal(await dialogs.selectTorrent(),file);
 await assert.rejects(dialogs.readApprovedMetadata(other),/picker/);
 await fs.writeFile(file,"replacement");
 assert.deepEqual(await dialogs.readApprovedMetadata(file),bytes);
 await assert.rejects(dialogs.readApprovedMetadata(file),/picker/);
 }finally{dialogs.close();}
});
test("expired, canceled, oversized and non-torrent selections cannot authorize reads",async t=>{
 const root=await temporary(t),file=path.join(root,"fixture.torrent"),large=path.join(root,"large.torrent"),wrong=path.join(root,"other.bin");await fs.writeFile(file,"ok");await fs.writeFile(wrong,"ok");const h=await fs.open(large,"w");await h.truncate(16*1024*1024+1);await h.close();
 let chosen=file,canceled=false,now=0;const dialogs=createDesktopDialogs({dialog:{showOpenDialog:async()=>({canceled,filePaths:[chosen]})},mainWindow:()=>null,now:()=>now});
 try{
 await dialogs.selectTorrent();now=120001;await assert.rejects(dialogs.readApprovedMetadata(file),/picker/);
 await dialogs.selectTorrent();canceled=true;assert.equal(await dialogs.selectTorrent(),null);await assert.rejects(dialogs.readApprovedMetadata(file),/picker/);
 canceled=false;chosen=large;await assert.rejects(dialogs.selectTorrent(),/selected torrent/);
 chosen=wrong;await assert.rejects(dialogs.selectTorrent(),/selected torrent/);
 }finally{dialogs.close();}
});
function fixture(){
 const a={id:randomUUID(),kind:"file",status:"downloading"},b={id:randomUUID(),kind:"media",status:"paused"},c={id:randomUUID(),kind:"torrent",status:"processing",stage:"seeding"},rows=[a,b,c],calls=[];
 const record=(name,value)=>async(...args)=>{calls.push([name,...args]);return value;};
 const actions={pause:record("pause",{paused:true,token:null}),pauseMany:record("pauseMany",{count:1,total:1,failed:0}),resumeMany:record("resumeMany",{count:1,total:1,failed:0}),resume:record("resume",true)};
 const runtime={library:{snapshot:()=>rows},actions,jobs:{add:record("add","id")},intake:{add:record("torrentAdd","id"),inspect:record("inspect",{})},media:{download:record("mediaDownload","media"),analyze:record("analyze",{}),cancel:record("cancelAnalysis",true)},torrent:{},queues:{list:record("queues",[])},rss:{list:record("rss",[])},refresh:record("refresh")};
 const options={runtime,dialogs:{selectTorrent:record("picker","approved")},bootstrap:()=>({downloads:["old"],version:"test"}),localHandlers:{"browser:bridge-status":()=>({running:false})}};
 return{a,b,c,rows,calls,options};
}
test("IPC routes exact supported actions, preserves response shape and never falls back to legacy mutations",async()=>{
 const x=fixture(),h=createSupervisorHandlers(x.options);
 assert.deepEqual((await h["app:bootstrap"]()).downloads,x.rows);
 assert.equal(await h["download:pause"](x.a.id),true);
 assert.deepEqual(await h["download:pause-undoable"](x.a.id),{paused:true,token:null});
 assert.deepEqual(await h["download:pause-all"]({kind:"all"}),{count:1,total:1,failed:0});assert.deepEqual(x.calls.at(-1),["pauseMany",[x.a.id]]);
 await h["download:resume-all"]({kind:"media"});assert.deepEqual(x.calls.at(-1),["resumeMany",[x.b.id]]);
 assert.throws(()=>h["download:pause-all"]({ids:[randomUUID()]}),/invalid options/);
 assert.throws(()=>h["download:pause-all"]({kind:"all",deleteFiles:true}),/invalid options/);
 assert.equal(await h["media:download"]({analysisId:"fixture"}),"media");assert.deepEqual(x.calls.at(-1),["refresh"]);
 assert.equal(h["download:remove"],undefined);assert.equal(h["browser:commit-request"],undefined);assert.equal(h["settings:set"],undefined);
 assert.throws(()=>createSupervisorHandlers({...x.options,localHandlers:{"download:add":()=>{}}}),/invalid options/);
});
test("registration checks the trusted main frame and disposes only registered channels",async()=>{
 const x=fixture(),map=new Map(),ipcMain={handle:(k,v)=>{if(map.has(k))throw Error("duplicate");map.set(k,v);},removeHandler:k=>map.delete(k)};
 const url="file:///C:/fixture/index.html",frame={url},contents={mainFrame:frame,getURL:()=>url,isDestroyed:()=>false,session:{setPermissionRequestHandler(){},setPermissionCheckHandler(){},setDevicePermissionHandler(){},setDisplayMediaRequestHandler(){}},on(){},setWindowOpenHandler(){}},win={webContents:contents,isDestroyed:()=>false};
 installRendererSecurity(contents,url);
 const dispose=registerSupervisorIpc({...x.options,ipcMain,mainWindow:()=>win});
 const fn=map.get("download:add");
 assert.throws(()=>fn({sender:contents,senderFrame:{url}},{}),/Untrusted/);
 assert.equal(await fn({sender:contents,senderFrame:frame},{}),"id");
 dispose();dispose();assert.equal(map.size,0);assert.throws(()=>fn({sender:contents,senderFrame:frame},{}),/Untrusted/);
 map.set("download:get-all",()=>null);assert.throws(()=>registerSupervisorIpc({...x.options,ipcMain,mainWindow:()=>win}),/duplicate/);assert.deepEqual([...map.keys()],["download:get-all"]);
});

test("folder picker grants bounded read-only storage queries, not arbitrary path access",async t=>{
 const root=await temporary(t),folder=path.join(root,"chosen"),other=path.join(root,"other");await fs.mkdir(folder);await fs.mkdir(other);
 let now=0,canceled=false;const dialogs=createDesktopDialogs({mainWindow:()=>null,now:()=>now,dialog:{showOpenDialog:async()=>({canceled,filePaths:[folder]})}});
 try{
 await assert.rejects(dialogs.freeSpace(folder),/picker/);
 assert.equal(await dialogs.selectFolder(),folder);assert.ok(await dialogs.freeSpace(folder)>0);
 await assert.rejects(dialogs.freeSpace(other),/picker/);
 now=120001;await assert.rejects(dialogs.freeSpace(folder),/picker/);
 canceled=true;assert.equal(await dialogs.selectFolder(),null);
 await assert.rejects(dialogs.freeSpace(folder),/picker/);
 }finally{dialogs.close();}
});
test("IPC channel inventory accounts for every preload operation without enabling deferred operations",async()=>{
 const x=fixture(),h=createSupervisorHandlers(x.options),source=await fs.readFile(path.resolve("src/main/preload.js"),"utf8");
 const channels=[...source.split("const events")[0].matchAll(/"([^"]+:[^"]+)"/g)].map(m=>m[1]);
 assert.equal(new Set(channels).size,channels.length);assert.ok(Object.keys(h).every(k=>channels.includes(k)));
 const deferred=channels.filter(k=>!Object.hasOwn(h,k));
 assert.ok(deferred.includes("browser:commit-request")&&deferred.includes("download:open-file")&&deferred.includes("settings:set"));
 assert.throws(()=>createSupervisorHandlers({...x.options,localHandlers:{"storage:free-space":()=>1}}),/invalid options/);
});


test("registered IPC rejects extra arguments and untrusted window actions; disposal removes listeners",async()=>{
 const x=fixture(),map=new Map(),events=new Map(),ipcMain={handle:(k,v)=>map.set(k,v),removeHandler:k=>map.delete(k),on:(k,v)=>events.set(k,v),removeListener:(k,v)=>{if(events.get(k)===v)events.delete(k);}};
 const url="file:///C:/fixture/index.html",frame={url},contents={mainFrame:frame,getURL:()=>url,isDestroyed:()=>false,session:{setPermissionRequestHandler(){},setPermissionCheckHandler(){},setDevicePermissionHandler(){},setDisplayMediaRequestHandler(){}},on(){},setWindowOpenHandler(){}};
 let minimized=0,maximized=false,closed=0;
 const win={webContents:contents,isDestroyed:()=>false,minimize(){minimized++;},isMaximized:()=>maximized,maximize(){maximized=true;},unmaximize(){maximized=false;},close(){closed++;}};
 installRendererSecurity(contents,url);
 const trusted={sender:contents,senderFrame:frame},untrusted={sender:contents,senderFrame:{url}};
 const dispose=registerSupervisorIpc({...x.options,ipcMain,mainWindow:()=>win});
 assert.throws(()=>map.get("download:get-all")(trusted,{}),/invalid options/);
 assert.throws(()=>map.get("download:add")(trusted),/invalid options/);
 assert.throws(()=>map.get("download:add")(trusted,{},{}),/invalid options/);
 events.get("window:minimize")(untrusted);assert.equal(minimized,0);
 events.get("window:minimize")(trusted);assert.equal(minimized,1);
 events.get("window:maximize")(trusted);assert.equal(maximized,true);
 events.get("window:maximize")(trusted);assert.equal(maximized,false);
 events.get("window:close")(trusted);assert.equal(closed,1);
 const retired=events.get("window:close");dispose();retired(trusted);assert.equal(closed,1);
 assert.equal(map.size,0);assert.equal(events.size,0);
});

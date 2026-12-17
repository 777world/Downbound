"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),fs=require("node:fs/promises"),path=require("node:path");
const {createServices}=require("../src/main/services"),{temporary,fixtureServer,waitFor,checksum}=require("./helpers");
const dotnet=process.env.QA_TRAY_DOTNET,dll=process.env.QA_TRAY_DLL;
test("native tray opens separate Electron clients without interrupting isolated transfer ownership",{skip:process.platform!=="win32"||!dotnet||!dll,timeout:65000},async t=>{
 const root=await temporary(t,"downbound-tray-test-"),clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);
 const fixture=await fixtureServer(t,{size:32*1024*1024,delay:70});
 const services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0});
 const tray=spawn(dotnet,[dll,require("electron"),path.join(__dirname,"fixtures/tray-electron-client.cjs"),path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const events=[];let pending="",stderr="";
 tray.stdout.on("data",chunk=>{pending+=chunk.toString();let i;while((i=pending.indexOf("\n"))>=0){const line=pending.slice(0,i).trim();pending=pending.slice(i+1);if(line)events.push(JSON.parse(line));}});
 tray.stderr.on("data",chunk=>stderr=(stderr+chunk).slice(-4096));tray.stdin.on("error",()=>{});
 const done=new Promise((resolve,reject)=>{tray.once("error",reject);tray.once("close",resolve)});done.catch(()=>{});
 const event=async(state,launches)=>{await waitFor(()=>events.some(x=>x.state===state&&(launches===undefined||x.launches===launches))||tray.exitCode!==null,15000,state);const match=events.find(x=>x.state===state&&(launches===undefined||x.launches===launches));assert.ok(match,"Missing event "+state+" "+stderr);return match;};
 const command=cmd=>tray.stdin.write(cmd+"\n");
 try{
  const ready=await event("ready");assert.equal(ready.pid,tray.pid);
  const id=await services.manager.addDownload({url:fixture.url+"/file.bin",startImmediately:true});
  await waitFor(()=>services.manager.requireItem(id).status==="downloading",10000);
  command("show");const first=await event("launched",1);command("show");assert.equal((await event("already-running",1)).pid,first.pid);
  command("quit");await event("quit-busy",1);
  const idle=await event("client-closed",1);assert.ok(idle.workingSetBytes>0&&idle.privateBytes>0);const report=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.equal(report.pid,first.pid);assert.equal(report.ready,true);
  assert.equal(services.manager.requireItem(id).status,"downloading","Fixture must remain active after first Electron exit");
  assert.equal(tray.exitCode,null);
  await waitFor(()=>["completed","failed"].includes(services.manager.requireItem(id).status),25000,"transfer completes without Electron client");
  const item=services.manager.requireItem(id);assert.equal(item.status,"completed");
  const bytes=await fs.readFile(item.filePath);assert.equal(checksum(bytes),checksum(fixture.state.data));
  command("show");const second=await event("launched",2);assert.notEqual(first.pid,second.pid);
  await event("client-closed",2);
  assert.equal(JSON.parse(await fs.readFile(path.join(clientRoot,"client-2.json"),"utf8")).pid,second.pid);
  command("quit");await event("quit-request",2);assert.equal(await done,0,stderr);
  assert.equal(services.manager.requireItem(id).status,"completed");
  t.diagnostic(JSON.stringify({bytes:bytes.length,sha256:checksum(bytes),nativeTray:true,distinctElectronClients:true,duplicateLaunchBlocked:true,busyQuitRejected:true,completedWithoutElectron:true,quitRequestOnly:true,trayHelperWorkingSetMiB:idle.workingSetBytes/1048576,trayHelperPrivateMiB:idle.privateBytes/1048576}));
 }finally{if(tray.exitCode===null)tray.kill();await done.catch(()=>{});await services.close();}
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{fork,spawn,execFileSync}=require("node:child_process");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers");
const dotnet=process.env.QA_TRAY_DOTNET,trayDll=process.env.QA_TRAY_DLL,pipeDll=process.env.QA_PIPE_DLL,vaultDll=process.env.QA_VAULT_DLL;
const nativeExe=process.env.QA_NATIVE_HELPER_EXE;
const enabled=process.platform==="win32"&&!!dotnet&&!!pipeDll&&!!vaultDll&&!!nativeExe;
function processDone(child){const p=new Promise((resolve,reject)=>{child.once("error",reject);child.once("close",resolve)});p.catch(()=>{});return p;}
function sample(pids){
 const cmd="$all=@(Get-CimInstance Win32_Process);$ids=@("+pids.join(",")+");do{$n=$ids.Count;$ids=@($ids+@($all|Where-Object {$ids -contains $_.ParentProcessId}|Select-Object -ExpandProperty ProcessId)|Sort-Object -Unique)}while($ids.Count -gt $n);@(Get-Process -Id $ids -ErrorAction Stop|Select Id,ProcessName,WorkingSet64,PrivateMemorySize64)|ConvertTo-Json -Compress";
 const rows=JSON.parse(execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",cmd],{encoding:"utf8",windowsHide:true,timeout:5000}));
 assert.ok(pids.every(id=>rows.some(row=>row.Id===id)));assert.ok(!rows.some(row=>row.ProcessName.toLowerCase()==="electron"),"No Electron process may remain in the measured tree");return{processes:rows,workingSetMiB:rows.reduce((n,x)=>n+x.WorkingSet64,0)/1048576,privateMiB:rows.reduce((n,x)=>n+x.PrivateMemorySize64,0)/1048576};
}
test("composed runtime survives desktop exit and reconnect using real independent transfer owner",{skip:!enabled,timeout:65000},async t=>{
 const root=await temporary(t,"downbound-integrated-"),clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);
 const historyCount=Number(process.env.QA_INTEGRATED_HISTORY||0);assert.ok([0,20000].includes(historyCount));
 if(historyCount){const {MARKER,CONTENT}=require("../src/main/supervisor/owner-startup");await fs.mkdir(path.join(root,"owner"));await fs.writeFile(path.join(root,"owner",MARKER),CONTENT,{flag:"wx"});const {Database}=require("../src/main/database/database"),{DownloadsRepo}=require("../src/main/database/downloads-repo");const db=new Database(path.join(root,"owner"));await db.initialize();try{const repo=new DownloadsRepo(db);for(let i=0;i<historyCount;i+=1000)repo.saveProgressBatch(Array.from({length:1000},(_,j)=>({id:"fixture-"+(i+j),filename:"fixture-"+(i+j)+".bin",url:"https://example.test/file/"+(i+j),savePath:path.join(root,"out"),status:"completed",kind:"file",totalSize:1024,downloadedSize:1024,createdAt:new Date(1700000000000+(i+j)*1000).toISOString()})));}finally{db.close();}}
 const fixture=await fixtureServer(t,{size:48*1024*1024,delay:100});
 const owner=fork(path.join(__dirname,"fixtures/composed-native-owner.cjs"),[root,fixture.url+"/file.bin",dotnet,pipeDll,vaultDll,nativeExe,require("electron")],{silent:true,execArgv:[]});
 const messages=[];owner.on("message",m=>messages.push(m));owner.stdout.resume();owner.stderr.resume();const ownerDone=processDone(owner);
 let tray,trayDone,stderr="";
 const message=async type=>{await waitFor(()=>messages.some(x=>x.type===type)||owner.exitCode!==null,15000,type);const m=messages.find(x=>x.type===type);assert.ok(m,"Missing owner event "+type);return m;};
 try{
  const ready=await message("ready");assert.equal(ready.ownerPid,owner.pid);assert.equal(await fs.readFile(path.join(root,"owner","supervisor-owner.lock"),"utf8"),String(owner.pid));assert.throws(()=>require("../src/main/settings/profile-path").assertDesktopProfile(path.join(root,"owner")),{code:"SUPERVISOR_PROFILE_RESERVED"});
  const event=async(state,launches)=>{await waitFor(()=>messages.some(x=>x.type===(state==="quit-request"?"tray":state==="quit-busy"?"owner-policy":"renderer")&&x.event===state&&(launches===undefined||x.launches===launches))||owner.exitCode!==null,15000,state);const m=messages.find(x=>x.type===(state==="quit-request"?"tray":state==="quit-busy"?"owner-policy":"renderer")&&x.event===state&&(launches===undefined||x.launches===launches));assert.ok(m,"Missing lifecycle event "+state);return m;};
  const command=type=>owner.send({type});
  command("show");const first=await event("launched",1);command("show");assert.equal((await event("already-running",1)).pid,first.pid);command("quit");await event("quit-busy",1);await event("client-closed",1);
  const a=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.equal(a.pid,first.pid);assert.equal(a.ownerPid,owner.pid);assert.equal(a.pipePid,ready.pipePid);assert.equal(a.transfer.id,ready.id);assert.equal(a.transfer.status,"downloading");assert.equal(owner.exitCode,null);assert.ok(!messages.some(m=>m.type==="terminal"),"Transfer should remain active after client exit");
  const terminal=await message("terminal");assert.equal(terminal.status,"completed");assert.equal(terminal.bytes,fixture.state.data.length);
  const output=await fs.readFile(path.join(root,"out","server-file.bin"));assert.equal(checksum(output),checksum(fixture.state.data));
  await new Promise(r=>setTimeout(r,6500));const measured=sample([owner.pid,ready.pipePid]);
  command("show");const second=await event("launched",2);await event("client-closed",2);
  const b=JSON.parse(await fs.readFile(path.join(clientRoot,"client-2.json"),"utf8"));assert.notEqual(first.pid,second.pid);assert.equal(b.pid,second.pid);assert.equal(b.ownerPid,owner.pid);assert.equal(b.pipePid,ready.pipePid);assert.equal(b.transfer.id,ready.id);assert.equal(b.transfer.status,"completed");assert.equal(b.transfer.downloadedSize,output.length);
  assert.ok(messages.filter(m=>m.type==="query").length>=20);assert.equal(a.queueId,b.queueId);assert.equal(a.queueCount,1);assert.equal(b.queueCount,2);assert.deepEqual(a.errors,[]);assert.deepEqual(b.errors,[]);
  command("quit");await event("quit-request");assert.equal((await message("broker-exit")).code,0);
  owner.send({type:"stop"});assert.equal(await ownerDone,0);await assert.rejects(fs.stat(path.join(root,"owner","supervisor-owner.lock")),{code:"ENOENT"});
  t.diagnostic(JSON.stringify({bytes:output.length,sha256:checksum(output),sameOwner:true,authenticatedReconnect:true,dpapiRendezvous:true,noElectronDuringCompletion:true,gracefulOwnerShutdown:true,historyCount,measured,firstStartupMs:a.startupMs,reconnectStartupMs:b.startupMs,firstQueries:a.queries,secondQueries:b.queries,queuePersisted:true,measurement:"live process tree of owner and consolidated helper after 6.5s idle, before second Electron launch; excludes test harness; prototype only"}));
 }catch(error){for(const i of [1,2])try{t.diagnostic(await fs.readFile(path.join(clientRoot,"client-"+i+".json.error"),"utf8"));}catch{}t.diagnostic(JSON.stringify(messages.filter(m=>m.type!=="query")));throw error;}finally{if(tray&&tray.exitCode===null)tray.kill();await trayDone?.catch(()=>{});if(owner.exitCode===null){if(owner.connected)owner.send({type:"stop"});const timer=setTimeout(()=>owner.kill(),10000);await ownerDone.catch(()=>{});clearTimeout(timer);}}
});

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
test("approved renderer synchronizes paged history and multiple transfers across reconnect",{skip:!enabled,timeout:65000},async t=>{
 const root=await temporary(t,"downbound-integrated-"),clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);
 const historyCount=51;
 const {Database}=require("../src/main/database/database"),{DownloadsRepo}=require("../src/main/database/downloads-repo"),{randomUUID}=require("node:crypto");
 const db=new Database(path.join(root,"owner"));await db.initialize();try{const repo=new DownloadsRepo(db);repo.saveProgressBatch(Array.from({length:historyCount},(_,i)=>({id:randomUUID(),filename:"history-"+String(i).padStart(3,"0")+".bin",url:"https://example.test/file/"+i,savePath:path.join(root,"out"),status:"completed",kind:"file",category:"Other",totalSize:1024,downloadedSize:1024,createdAt:new Date(1700000000000+i*1000).toISOString()})));}finally{db.close();}
 const fixture=await fixtureServer(t,{size:96*1024*1024,delay:180});
 const owner=fork(path.join(__dirname,"fixtures/native-integrated-supervisor.cjs"),[root,fixture.url+"/file.bin",dotnet,pipeDll,vaultDll,nativeExe,require("electron")],{silent:true,execArgv:[],env:{...process.env,QA_LIBRARY_RENDERER:"1",QA_SUPERVISOR_SNAPSHOTS:"off"}});
 const messages=[];owner.on("message",m=>messages.push(m));owner.stdout.resume();owner.stderr.resume();const ownerDone=processDone(owner);
 let tray,trayDone,stderr="";
 const message=async type=>{await waitFor(()=>messages.some(x=>x.type===type)||owner.exitCode!==null,type==="terminal"?33000:15000,type);const m=messages.find(x=>x.type===type);assert.ok(m,"Missing owner event "+type);return m;};
 try{
  const ready=await message("ready");assert.equal(ready.ownerPid,owner.pid);
  const event=async(state,launches)=>{await waitFor(()=>messages.some(x=>x.type===(state==="quit-request"?"tray":state==="quit-busy"?"owner-policy":"renderer")&&x.event===state&&(launches===undefined||x.launches===launches))||owner.exitCode!==null,15000,state);const m=messages.find(x=>x.type===(state==="quit-request"?"tray":state==="quit-busy"?"owner-policy":"renderer")&&x.event===state&&(launches===undefined||x.launches===launches));assert.ok(m,"Missing lifecycle event "+state);return m;};
  const command=type=>owner.send({type});
  command("show");const first=await event("launched",1);command("show");assert.equal((await event("already-running",1)).pid,first.pid);command("quit");await event("quit-busy",1);await event("client-closed",1);
  const a=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.equal(a.pid,first.pid);assert.equal(a.ownerPid,owner.pid);assert.equal(a.pipePid,ready.pipePid);assert.equal(a.libraryCount,53);assert.equal(a.historySearch,true);assert.deepEqual(a.transfers.map(x=>x.id).sort(),ready.ids.sort());assert.equal(a.renderer,true);assert.ok(a.liveProgress>=1);assert.equal(a.mutationRejected,true);assert.deepEqual(a.errors,[]);assert.equal(owner.exitCode,null);assert.ok(!messages.some(m=>m.type==="terminal"),"Transfer should remain active after client exit");
  const terminal=await message("terminal");assert.equal(terminal.status,"completed");assert.equal(terminal.bytes,fixture.state.data.length);assert.equal(terminal.items.length,2);assert.ok(terminal.items.every(x=>x.status==="completed"&&x.bytes===fixture.state.data.length));
  const output=await fs.readFile(path.join(root,"out","server-file.bin"));assert.equal(checksum(output),checksum(fixture.state.data));const secondOutput=await fs.readFile(path.join(root,"out","second-fixture.bin"));assert.equal(checksum(secondOutput),checksum(fixture.state.data));
  const measured=sample([owner.pid,ready.pipePid]);
  command("show");const second=await event("launched",2);await event("client-closed",2);
  const b=JSON.parse(await fs.readFile(path.join(clientRoot,"client-2.json"),"utf8"));assert.notEqual(first.pid,second.pid);assert.equal(b.pid,second.pid);assert.equal(b.ownerPid,owner.pid);assert.equal(b.pipePid,ready.pipePid);assert.equal(b.libraryCount,53);assert.equal(b.historySearch,true);assert.deepEqual(b.transfers.map(x=>x.id).sort(),ready.ids.sort());assert.ok(b.transfers.every(x=>x.status==="completed"&&x.downloadedSize===output.length));assert.equal(b.renderer,true);assert.equal(b.mutationRejected,true);assert.deepEqual(b.errors,[]);
  assert.ok(messages.filter(m=>m.type==="query").length>=15);
  command("quit");await event("quit-request");assert.equal((await message("broker-exit")).code,0);
  owner.send({type:"stop"});assert.equal(await ownerDone,0);
  if(process.env.QA_RENDERER_EVIDENCE){await fs.mkdir(process.env.QA_RENDERER_EVIDENCE,{recursive:true});for(const name of ["client-1.json","client-2.json","client-1.json.png","client-2.json.png"])await fs.copyFile(path.join(clientRoot,name),path.join(process.env.QA_RENDERER_EVIDENCE,name));}t.diagnostic(JSON.stringify({approvedRenderer:true,liveProgress:true,mutationRejected:true,bytes:output.length+secondOutput.length,files:2,libraryRows:53,sha256:checksum(output),sameOwner:true,authenticatedReconnect:true,dpapiRendezvous:true,noElectronDuringCompletion:true,gracefulOwnerShutdown:true,historyCount,measured,measurement:"process tree immediately after transfer completion, before second Electron launch; may include retiring worker; not idle benchmark"}));
 }catch(error){for(const i of [1,2])try{t.diagnostic(await fs.readFile(path.join(clientRoot,"client-"+i+".json.error"),"utf8"));}catch{}throw error;}finally{if(tray&&tray.exitCode===null)tray.kill();await trayDone?.catch(()=>{});if(owner.exitCode===null){if(owner.connected)owner.send({type:"stop"});const timer=setTimeout(()=>owner.kill(),10000);await ownerDone.catch(()=>{});clearTimeout(timer);}}
});

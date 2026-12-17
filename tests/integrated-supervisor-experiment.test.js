"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{fork,spawn,execFileSync}=require("node:child_process");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers");
const dotnet=process.env.QA_TRAY_DOTNET,trayDll=process.env.QA_TRAY_DLL,pipeDll=process.env.QA_PIPE_DLL,vaultDll=process.env.QA_VAULT_DLL;
const enabled=process.platform==="win32"&&!!dotnet&&!!trayDll&&!!pipeDll&&!!vaultDll;
function processDone(child){const p=new Promise((resolve,reject)=>{child.once("error",reject);child.once("close",resolve)});p.catch(()=>{});return p;}
function sample(pids){
 const cmd="$all=@(Get-CimInstance Win32_Process);$ids=@("+pids.join(",")+");do{$n=$ids.Count;$ids=@($ids+@($all|Where-Object {$ids -contains $_.ParentProcessId}|Select-Object -ExpandProperty ProcessId)|Sort-Object -Unique)}while($ids.Count -gt $n);@(Get-Process -Id $ids -ErrorAction Stop|Select Id,ProcessName,WorkingSet64,PrivateMemorySize64)|ConvertTo-Json -Compress";
 const rows=JSON.parse(execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",cmd],{encoding:"utf8",windowsHide:true,timeout:5000}));
 assert.ok(pids.every(id=>rows.some(row=>row.Id===id)));assert.ok(!rows.some(row=>row.ProcessName.toLowerCase()==="electron"),"No Electron process may remain in the measured tree");return{processes:rows,workingSetMiB:rows.reduce((n,x)=>n+x.WorkingSet64,0)/1048576,privateMiB:rows.reduce((n,x)=>n+x.PrivateMemorySize64,0)/1048576};
}
test("integrated native tray, protected rendezvous and authenticated pipe preserve independent transfer owner",{skip:!enabled,timeout:65000},async t=>{
 const root=await temporary(t,"downbound-integrated-"),clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);
 const historyCount=Number(process.env.QA_INTEGRATED_HISTORY||0);assert.ok([0,20000].includes(historyCount));
 if(historyCount){const {Database}=require("../src/main/database/database"),{DownloadsRepo}=require("../src/main/database/downloads-repo");const db=new Database(path.join(root,"owner"));await db.initialize();try{const repo=new DownloadsRepo(db);for(let i=0;i<historyCount;i+=1000)repo.saveProgressBatch(Array.from({length:1000},(_,j)=>({id:"fixture-"+(i+j),filename:"fixture-"+(i+j)+".bin",url:"https://example.test/file/"+(i+j),savePath:path.join(root,"out"),status:"completed",kind:"file",totalSize:1024,downloadedSize:1024,createdAt:new Date(1700000000000+(i+j)*1000).toISOString()})));}finally{db.close();}}
 const fixture=await fixtureServer(t,{size:48*1024*1024,delay:100});
 const owner=fork(path.join(__dirname,"fixtures/integrated-supervisor.cjs"),[root,fixture.url+"/file.bin",dotnet,pipeDll,vaultDll],{silent:true,execArgv:[]});
 const messages=[];owner.on("message",m=>messages.push(m));owner.stdout.resume();owner.stderr.resume();const ownerDone=processDone(owner);
 let tray,trayDone,stderr="";
 const message=async type=>{await waitFor(()=>messages.some(x=>x.type===type)||owner.exitCode!==null,15000,type);const m=messages.find(x=>x.type===type);assert.ok(m,"Missing owner event "+type);return m;};
 try{
  const ready=await message("ready");assert.equal(ready.ownerPid,owner.pid);
  tray=spawn(dotnet,[trayDll,require("electron"),path.join(__dirname,"fixtures/integrated-electron-client.cjs"),path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
  trayDone=processDone(tray);const events=[];let pending="";
  tray.stdout.on("data",b=>{pending+=b.toString();let i;while((i=pending.indexOf("\n"))>=0){const line=pending.slice(0,i).trim();pending=pending.slice(i+1);if(line)events.push(JSON.parse(line));}});
  tray.stderr.on("data",b=>stderr=(stderr+b).slice(-4096));tray.stdin.on("error",()=>{});
  const event=async(state,launches)=>{await waitFor(()=>events.some(x=>x.state===state&&(launches===undefined||x.launches===launches))||tray.exitCode!==null,15000,state);const m=events.find(x=>x.state===state&&(launches===undefined||x.launches===launches));assert.ok(m,"Missing tray event "+state+" "+stderr);return m;};
  const command=cmd=>tray.stdin.write(cmd+"\n");
  await event("ready");command("show");const first=await event("launched",1);await event("client-closed",1);
  const a=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.equal(a.pid,first.pid);assert.equal(a.ownerPid,owner.pid);assert.equal(a.pipePid,ready.pipePid);assert.equal(a.transfer.id,ready.id);assert.equal(a.transfer.status,"downloading");assert.equal(owner.exitCode,null);assert.ok(!messages.some(m=>m.type==="terminal"),"Transfer should remain active after client exit");
  const terminal=await message("terminal");assert.equal(terminal.status,"completed");assert.equal(terminal.bytes,fixture.state.data.length);
  const output=await fs.readFile(path.join(root,"out","server-file.bin"));assert.equal(checksum(output),checksum(fixture.state.data));
  await new Promise(r=>setTimeout(r,6500));const measured=sample([owner.pid,ready.pipePid,tray.pid]);
  command("show");const second=await event("launched",2);await event("client-closed",2);
  const b=JSON.parse(await fs.readFile(path.join(clientRoot,"client-2.json"),"utf8"));assert.notEqual(first.pid,second.pid);assert.equal(b.pid,second.pid);assert.equal(b.ownerPid,owner.pid);assert.equal(b.pipePid,ready.pipePid);assert.equal(b.transfer.id,ready.id);assert.equal(b.transfer.status,"completed");assert.equal(b.transfer.downloadedSize,output.length);
  assert.equal(messages.filter(m=>m.type==="query").length,2);assert.equal((await message("broker-exit")).code,0);
  command("quit");await event("quit-request",2);assert.equal(await trayDone,0);
  owner.send({type:"stop"});assert.equal(await ownerDone,0);
  t.diagnostic(JSON.stringify({bytes:output.length,sha256:checksum(output),sameOwner:true,authenticatedReconnect:true,dpapiRendezvous:true,noElectronDuringCompletion:true,gracefulOwnerShutdown:true,historyCount,measured,measurement:"live process tree of owner and tray after 6.5s idle, before second Electron launch; excludes test harness; prototype only"}));
 }finally{if(tray&&tray.exitCode===null)tray.kill();await trayDone?.catch(()=>{});if(owner.exitCode===null){if(owner.connected)owner.send({type:"stop"});const timer=setTimeout(()=>owner.kill(),10000);await ownerDone.catch(()=>{});clearTimeout(timer);}}
});

"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),http=require("node:http"),crypto=require("node:crypto");
const {spawn,execFileSync}=require("node:child_process"),{performance}=require("node:perf_hooks"),{WebSocket}=require("ws"),assert=require("node:assert/strict");
const {Database}=require("../src/main/database/database"),{SettingsRepo}=require("../src/main/database/settings-repo");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const size=8*1048576,block=Buffer.alloc(65536);for(let i=0;i<block.length;i++)block[i]=i%251;
const hash=crypto.createHash("sha256");for(let i=0;i<size/block.length;i++)hash.update(block);const expected=hash.digest("hex");
async function port(){const s=http.createServer();await new Promise(r=>s.listen(0,"127.0.0.1",r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function fixture(){
 let peak=0,active=0,completed=0;
 const servers=await Promise.all(Array.from({length:4},async()=>{const s=http.createServer((req,res)=>{
  res.writeHead(200,{"Content-Length":size,"Content-Type":"application/octet-stream","X-Checksum-Sha256":expected,"ETag":'"fixture-v1"',"Accept-Ranges":"none"});
  if(req.method==="HEAD")return res.end();
  active++;peak=Math.max(peak,active);let sent=0,finished=false,timer;
  res.on("close",()=>{clearTimeout(timer);active--;if(finished)completed++;});
  function send(){if(res.destroyed)return;if(sent>=size){finished=true;return res.end();}sent+=block.length;if(!res.write(block)){res.once("drain",()=>{timer=setTimeout(send,10);});}else timer=setTimeout(send,10);}send();
 });await new Promise(r=>s.listen(0,"127.0.0.1",r));return s;}));
 return {urls:servers.map(s=>"http://127.0.0.1:"+s.address().port),stats:()=>({peak,completed}),close:async()=>{for(const s of servers)s.closeAllConnections();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));}};
}
async function connect(p,child){
 const deadline=performance.now()+25000;
 while(performance.now()<deadline){if(child.exitCode!==null)throw Error("App exited "+child.exitCode);
  try{const list=await fetch("http://127.0.0.1:"+p+"/json/list",{signal:AbortSignal.timeout(500)}).then(r=>r.json());const page=list.find(x=>x.type==="page"&&x.url.includes("index.html"));if(page){const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.once("open",r);ws.once("error",j);});return ws;}}catch{}await sleep(50);
 }throw Error("Renderer debugger not ready");
}
function cdp(ws){let seq=0;const pending=new Map();ws.on("message",raw=>{const x=JSON.parse(raw);if(pending.has(x.id)){const {resolve,reject,timer}=pending.get(x.id);clearTimeout(timer);pending.delete(x.id);x.error?reject(Error(JSON.stringify(x.error))):resolve(x.result);}});return async expression=>{const id=++seq;const r=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout"));},10000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method:"Runtime.evaluate",params:{expression,awaitPromise:true,returnByValue:true}}));});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};}
function sampler(pid){
 const command="$root="+pid+";while(Get-Process -Id $root -ErrorAction SilentlyContinue){$all=@(Get-CimInstance Win32_Process -Filter \"Name = 'Downbound.exe'\");$ids=@($root);do{$n=@($all|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|Select-Object -ExpandProperty ProcessId);$ids+=$n}while($n.Count -gt 0);$rows=@(Get-Process -Id $ids -ErrorAction SilentlyContinue|ForEach-Object{@{id=$_.Id;rss=$_.WorkingSet64;commit=$_.PrivateMemorySize64;cpu=$_.CPU;role=$(if($_.Id -eq $root){'main'}else{$procId=$_.Id;$c=($all|Where-Object ProcessId -eq $procId|Select-Object -First 1).CommandLine;if($c -match 'transfer-worker-child'){'transfer-worker'}elseif($c -match '--type=renderer'){'renderer'}elseif($c -match '--type=gpu-process'){'gpu'}elseif($c -match '--type=utility'){'utility'}else{'other'}})}});ConvertTo-Json -InputObject @{at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();rows=$rows} -Compress -Depth 4;Start-Sleep -Milliseconds 450}";
 const ps=spawn("powershell.exe",["-NoProfile","-Command",command],{windowsHide:true,stdio:["ignore","pipe","ignore"]});const rows=[];let rest="";
 ps.stdout.on("data",d=>{rest+=d;const lines=rest.split(/\r?\n/);rest=lines.pop();for(const l of lines){try{rows.push(JSON.parse(l));}catch{}}});
 return {rows,stop:()=>ps.kill()};
}
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
function metrics(samples){assert(samples.length>1,"Insufficient process samples");const rss=samples.map(s=>s.rows.reduce((n,r)=>n+r.rss,0)/1048576),commit=samples.map(s=>s.rows.reduce((n,r)=>n+r.commit,0)/1048576);const last=new Map(),first=new Map();for(const s of samples)for(const r of s.rows){if(!first.has(r.id))first.set(r.id,r.cpu);last.set(r.id,r.cpu);}const roles=new Map();for(const sample of samples)for(const row of sample.rows)roles.set(row.id,row.role);const cpuByRole={};for(const [id,c] of last){const role=roles.get(id)||"unknown";cpuByRole[role]=(cpuByRole[role]||0)+Math.max(0,c-first.get(id));}const cpuSeconds=Object.values(cpuByRole).reduce((a,b)=>a+b,0);return {samples:samples.length,averageRssMiB:mean(rss),peakRssMiB:Math.max(...rss),averageCommitMiB:mean(commit),peakCommitMiB:Math.max(...commit),sampledCpuSeconds:cpuSeconds,cpuByRole,wholeMachineCpuPercent:cpuSeconds/((samples.at(-1).at-samples[0].at)/1000)/os.cpus().length*100};}
async function run(exe,mode,trial){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-snapshot-bench-"));
 const profile=path.join(root,"profile"),downloads=path.join(root,"downloads");await fs.mkdir(downloads);
 const db=new Database(profile);await db.initialize();new SettingsRepo(db).setAll({defaultDownloadPath:downloads,firstRunCompleted:true,resumeOnStartup:false,maxConcurrentDownloads:8,maxConnectionsPerDownload:1,organizeByType:false,closeToTray:false,startMinimized:false,clipboardMonitoring:false,animationMode:"standard",completionSound:false,notifications:false,browserIntegrationEnabled:false,launchAtLogin:false});db.close();
 const f=await fixture(),p=await port(),bridge=await port();let child,ws,sample,evalJs;
 try{
  const started=performance.now();child=spawn(exe,["--test-user-data",profile,"--test-browser-port",String(bridge),"--remote-debugging-port="+p,"--remote-debugging-address=127.0.0.1"],{cwd:path.dirname(exe),stdio:"ignore",windowsHide:false});
  ws=await connect(p,child);evalJs=cdp(ws);let boot;
  for(let i=0;i<100;i++){try{boot=await evalJs('window.downbound && window.downbound.invoke("app:bootstrap")');if(boot?.downloads)break;}catch{}await sleep(50);}
  assert(boot?.downloads,"Bootstrap failed");const startupMs=performance.now()-started;
  sample=sampler(child.pid);await sleep(6000);const idleEnd=Date.now(),idle=metrics(sample.rows.filter(s=>s.at<=idleEnd));
  const begin=Date.now(),t=performance.now();
  const jobs=Array.from({length:20},(_,i)=>({url:f.urls[i%4]+"/file-"+i+".bin",filename:"file-"+i+".bin",savePath:downloads}));
  await evalJs('Promise.all('+JSON.stringify(jobs)+'.map(j=>window.downbound.invoke("download:add",j)))');
  const windowSamples=[];let status;const deadline=performance.now()+90000;
  while(performance.now()<deadline){const observed=await evalJs('window.downbound.invoke("download:get-all").then(x=>({items:x.map(d=>({status:d.status,filename:d.filename,error:d.error,filePath:d.filePath})),visibility:document.visibilityState,focus:document.hasFocus(),idle:document.documentElement.dataset.uiIdle,motion:document.documentElement.dataset.motion}))');status=observed.items;windowSamples.push({visibility:observed.visibility,focus:observed.focus,idle:observed.idle,motion:observed.motion});if(status.some(d=>d.status==="failed"))throw Error(JSON.stringify(status));if(status.length===20&&status.every(d=>d.status==="completed"))break;await sleep(500);}
  assert.equal(status.filter(d=>d.status==="completed").length,20,JSON.stringify(status));const elapsedMs=performance.now()-t,end=Date.now(),active=metrics(sample.rows.filter(s=>s.at>=begin&&s.at<=end));
  for(const item of status){const file=path.resolve(item.filePath);assert(file.startsWith(downloads+path.sep));const data=await fs.readFile(file);assert.equal(data.length,size);assert.equal(crypto.createHash("sha256").update(data).digest("hex"),expected);}
  const result={mode,trial,startupMs,elapsedMs,throughputMiBs:(20*size/1048576)/(elapsedMs/1000),verified:20,idle,active,server:f.stats(),windowSamples,processSamples:sample.rows};console.log(JSON.stringify({...result,processSamples:undefined,windowSamples:undefined}));return result;
 }finally{
  if(evalJs)await evalJs('window.downbound.invoke("app:quit")').catch(()=>{});ws?.close();sample?.stop();
  if(child&&child.exitCode===null){await Promise.race([new Promise(r=>child.once("exit",r)),sleep(5000)]);if(child.exitCode===null)try{execFileSync("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{stdio:"ignore"});}catch{}}
  await f.close();for(let i=0;i<5;i++){try{await fs.rm(root,{recursive:true,force:true});break;}catch(e){if(i===4)console.error("cleanup failed",root,e.message);await sleep(500);}}
 }
}
(async()=>{const [before,after,output]=process.argv.slice(2);const results=[];for(const [mode,exe] of [["before",before],["after",after],["after",after],["before",before]]){results.push(await run(exe,mode,results.filter(x=>x.mode===mode).length+1));await fs.writeFile(output,JSON.stringify({fixture:{jobs:20,bytesPerJob:size,sha256:expected,parallel:8,connectionsPerJob:1},results},null,2));}})().catch(e=>{console.error(e);process.exitCode=1});

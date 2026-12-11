"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),http=require("node:http"),crypto=require("node:crypto");
const {spawn,execFileSync}=require("node:child_process"),{performance}=require("node:perf_hooks"),{WebSocket}=require("ws"),assert=require("node:assert/strict");
const {Database}=require("../../src/main/database/database"),{SettingsRepo}=require("../../src/main/database/settings-repo");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const configPath = process.argv[4] ? path.resolve(process.argv[4]) : path.join(__dirname,"config.json");
const cfg=JSON.parse(require("node:fs").readFileSync(configPath,"utf8"));
assert(cfg && typeof cfg==="object" && !Array.isArray(cfg),"Invalid config");
assert(cfg.postGc===undefined || typeof cfg.postGc==="boolean","Invalid postGc");
assert(cfg.testVisibilityGate===undefined || typeof cfg.testVisibilityGate==="boolean","Invalid testVisibilityGate");
assert(cfg.nativeMinimize===undefined || typeof cfg.nativeMinimize==="boolean","Invalid nativeMinimize");
assert(!(cfg.nativeMinimize && cfg.testVisibilityGate),"Choose one visibility test mode");
assert(cfg.snapshotEvery===undefined || (Number.isSafeInteger(cfg.snapshotEvery)&&cfg.snapshotEvery>=1&&cfg.snapshotEvery<=1000&&cfg.postGc===true),"Invalid snapshotEvery");
const { captureHeapSummary } = require("./heap-summary.cjs");

for(const [key,min,max] of [["jobs",1,12],["connections",1,64],["origins",1,12],["heavyMiB",1,512],["cycleMiB",1,128],["cycles",1,1000],["minimumDurationMs",0,86400000],["idleMs",6000,60000],["waveTimeoutMs",1000,600000]]){
 const value=cfg[key];assert(Number.isSafeInteger(value)&&value>=min&&value<=max,"Invalid config "+key);
}
const MiB=1048576, block=Buffer.alloc(65536);for(let i=0;i<block.length;i++)block[i]=i%251;
const sizeForWave=wave=>(wave===0?cfg.heavyMiB:cfg.cycleMiB)*MiB;
function digestFor(size){const hash=crypto.createHash("sha256");for(let i=0;i<size/block.length;i++)hash.update(block);return hash.digest("hex");}
const digests=new Map([cfg.heavyMiB,cfg.cycleMiB].map(m=>[m*MiB,digestFor(m*MiB)]));
async function port(){const s=http.createServer();await new Promise(r=>s.listen(0,"127.0.0.1",r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function fixture(){
 let peak=0,active=0,completed=0,rangeRequests=0;
 const servers=await Promise.all(Array.from({length:cfg.origins},async()=>{const s=http.createServer((req,res)=>{
   const match=/^\/wave-(\d+)\/file-(\d+)\.bin$/.exec(req.url);
   if(!match||!["HEAD","GET"].includes(req.method)){res.writeHead(404);return res.end();}
   const wave=Number(match[1]),size=sizeForWave(wave),expected=digests.get(size);
   let start=0,end=size-1;
   const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");
   if(range){start=Number(range[1]);end=range[2]?Math.min(end,Number(range[2])):end;if(start>end||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)){res.writeHead(416,{"Content-Range":"bytes */"+size});return res.end();}rangeRequests++;}
   const headers={"Content-Length":end-start+1,"Content-Type":"application/octet-stream","X-Checksum-Sha256":expected,"ETag":'"fixture-'+size+'"',"Accept-Ranges":"bytes"};
   if(range)headers["Content-Range"]="bytes "+start+"-"+end+"/"+size;
   res.writeHead(range?206:200,headers);if(req.method==="HEAD")return res.end();
   active++;peak=Math.max(peak,active);let position=start,finished=false;
   res.on("close",()=>{active--;if(finished)completed++;});
   function send(){if(res.destroyed)return;while(position<=end){const offset=position%block.length,n=Math.min(block.length-offset,end-position+1);position+=n;if(!res.write(block.subarray(offset,offset+n))){res.once("drain",send);return;}}finished=true;res.end();}send();
 });await new Promise((r,j)=>{s.once("error",j);s.listen(0,"127.0.0.1",r);});return s;}));
 return {urls:servers.map(s=>"http://127.0.0.1:"+s.address().port),stats:()=>({peak,completed,rangeRequests}),reset:()=>{peak=active;completed=0;rangeRequests=0;},close:async()=>{for(const s of servers)s.closeAllConnections();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));}};
}
async function connect(p,child){
 const deadline=performance.now()+25000;
 while(performance.now()<deadline){if(child.exitCode!==null)throw Error("App exited "+child.exitCode);
  try{const list=await fetch("http://127.0.0.1:"+p+"/json/list",{signal:AbortSignal.timeout(500)}).then(r=>r.json());const page=list.find(x=>x.type==="page"&&x.url.includes("index.html"));if(page){const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.once("open",r);ws.once("error",j);});return ws;}}catch{}await sleep(50);
 }throw Error("Renderer debugger not ready");
}
function cdp(ws){let seq=0;const pending=new Map();ws.on("message",raw=>{const x=JSON.parse(raw);if(pending.has(x.id)){const {resolve,reject,timer}=pending.get(x.id);clearTimeout(timer);pending.delete(x.id);x.error?reject(Error(JSON.stringify(x.error))):resolve(x.result);}});const call=async (method,params)=>{const id=++seq;const r=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout"));},method==="HeapProfiler.takeHeapSnapshot"?45000:10000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});return r;};return {call,evaluate:async expression=>{const r=await call("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}};}
function sampler(pid){
 const command="$root="+pid+";while(Get-Process -Id $root -ErrorAction SilentlyContinue){$all=@(Get-CimInstance Win32_Process -Filter \"Name = 'Downbound.exe'\");$ids=@($root);do{$n=@($all|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|Select-Object -ExpandProperty ProcessId);$ids+=$n}while($n.Count -gt 0);$rows=@(Get-Process -Id $ids -ErrorAction SilentlyContinue|ForEach-Object{@{id=$_.Id;rss=$_.WorkingSet64;commit=$_.PrivateMemorySize64;cpu=$_.CPU;role=$(if($_.Id -eq $root){'main'}else{$procId=$_.Id;$c=($all|Where-Object ProcessId -eq $procId|Select-Object -First 1).CommandLine;if($c -match 'transfer-worker-child'){'transfer-worker'}elseif($c -match '--type=renderer'){'renderer'}elseif($c -match '--type=gpu-process'){'gpu'}elseif($c -match '--type=utility'){'utility'}else{'other'}})}});ConvertTo-Json -InputObject @{at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();rows=$rows} -Compress -Depth 4;Start-Sleep -Milliseconds 450}";
 const ps=spawn("powershell.exe",["-NoProfile","-Command",command],{windowsHide:true,stdio:["ignore","pipe","ignore"]});const rows=[];let rest="";
 ps.stdout.on("data",d=>{rest+=d;const lines=rest.split(/\r?\n/);rest=lines.pop();for(const l of lines){try{rows.push(JSON.parse(l));}catch{}}});
 return {rows,stop:()=>ps.kill()};
}
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
function metrics(samples){assert(samples.length>1,"Insufficient process samples");const rss=samples.map(s=>s.rows.reduce((n,r)=>n+r.rss,0)/1048576),commit=samples.map(s=>s.rows.reduce((n,r)=>n+r.commit,0)/1048576);const last=new Map(),first=new Map();for(const s of samples)for(const r of s.rows){if(!first.has(r.id))first.set(r.id,r.cpu);last.set(r.id,r.cpu);}const roles=new Map();for(const sample of samples)for(const row of sample.rows)roles.set(row.id,row.role);const cpuByRole={};for(const [id,c] of last){const role=roles.get(id)||"unknown";cpuByRole[role]=(cpuByRole[role]||0)+Math.max(0,c-first.get(id));}const cpuSeconds=Object.values(cpuByRole).reduce((a,b)=>a+b,0);return {samples:samples.length,averageRssMiB:mean(rss),peakRssMiB:Math.max(...rss),averageCommitMiB:mean(commit),peakCommitMiB:Math.max(...commit),sampledCpuSeconds:cpuSeconds,cpuByRole,wholeMachineCpuPercent:cpuSeconds/((samples.at(-1).at-samples[0].at)/1000)/os.cpus().length*100};}

async function run(exe,output){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-release-validation-"));
 const profile=path.join(root,"profile"),downloads=path.join(root,"downloads");
 let child,ws,sample,client,f;
 const evidence={config:cfg,exe,startedAt:new Date().toISOString(),waves:[],completed:false};
 const save=async()=>{
   const temporary=output+".tmp-"+process.pid;
   try {
     await fs.writeFile(temporary,JSON.stringify(evidence,null,2));
     for(let attempt=0;;attempt++){
       try{await fs.rename(temporary,output);break;}
       catch(error){if(attempt>=5||!["EPERM","EBUSY","EACCES"].includes(error.code))throw error;await sleep(100*(attempt+1));}
     }
   } finally {await fs.rm(temporary,{force:true});}
 };
 const errors=[];
 try{
  await fs.mkdir(downloads);
  const db=new Database(profile);await db.initialize();try{new SettingsRepo(db).setAll({defaultDownloadPath:downloads,firstRunCompleted:true,resumeOnStartup:false,maxConcurrentDownloads:cfg.jobs,maxConnectionsPerDownload:cfg.connections,organizeByType:false,closeToTray:false,startMinimized:false,clipboardMonitoring:false,browserIntegrationEnabled:false,launchAtLogin:false,animationMode:"standard",completionSound:false,notifications:false});}finally{db.close();}
  f=await fixture();const p=await port(),bridge=await port(),started=performance.now();
  child=spawn(exe,["--test-user-data",profile,"--test-browser-port",String(bridge),"--remote-debugging-port="+p,"--remote-debugging-address=127.0.0.1"],{cwd:path.dirname(exe),stdio:"ignore",windowsHide:false});
  ws=await connect(p,child);client=cdp(ws);const evaluate=client.evaluate;
  await client.call("Runtime.enable",{});
  ws.on("message",raw=>{const x=JSON.parse(raw);if(x.method==="Runtime.exceptionThrown")errors.push(x.params.exceptionDetails.text);});
  let boot;for(let i=0;i<100;i++){try{boot=await evaluate('window.downbound && window.downbound.invoke("app:bootstrap")');if(boot?.downloads)break;}catch{}await sleep(50);}
  assert(boot?.downloads,"Bootstrap failed");assert.equal(boot.downloads.length,0);
  evidence.startupMs=performance.now()-started;boot=null;sample=sampler(child.pid);
  async function checkpoint(capture=false){
   await sleep(1000);
   const heap=await client.call("Runtime.getHeapUsage",{});
   const dom=await client.call("Memory.getDOMCounters",{});
   let postGc;
   if(cfg.postGc){
     await client.call("HeapProfiler.collectGarbage",{});
     await sleep(200);
     const retained=await client.call("Runtime.getHeapUsage",{});
     postGc={heapMiB:retained.usedSize/MiB,embedderMiB:retained.embedderHeapUsedSize/MiB,dom:await client.call("Memory.getDOMCounters",{})};
   }
   const heapSummary=capture?await captureHeapSummary(ws,client):undefined;
   const recent=sample.rows.slice(-3);assert(recent.length,"No process samples");
   const visibility=await evaluate("document.visibilityState");
   return {heapMiB:heap.usedSize/MiB,embedderMiB:heap.embedderHeapUsedSize/MiB,dom,postGc,heapSummary,visibility,rssMiB:mean(recent.map(s=>s.rows.reduce((n,r)=>n+r.rss,0)/MiB)),commitMiB:mean(recent.map(s=>s.rows.reduce((n,r)=>n+r.commit,0)/MiB)),workerCount:Math.max(...recent.map(s=>s.rows.filter(r=>r.role==="transfer-worker").length))};
  }
  await sleep(4000);
  if(cfg.testVisibilityGate){
   evidence.nativeVisibility=await evaluate("document.visibilityState");
   await evaluate('Object.defineProperty(document,"visibilityState",{configurable:true,get:()=>"hidden"});document.dispatchEvent(new Event("visibilitychange"));true');
  }
  if(cfg.nativeMinimize){
   await evaluate('window.downbound.window.minimize();true');
   let hidden=false;
   for(let attempt=0;attempt<50;attempt++){
     hidden=await evaluate('document.visibilityState==="hidden"');
     if(hidden)break;
     await sleep(100);
   }
   assert(hidden,"Native minimize did not produce hidden visibility");
  }
  evidence.initial=await checkpoint(Boolean(cfg.snapshotEvery));await save();
  const testStart=performance.now();
  for(let wave=0;wave<cfg.cycles||performance.now()-testStart<cfg.minimumDurationMs;wave++){
   const size=sizeForWave(wave),expected=digests.get(size);
   const jobs=Array.from({length:cfg.jobs},(_,i)=>({url:f.urls[i%cfg.origins]+"/wave-"+wave+"/file-"+i+".bin",filename:"wave-"+wave+"-"+i+".bin",savePath:downloads}));
   f.reset();const begin=Date.now(),timer=performance.now();
   await evaluate('Promise.all('+JSON.stringify(jobs)+'.map(j=>window.downbound.invoke("download:add",j)))');
   const deadline=performance.now()+cfg.waveTimeoutMs;let status,peakJobs=0,vis=new Set();
   while(performance.now()<deadline){
    const state=await evaluate('window.downbound.invoke("download:get-all").then(items=>({items:items.map(d=>({status:d.status,filename:d.filename,filePath:d.filePath,errorCode:d.errorCode})),visibility:document.visibilityState}))');
    status=state.items;vis.add(state.visibility);peakJobs=Math.max(peakJobs,status.filter(d=>["downloading","connecting","processing"].includes(d.status)).length);
    if(status.some(d=>d.status==="failed"))throw Error("Transfer failed "+JSON.stringify(status.map(d=>({status:d.status,errorCode:d.errorCode}))));
    if(status.length===cfg.jobs&&status.every(d=>d.status==="completed"))break;await sleep(500);
   }
   assert.equal(status?.filter(d=>d.status==="completed").length,cfg.jobs,"Incomplete wave");
   const elapsedMs=performance.now()-timer,end=Date.now(),active=metrics(sample.rows.filter(s=>s.at>=begin&&s.at<=end));
   for(const item of status){
    const file=path.resolve(item.filePath);assert(file.startsWith(downloads+path.sep),"Output escaped fixture directory");
    assert.equal((await fs.stat(file)).size,size);
    const hash=crypto.createHash("sha256");for await(const chunk of require("node:fs").createReadStream(file))hash.update(chunk);
    assert.equal(hash.digest("hex"),expected);await fs.unlink(file);
   }
   if(cfg.testVisibilityGate && wave===cfg.cycles-1){
     const beforeWake=await evaluate('document.querySelectorAll(".download-row").length');
     await evaluate('Object.defineProperty(document,"visibilityState",{configurable:true,get:()=>"visible"});document.dispatchEvent(new Event("visibilitychange"));true');
     let restored=0;
     for(let attempt=0;attempt<50;attempt++){restored=await evaluate('document.querySelectorAll(".download-row").length');if(restored===cfg.jobs)break;await sleep(100);}
     assert.equal(restored,cfg.jobs,"Foreground did not restore completed rows");
     evidence.visibilityRecovery={beforeWake,restored};
   }
   assert.equal(await evaluate('window.downbound.invoke("download:clear-completed")'),cfg.jobs);
   assert.equal(await evaluate('window.downbound.invoke("download:get-all").then(x=>x.length)'),0);
   await sleep(cfg.idleMs);
   const idle=await checkpoint(Boolean(cfg.snapshotEvery&&(wave===0||(wave+1)%cfg.snapshotEvery===0)));
   idle.renderedRows=await evaluate('document.querySelectorAll(".download-row").length');
   if(cfg.nativeMinimize){
     assert(vis.size===1 && vis.has("hidden") && idle.visibility==="hidden","Native visibility changed during minimized soak");
     assert.equal(idle.renderedRows,0,"Unexpected hidden download rows");
     assert.equal(idle.workerCount,0,"Idle transfer worker remained");
   }
   const row={wave,bytes:cfg.jobs*size,verified:cfg.jobs,elapsedMs,throughputMiBs:cfg.jobs*size/MiB/(elapsedMs/1000),peakJobs,visibility:[...vis],server:f.stats(),active,idle};
   evidence.waves.push(row);
   // Completed waves are summarized in the evidence already. Retain only
   // recent samples so an hours-long controller cannot grow with sample count.
   if(sample.rows.length>3)sample.rows.splice(0,sample.rows.length-3);
   evidence.durationMs=performance.now()-testStart;evidence.rendererExceptions=errors.length;await save();console.log(JSON.stringify(row));
  }
  evidence.completed=true;evidence.durationMs=performance.now()-testStart;evidence.rendererExceptions=errors.length;await save();
 }catch(error){evidence.failure=String(error.message||error);await save();throw error;}
 finally{
  if(client)try{await client.evaluate('window.downbound.invoke("app:quit")');}catch(error){console.error("Quit IPC:",error.message);}
  ws?.close();sample?.stop();
  if(child&&child.exitCode===null){await Promise.race([new Promise(r=>child.once("exit",r)),sleep(5000)]);if(child.exitCode===null)execFileSync("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{stdio:"ignore"});}
  if(f)await f.close();
  await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:500});console.log("Temporary profile and files removed");
 }
}
(async()=>{const [exe,output]=process.argv.slice(2);assert(exe&&output,"Usage: node run.cjs <candidate exe> <report json> [config json]");await fs.access(exe);await run(path.resolve(exe),path.resolve(output));})().catch(e=>{console.error(e);process.exitCode=1});

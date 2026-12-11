"use strict";
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),http=require("node:http");
const {spawn,execFileSync}=require("node:child_process"),{performance}=require("node:perf_hooks"),{WebSocket}=require("ws"),assert=require("node:assert/strict");
const {Database}=require("../src/main/database/database"),{SettingsRepo}=require("../src/main/database/settings-repo"),{DownloadsRepo}=require("../src/main/database/downloads-repo");
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),count=4000;
async function port(){const server=http.createServer();await new Promise(r=>server.listen(0,"127.0.0.1",r));const p=server.address().port;await new Promise(r=>server.close(r));return p;}
async function connect(p,child){
 for(let i=0;i<240;i++){if(child.exitCode!==null)throw Error("App exited "+child.exitCode);try{const list=await fetch("http://127.0.0.1:"+p+"/json/list",{signal:AbortSignal.timeout(500)}).then(r=>r.json());const page=list.find(x=>x.type==="page"&&x.url.includes("index.html"));if(page){const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.once("open",r);ws.once("error",j);});return ws;}}catch{}await sleep(100);}throw Error("CDP unavailable");
}
function cdp(ws){let seq=0;const pending=new Map();ws.on("message",raw=>{const x=JSON.parse(raw);if(pending.has(x.id)){const {resolve,reject,timer}=pending.get(x.id);clearTimeout(timer);pending.delete(x.id);x.error?reject(Error(JSON.stringify(x.error))):resolve(x.result);}});return (method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout "+method));},30000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function run(exe,mode,trial){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-history-retention-"));const profile=path.join(root,"profile"),downloads=path.join(root,"downloads");await fs.mkdir(downloads);
 let child,ws,call;
 try {
  const db=new Database(profile);await db.initialize();try{new SettingsRepo(db).setAll({defaultDownloadPath:downloads,firstRunCompleted:true,resumeOnStartup:false,closeToTray:false,startMinimized:false,clipboardMonitoring:false,browserIntegrationEnabled:false,launchAtLogin:false,animationMode:"standard",completionSound:false,notifications:false});const repo=new DownloadsRepo(db);
   repo.saveProgressBatch(Array.from({length:count},(_,i)=>({id:"fixture-"+i,url:"https://example.test/downloads/archive/"+i+"/release-"+i+".bin?version="+i+"&source=fixture",filename:"release-"+i+".bin",savePath:downloads,status:"completed",category:"Other",kind:"file",totalSize:1024,downloadedSize:1024,queueOrder:i+1,createdAt:new Date(1700000000000+i*1000).toISOString(),headers:{Accept:"*/*"}})));
  }finally{db.close();}
  const p=await port(),bridge=await port(),started=performance.now();child=spawn(exe,["--test-user-data",profile,"--test-browser-port",String(bridge),"--remote-debugging-port="+p,"--remote-debugging-address=127.0.0.1"],{cwd:path.dirname(exe),stdio:"ignore"});
  ws=await connect(p,child);call=cdp(ws);
  async function evaluate(expression){const r=await call("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
  let ready=false;for(let i=0;i<150;i++){try{ready=await evaluate("Boolean(document.querySelector('.statusbar'))");if(ready)break;}catch{}await sleep(100);}assert(ready,"Shell not ready");
  assert.equal(await evaluate('window.downbound.invoke("download:get-all").then(x=>x.length)'),count);
  const startupMs=performance.now()-started;
  async function measure(){await sleep(1500);await call("HeapProfiler.collectGarbage");await sleep(150);const heap=await call("Runtime.getHeapUsage");const dom=await call("Memory.getDOMCounters");return {heapBytes:heap.usedSize,embedderBytes:heap.embedderHeapUsedSize,dom,visibility:await evaluate("document.visibilityState")};}
  const loaded=await measure();
  assert.equal(await evaluate('window.downbound.invoke("download:clear-completed")'),count);
  assert.equal(await evaluate('window.downbound.invoke("download:get-all").then(x=>x.length)'),0);
  const cleared=await measure();
  const result={mode,trial,count,startupMs,loaded,cleared,releasedBytes:loaded.heapBytes-cleared.heapBytes};console.log(JSON.stringify(result));return result;
 }finally{
  if(call)await call("Runtime.evaluate",{expression:'window.downbound.invoke("app:quit")',awaitPromise:false}).catch(()=>{});ws?.close();
  if(child&&child.exitCode===null){await Promise.race([new Promise(r=>child.once("exit",r)),sleep(3500)]);if(child.exitCode===null)try{execFileSync("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{stdio:"ignore"});}catch{}}
  for(let i=0;i<5;i++){try{await fs.rm(root,{recursive:true,force:true});break;}catch(e){if(i===4)throw e;await sleep(500);}}
 }
}
(async()=>{const [before,after,output]=process.argv.slice(2),results=[];for(const [mode,exe] of [["before",before],["after",after],["after",after],["before",before]]){results.push(await run(exe,mode,results.filter(x=>x.mode===mode).length+1));await fs.writeFile(output,JSON.stringify({count,results},null,2));}})().catch(e=>{console.error(e);process.exitCode=1});

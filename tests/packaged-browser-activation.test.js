"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),net=require("node:net"),{spawn,execFileSync}=require("node:child_process"),{randomUUID}=require("node:crypto"),WebSocket=require("ws"),{chromium}=require("@playwright/test"),{temporary,fixtureServer,waitFor,checksum}=require("./helpers"),{connect}=require("../src/main/supervisor/background-client"),{CHROMIUM_ID}=require("../src/main/browser-integration/catalog"),r=require("../src/main/supervisor/background-rendezvous");
const exe=process.env.QA_SUPERVISOR_ACTIVITY_EXE;
async function freePort(){const s=net.createServer();await new Promise((r,j)=>s.listen(0,"127.0.0.1",r).once("error",j));const port=s.address().port;await new Promise(r=>s.close(r));return port;}
function windowState(pid){
 const command="Add-Type -TypeDefinition 'public class QAWindow { [System.Runtime.InteropServices.DllImport(\"user32.dll\")] public static extern bool IsIconic(System.IntPtr h); [System.Runtime.InteropServices.DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(System.IntPtr h); }'; $p=Get-Process -Id "+pid+" -ErrorAction Stop; $h=$p.MainWindowHandle; Write-Output ([string]([QAWindow]::IsIconic($h))+\"|\"+[string]([QAWindow]::IsWindowVisible($h)))";
 const result=execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",command],{encoding:"utf8",windowsHide:true,timeout:5000}).trim().split("|");
 return{minimized:result[0]==="True",visible:result[1]==="True"};
}
function exchange(ws,message){const requestId=randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.off("message",receive);reject(Error("Bridge reply timeout"));},5000);function receive(raw){const r=JSON.parse(raw);if(r.requestId!==requestId&&!(message.type==="authenticate"&&r.type==="authenticated"))return;clearTimeout(timer);ws.off("message",receive);r.success===false?reject(Error(r.error)):resolve(r);}ws.on("message",receive);ws.send(JSON.stringify({...message,requestId}));});}
test("real packaged owner restores the minimized desktop on an accepted browser handoff",{skip:process.platform!=="win32"||!exe,timeout:65000},async t=>{
 const root=await temporary(t,"db-browser-activate-"),profile=path.join(root,"candidate"),resources=path.join(path.dirname(exe),"resources"),f=await fixtureServer(t,{size:1024*1024});
 let proc,done,browser,ws,client,config,stage="startup";
 try{
  const port=await freePort();proc=spawn(exe,["--supervisor-background",profile,"--full-owner","--remote-debugging-address=127.0.0.1","--remote-debugging-port="+port],{stdio:"ignore",env:{...process.env,QA_CANDIDATE_NO_MODAL:"1"}});
  done=new Promise(resolve=>proc.once("exit",resolve));
  await waitFor(async()=>{if(proc.exitCode!==null)throw Error("Desktop exited");try{return(await fetch("http://127.0.0.1:"+port+"/json/version",{signal:AbortSignal.timeout(400)})).ok;}catch{return false;}},15000,"CDP");
  browser=await chromium.connectOverCDP("http://127.0.0.1:"+port);
  await waitFor(()=>browser.contexts().some(c=>c.pages().length),20000,"desktop");
  const page=browser.contexts()[0].pages()[0];await page.waitForFunction(()=>!!window.downbound?.invoke);
  const invoke=(channel,...args)=>page.evaluate(({channel,args})=>window.downbound.invoke(channel,...args),{channel,args});
  const boot=await invoke("app:bootstrap");await invoke("settings:set",{key:"firstRunCompleted",value:true});await invoke("settings:set",{key:"bringToFrontOnCapture",value:true});
  config=await r.read(profile);
  stage="pair";const token=await invoke("browser:pairing-key","chromium");
  ws=new WebSocket("ws://127.0.0.1:"+boot.bridge.port,{origin:"chrome-extension://"+CHROMIUM_ID});
  await new Promise((r,j)=>ws.once("open",r).once("error",j));await exchange(ws,{type:"authenticate",transport:"websocket",token});await exchange(ws,{type:"hello",browserId:"chromium",extensionId:CHROMIUM_ID,protocol:2,version:"fixture"});
  stage="minimize";await page.evaluate(()=>window.downbound.window.minimize());await waitFor(()=>windowState(proc.pid).minimized,8000,"minimized desktop");
  const start=performance.now();stage="capture";
  const result=await exchange(ws,{type:"download",url:f.url+"/file.bin",kind:"file",filename:"activation.bin",transferId:randomUUID()});
  assert.equal(result.action,"queued");await waitFor(()=>{const state=windowState(proc.pid);return state.visible&&!state.minimized;},10000,"restored desktop");
  const revealMs=performance.now()-start;
  await waitFor(async()=>(await invoke("download:get-all")).some(i=>i.id===result.id&&i.status==="completed"),15000,"completed transfer");
  const item=(await invoke("download:get-all")).find(i=>i.id===result.id);assert.equal(checksum(await fs.readFile(item.filePath)),checksum(f.state.data));
  // Explicit toolbar action overrides the automatic focus preference.
  await invoke("settings:set",{key:"bringToFrontOnCapture",value:false});
  await page.evaluate(()=>window.downbound.window.minimize());await waitFor(()=>windowState(proc.pid).minimized,8000,"second minimize");
  await exchange(ws,{type:"show-desktop"});await waitFor(()=>{const state=windowState(proc.pid);return state.visible&&!state.minimized;},10000,"explicit reveal");
  assert.deepEqual(await r.read(profile),config);
  ws.terminate();ws=null;await page.evaluate(()=>window.downbound.window.close()).catch(()=>{});
  await done;await browser.close();browser=null;proc=null;
  client=await connect(profile,resources,{full:true,execPath:exe,allowLaunch:false});await client.request("background.stop");await client.close();client=null;
  await waitFor(()=>{try{process.kill(config.ownerPid,0);return false;}catch(e){return e.code==="ESRCH";}},10000,"owner stopped");
  t.diagnostic(JSON.stringify({restoredMinimizedWindow:true,explicitShow:true,ownerUnchanged:true,bytes:f.state.data.length,hashMatch:true,revealMs}));
 }catch(e){t.diagnostic("Stage: "+stage);throw e;}
 finally{ws?.terminate();if(proc?.exitCode===null){proc.kill();await done;}await browser?.close().catch(()=>{});await client?.close().catch(()=>{});if(config){try{const c=await connect(profile,resources,{full:true,execPath:exe,allowLaunch:false});try{await c.request("background.stop");}finally{await c.close();}}catch{}}}
});
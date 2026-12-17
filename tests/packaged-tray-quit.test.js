"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),net=require("node:net"),{spawn,execFileSync}=require("node:child_process"),{chromium}=require("@playwright/test"),{temporary,waitFor}=require("./helpers"),r=require("../src/main/supervisor/background-rendezvous"),{connect}=require("../src/main/supervisor/background-client"),quit=require("../src/main/supervisor/explicit-quit"),{desktopExitMarkerPath}=require("../src/main/browser-integration/DesktopExitMarker");
const exe=process.env.QA_SUPERVISOR_QUIT_EXE;
const dead=pid=>{try{process.kill(pid,0);return false;}catch(e){return e.code==="ESRCH";}};
async function freePort(){const s=net.createServer();await new Promise((r,j)=>s.listen(0,"127.0.0.1",r).once("error",j));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function trayQuit(pid){
 const source='using System; using System.Text; using System.Runtime.InteropServices; public class QA_Tray { public delegate bool Callback(IntPtr h, IntPtr p); [DllImport("user32.dll")] public static extern bool EnumWindows(Callback c,IntPtr p); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p); [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l); public static bool Quit(uint pid) { bool sent=false; EnumWindows((h,p)=>{uint owner; GetWindowThreadProcessId(h,out owner); if(owner!=pid)return true; var s=new StringBuilder(128); GetClassName(h,s,s.Capacity); if(s.ToString()!="DownboundCandidateTray")return true; sent=PostMessage(h,0x0010,IntPtr.Zero,IntPtr.Zero);return false;},IntPtr.Zero);return sent;} }';
 const command="Add-Type -TypeDefinition '"+source+"'; if(![QA_Tray]::Quit("+pid+")){exit 1}";
 execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",command],{windowsHide:true,timeout:10000});
}
test("explicit native tray quit releases desktop, owner and broker and blocks browser auto restart",{skip:process.platform!=="win32"||!exe,timeout:90000},async t=>{
 const root=await temporary(t,"db-tray-quit-"),profile=path.join(root,"candidate"),resources=path.join(path.dirname(exe),"resources"),marker=desktopExitMarkerPath(path.join(profile,"owner"));
 let proc,browser,done,config;
 async function launch(){
  const port=await freePort();proc=spawn(exe,["--supervisor-background",profile,"--full-owner","--remote-debugging-address=127.0.0.1","--remote-debugging-port="+port],{stdio:"ignore",env:{...process.env,QA_CANDIDATE_NO_MODAL:"1"}});
  done=new Promise(resolve=>proc.once("exit",resolve));
  await waitFor(async()=>{if(proc.exitCode!==null)throw Error("Desktop exited");try{return(await fetch("http://127.0.0.1:"+port+"/json/version",{signal:AbortSignal.timeout(400)})).ok;}catch{return false;}},15000,"CDP");
  browser=await chromium.connectOverCDP("http://127.0.0.1:"+port);
  await waitFor(()=>browser.contexts().some(c=>c.pages().length),20000,"desktop");
  const page=browser.contexts()[0].pages()[0];await page.waitForFunction(()=>!!window.downbound?.invoke);
  const boot=await page.evaluate(()=>window.downbound.invoke("app:bootstrap"));
  config=await r.read(profile);
  return{page,boot};
 }
 async function stopped(){
  await waitFor(()=>dead(config.ownerPid)&&dead(config.pipePid)&&dead(proc.pid),15000,"all three app processes exited");
  assert.equal(await done,0);
  assert.equal(quit.marked(profile),true);
  await fs.access(marker);
  await assert.rejects(fs.stat(path.join(profile,r.NAME)),{code:"ENOENT"});
  await assert.rejects(fs.stat(path.join(profile,"owner","supervisor-owner.lock")),{code:"ENOENT"});
  await browser?.close();browser=null;proc=null;
 }
 try{
  let {boot}=await launch();
  assert.equal(quit.marked(profile),false);
  const start=performance.now();trayQuit(config.pipePid);await stopped();
  const quitMs=performance.now()-start;
  // Exact same reserved profile with the actual browser-launch flag must exit
  // without recreating the owner or the rendezvous.
  const auto=spawn(exe,["--supervisor-background",profile,"--full-owner","--from-browser"],{stdio:"ignore"});
  const exit=await new Promise(resolve=>auto.once("exit",resolve));assert.equal(exit,0);
  assert.equal(quit.marked(profile),true);await assert.rejects(fs.stat(path.join(profile,r.NAME)),{code:"ENOENT"});
  // Actual native host must finish instead of staying resident on a marked exit.
  const cfg=path.join(root,"native.json");await fs.writeFile(cfg,JSON.stringify({port:boot.bridge.port,token:"a".repeat(64),appPath:exe,desktopExitMarker:marker}));
  const host=spawn(exe,[path.join(resources,"native-host","native-host.js"),"--config",cfg],{env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},stdio:["pipe","pipe","ignore"],windowsHide:true});
  let output=Buffer.alloc(0);host.stdout.on("data",b=>output=Buffer.concat([output,b]));
  try{await waitFor(()=>host.exitCode!==null,10000,"native host exit");assert.equal(host.exitCode,0);assert.ok(output.length>=4);assert.equal(JSON.parse(output.subarray(4,4+output.readUInt32LE(0))).type,"desktop-exited");}finally{if(host.exitCode===null)host.kill();}
  const reopened=await launch();assert.equal(quit.marked(profile),false);await assert.rejects(fs.stat(marker),{code:"ENOENT"});
  // Ordinary window close retains the owner; only native tray Quit retires it.
  await reopened.page.evaluate(()=>window.downbound.window.close()).catch(()=>{});
  await waitFor(()=>dead(proc.pid),10000,"frontend window closed");
  assert.equal(dead(config.ownerPid),false);assert.equal(dead(config.pipePid),false);assert.equal(quit.marked(profile),false);
  await browser.close();browser=null;
  const next=performance.now();trayQuit(config.pipePid);await stopped();
  t.diagnostic(JSON.stringify({quitMs,secondQuitMs:performance.now()-next,ownerExited:true,brokerExited:true,desktopExited:true,nativeHostExited:true,blockedBrowserAutoLaunch:true,manualReopen:true}));
 }finally{
  if(proc?.exitCode===null){proc.kill();await done;}
  await browser?.close().catch(()=>{});
  if(config&&!dead(config.ownerPid)){try{const c=await connect(profile,resources,{full:true,execPath:exe,allowLaunch:false});try{await c.request("background.stop");}finally{await c.close();}}catch{}}
 }
});

test("native tray requests confirmation for active transfer, honors Keep running and preserves a resumable file on Quit",{skip:process.platform!=="win32"||!exe,timeout:65000},async t=>{
 const {fixtureServer,checksum}=require("./helpers"),{run}=require("../src/main/supervisor/background-owner"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime"),{startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{createNativeVault}=require("../src/main/supervisor/native-vault");
 const root=await temporary(t,"db-tray-active-"),profile=path.join(root,"candidate"),resources=path.join(path.dirname(exe),"resources");
 await fs.mkdir(profile);await fs.writeFile(path.join(profile,"downbound-candidate-v1"),"Downbound isolated desktop candidate v1\n",{flag:"wx"});
 let hold=true,confirmations=0,blocked=0,closed=false;
 const fixture=await fixtureServer(t,{size:4*1024*1024,delay:5,holdAfterBytes:req=>hold&&req.headers.range!=="bytes=0-0"?256*1024:null});
 let owner,client,desktop,restored,config;
 try{
  owner=await run(profile,resources,{confirmQuit:async()=>++confirmations>1,quitBlocked:()=>{blocked++;},onClosed:()=>{closed=true;}});
  await waitFor(async()=>{try{config=await r.read(profile);return true;}catch{return false;}},10000,"owner ready");
  client=await connect(profile,resources,{execPath:exe,allowLaunch:false});
  desktop=await createDesktopRuntime({request:client.request,heartbeatMs:0});
  assert.equal((await desktop.preferences.set("resumeOnStartup",false)).resumeOnStartup,false);
  const id=await desktop.jobs.add({url:fixture.url+"/file.bin",filename:"resume.bin",startImmediately:true});
  await waitFor(async()=>{await desktop.refresh();return desktop.library.get(id)?.status==="downloading";},10000,"active");
  await desktop.close();desktop=null;await client.close();client=null;
  trayQuit(config.pipePid);await waitFor(()=>confirmations===1,5000,"first confirmation");
  assert.equal(quit.marked(profile),false);assert.equal(closed,false);assert.equal(dead(config.pipePid),false);
  trayQuit(config.pipePid);await waitFor(()=>closed,15000,"confirmed shutdown");
  assert.equal(confirmations,2);assert.equal(blocked,0);assert.equal(quit.marked(profile),true);assert.equal(dead(config.pipePid),true);
  await assert.rejects(fs.stat(path.join(profile,"owner","supervisor-owner.lock")),{code:"ENOENT"});
  quit.clear(profile);hold=false;
  restored=await startIsolatedOwner({profile:path.join(profile,"owner"),downloadPath:path.join(profile,"downloads"),binPath:path.join(resources,"bin"),extensionPath:path.join(resources,"extension"),preview:false,safeStorage:createNativeVault(r.helperPath(resources),profile)});
  const item=restored.services.manager.requireItem(id);assert.equal(item.status,"paused");
  assert.notEqual(restored.services.manager.resume(id),false);
  await waitFor(()=>restored.services.manager.requireItem(id).status==="completed",15000,"resumed");
  assert.equal(checksum(await fs.readFile(path.join(profile,"downloads","resume.bin"))),checksum(fixture.state.data));
  t.diagnostic(JSON.stringify({confirmations,keepRunning:true,confirmedShutdown:true,pausedPersisted:true,resumeHashMatch:true,bytes:fixture.state.data.length,confirmationUI:"controlled callback, not live dialog"}));
 }finally{await desktop?.close().catch(()=>{});await client?.close().catch(()=>{});await owner?.close().catch(()=>{});await restored?.close().catch(()=>{});}
});
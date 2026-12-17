"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),net=require("node:net"),{spawn}=require("node:child_process"),{chromium}=require("@playwright/test"),{temporary,fixtureServer,waitFor,checksum}=require("./helpers"),{connect}=require("../src/main/supervisor/background-client"),{createCompatibilityClient}=require("../src/main/supervisor/compatibility"),{createSerializedRequest}=require("../src/main/supervisor/serialized-request"),r=require("../src/main/supervisor/background-rendezvous");
const exe=process.env.QA_SUPERVISOR_FULL_EXE;
function deadline(p,ms,message){let timer;return Promise.race([p,new Promise((_,j)=>{timer=setTimeout(()=>j(Error(message)),ms);})]).finally(()=>clearTimeout(timer));}
async function freePort(){const server=net.createServer();await new Promise((r,j)=>server.listen(0,"127.0.0.1",r).once("error",j));const port=server.address().port;await new Promise(r=>server.close(r));return port;}
test("actual full-feature owner and approved renderer, all original IPC names, real transfer, desktop exit/reopen",{skip:process.platform!=="win32"||!exe,timeout:75000},async t=>{
 const root=await temporary(t,"db-full-owner-"),profile=path.join(root,"candidate"),resources=path.join(path.dirname(exe),"resources");
 let release,blocked=0;const gate=new Promise(r=>release=r);
 const fixture=await fixtureServer(t,{size:4*1024*1024,extra:async(req,res,url,state)=>{
  if(req.method!=="GET"||req.headers.range==="bytes=0-0")return false;
  const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/),start=range?Number(range[1]):0,end=range&&range[2]?Math.min(Number(range[2]),state.data.length-1):state.data.length-1;
  const headers={"Content-Type":"application/octet-stream","Content-Length":end-start+1,"Accept-Ranges":"bytes","ETag":state.etag};
  if(range)headers["Content-Range"]="bytes "+start+"-"+end+"/"+state.data.length;
  res.writeHead(range?206:200,headers);const mid=Math.min(end+1,start+65536);res.write(state.data.subarray(start,mid));blocked++;await gate;if(!res.destroyed)res.end(state.data.subarray(mid,end+1));return true;
 }});
 let app,client,config,stage="startup";
 const absent=async p=>{try{await fs.stat(p);return false;}catch(e){return e.code==="ENOENT";}};
 async function launch(){
  const port=await freePort(),proc=spawn(exe,[...(process.env.QA_SUPERVISOR_DEFAULT_TEST==="1"?["--test-background-root",profile]:["--supervisor-background",profile,"--full-owner"]),"--remote-debugging-address=127.0.0.1","--remote-debugging-port="+port],{stdio:"ignore",env:{...process.env,QA_CANDIDATE_NO_MODAL:"1"}});
  const done=new Promise((resolve,reject)=>{proc.once("error",reject);proc.once("exit",(code,signal)=>resolve({code,signal}));});done.catch(()=>{});
  app={proc,done};
  await waitFor(async()=>{if(proc.exitCode!==null)throw Error("Desktop exited before launch");try{return(await fetch("http://127.0.0.1:"+port+"/json/version",{signal:AbortSignal.timeout(400)})).ok;}catch{return false;}},15000,"CDP");
  app.browser=await chromium.connectOverCDP("http://127.0.0.1:"+port,{timeout:5000});
  await waitFor(()=>app.browser.contexts().some(c=>c.pages().length),20000,"desktop window");
  app.page=app.browser.contexts()[0].pages()[0];await app.page.waitForFunction(()=>!!window.downbound?.invoke,null,{timeout:10000});
 }
 async function quit(){
  const a=app;await a.page.evaluate(()=>{window.downbound.window.close();return true;}).catch(()=>{});
  assert.deepEqual(await deadline(a.done,10000,"Desktop process exit"),{code:0,signal:null});await a.browser.close().catch(()=>{});app=null;
 }
 const invoke=(channel,...args)=>app.page.evaluate(({channel,args})=>window.downbound.invoke(channel,...args),{channel,args});
 try{
  const start=performance.now();await launch();const boot=await invoke("app:bootstrap"),launchMs=performance.now()-start;
  assert.equal(boot.desktop,true);assert.equal(boot.downloads.length,0);assert.ok("firstRunCompleted" in boot.settings);assert.ok("port" in boot.bridge);
  config=await r.read(profile);assert.notEqual(config.ownerPid,app.proc.pid);
  stage="compatibility calls";
  const providers=await invoke("media:provider-status");assert.ok(Array.isArray(providers));for(const id of ["youtube","tiktok","instagram","facebook","universal-public"])assert.ok(providers.some(x=>x.id===id),id);
  assert.equal(typeof (await invoke("browser:pairing-key","chrome")),"string");
  assert.ok(Array.isArray(await invoke("browser:detect")));
  assert.ok(await invoke("debrid:status"));assert.ok(await invoke("phone:status"));assert.ok(await invoke("vpn:status"));
  await invoke("settings:set",{key:"theme",value:"graphite"});assert.equal((await invoke("settings:get-all")).theme,"graphite");
  await invoke("settings:set",{key:"firstRunCompleted",value:true});
  const tag=await invoke("download-tags:create",{name:"Fixture tag"});assert.ok((await invoke("download-tags:list")).some(x=>x.name==="Fixture tag"));
  const file=await invoke("download:add",{url:fixture.url+"/file.bin",filename:"owner.bin",startImmediately:true});
  await waitFor(async()=>blocked>0&&(await invoke("download:get-all")).find(x=>x.id===file)?.status==="downloading",10000,"active");
  const key="TestOnlyKey0-NotARealMegaKey_abcdefghijklmn",mega=await invoke("download:add",{url:"https://mega.nz/file/vjRhRRxR#"+key,startImmediately:false});
  assert.equal((await invoke("download:get-all")).find(x=>x.id===mega).url,"https://mega.nz/file/vjRhRRxR");
  stage="desktop exit";await quit();assert.deepEqual(await r.read(profile),config);
  stage="independent transfer";client=await connect(profile,resources,{execPath:exe,full:true});let send=createSerializedRequest(client.request),compat=createCompatibilityClient(send,{full:true});
  assert.equal((await compat.invoke("download:get-all")).find(x=>x.id===file).status,"downloading");
  await assert.rejects(client.request("background.stop"),{code:"BUSY"});release();
  await waitFor(async()=>(await compat.invoke("download:get-all")).find(x=>x.id===file)?.status==="completed",15000,"completed");
  assert.equal(checksum(await fs.readFile(path.join(profile,"downloads","owner.bin"))),checksum(fixture.state.data));
  await send.close();await client.close();client=null;
  stage="reopen";const restart=performance.now();await launch();const restored=await invoke("app:bootstrap"),reopenMs=performance.now()-restart;
  assert.deepEqual(await r.read(profile),config);assert.equal(restored.downloads.find(x=>x.id===file).status,"completed");assert.equal(restored.settings.theme,"graphite");assert.ok(restored.downloads.some(x=>x.id===mega));assert.equal(JSON.stringify(restored).includes(key),false);
  stage="final stop";await quit();client=await connect(profile,resources,{execPath:exe,full:true});
  assert.deepEqual(await client.request("background.stop"),{stopping:true});await client.close();client=null;
  await waitFor(async()=>await absent(path.join(profile,"owner","supervisor-owner.lock"))&&await absent(path.join(profile,r.NAME)),10000,"owner clean stop");
  await waitFor(()=>{try{process.kill(config.ownerPid,0);return false;}catch(e){return e.code==="ESRCH";}},10000,"owner process exit");
  t.diagnostic(JSON.stringify({launchMs,reopenMs,bytes:fixture.state.data.length,hashMatch:true,fullProviderRegistry:true,megaAdmission:true,tagCreated:!!tag,settingsPersisted:true,sameOwner:true,desktopExitVerified:true}));
 }catch(e){t.diagnostic("Stage: "+stage);for(const name of ["owner-startup-error.json","startup-error.json","shutdown-stage.json"])try{t.diagnostic(name+": "+await fs.readFile(path.join(profile,name),"utf8"));}catch{}throw e;}
 finally{release();if(app){if(app.proc.exitCode===null)app.proc.kill();await deadline(app.done,5000,"cleanup").catch(()=>{});await app.browser?.close().catch(()=>{});}await client?.close().catch(()=>{});if(!(await absent(path.join(profile,r.NAME)))){try{const c=await connect(profile,resources,{execPath:exe,full:true});try{await c.request("background.stop");}finally{await c.close();}}catch{}}}
});
"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),net=require("node:net"),{spawn}=require("node:child_process"),{chromium}=require("@playwright/test"),{temporary,fixtureServer,waitFor,checksum}=require("./helpers"),{connect}=require("../src/main/supervisor/background-client"),r=require("../src/main/supervisor/background-rendezvous");
const exe=process.env.QA_SUPERVISOR_BACKGROUND_EXE;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){const server=net.createServer();await new Promise((r,j)=>server.listen(0,"127.0.0.1",r).once("error",j));const port=server.address().port;await new Promise(r=>server.close(r));return port;}
function deadline(p,ms,message){let timer;return Promise.race([p,new Promise((_,j)=>{timer=setTimeout(()=>j(Error(message)),ms);})]).finally(()=>clearTimeout(timer));}
test("packaged desktop actually exits while owner downloads; reconnect and clean owner stop",{skip:process.platform!=="win32"||!exe,timeout:60000},async t=>{
 const root=await temporary(t,"db-packaged-background-"),profile=path.join(root,"candidate"),resources=path.join(path.dirname(exe),"resources");
 let release,blocked=0;const gate=new Promise(r=>release=r);
 const fixture=await fixtureServer(t,{size:8*1024*1024,extra:async(req,res,url,state)=>{
  if(req.method!=="GET"||req.headers.range==="bytes=0-0")return false;
  const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/),start=range?Number(range[1]):0,end=range&&range[2]?Math.min(Number(range[2]),state.data.length-1):state.data.length-1;
  const headers={"Content-Type":"application/octet-stream","Content-Length":end-start+1,"Accept-Ranges":"bytes","ETag":state.etag};
  if(range)headers["Content-Range"]="bytes "+start+"-"+end+"/"+state.data.length;
  res.writeHead(range?206:200,headers);const mid=Math.min(end+1,start+65536);res.write(state.data.subarray(start,mid));blocked++;
  await gate;if(!res.destroyed)res.end(state.data.subarray(mid,end+1));return true;
 }});
 let app,client,config,stage="startup";
 const absent=async p=>{try{await fs.stat(p);return false;}catch(e){return e.code==="ENOENT";}};
 async function launch(){
  const port=await freePort(),proc=spawn(exe,["--supervisor-background",profile,"--remote-debugging-address=127.0.0.1","--remote-debugging-port="+port],{stdio:"ignore",env:{...process.env,QA_CANDIDATE_NO_MODAL:"1"}});
  const done=new Promise((resolve,reject)=>{proc.once("error",reject);proc.once("exit",(code,signal)=>resolve({code,signal}));});done.catch(()=>{});
  app={proc,done};
  await waitFor(async()=>{if(proc.exitCode!==null)throw Error("Desktop exited before launch");try{return(await fetch("http://127.0.0.1:"+port+"/json/version",{signal:AbortSignal.timeout(400)})).ok;}catch{return false;}},12000,"CDP");
  app.browser=await chromium.connectOverCDP("http://127.0.0.1:"+port,{timeout:5000});
  await waitFor(()=>app.browser.contexts().some(c=>c.pages().length),10000,"desktop window");
  app.page=app.browser.contexts()[0].pages()[0];await app.page.waitForFunction(()=>!!window.downbound?.invoke,null,{timeout:10000});
  return app;
 }
 async function quit(){
  const a=app;
  await a.page.evaluate(()=>{window.downbound.window.close();return true;}).catch(()=>{});
  const result=await deadline(a.done,10000,"Desktop process exit deadline");
  assert.deepEqual(result,{code:0,signal:null});await a.browser.close().catch(()=>{});app=null;
 }
 try{
  const start=performance.now();await launch();
  const boot=await app.page.evaluate(()=>window.downbound.invoke("app:bootstrap")),launchMs=performance.now()-start;
  assert.equal(boot.downloads.length,0);config=await r.read(profile);const first=app.proc.pid;
  assert.notEqual(config.ownerPid,first);
  const id=await app.page.evaluate(url=>window.downbound.invoke("download:add",{url,filename:"background.bin",startImmediately:true}),fixture.url+"/file.bin");
  await waitFor(async()=>blocked>0&&(await app.page.evaluate(id=>window.downbound.invoke("download:get-all").then(rows=>rows.find(x=>x.id===id)?.status),id))==="downloading",10000,"active partially delivered transfer");
  stage="first desktop quit";await quit();assert.deepEqual(await r.read(profile),config);
  process.kill(config.ownerPid,0);process.kill(config.pipePid,0);
  stage="background reconnect";client=await connect(profile,resources,{execPath:exe});
  const row=await client.request("unified.get",{id});assert.equal(row.status,"downloading");
  await assert.rejects(client.request("background.stop"),{code:"BUSY"});
  const started=performance.now();release();await waitFor(async()=>(await client.request("unified.get",{id})).status==="completed",15000,"completed independent transfer");
  const backgroundMs=performance.now()-started;assert.equal(checksum(await fs.readFile(path.join(profile,"downloads","background.bin"))),checksum(fixture.state.data));
  await client.close();client=null;
  stage="reopen";const restart=performance.now();await launch();const restored=await app.page.evaluate(()=>window.downbound.invoke("app:bootstrap"));
  assert.notEqual(app.proc.pid,first);assert.deepEqual(await r.read(profile),config);assert.equal(restored.downloads.find(x=>x.id===id).status,"completed");
  const reconnectMs=performance.now()-restart;stage="second desktop quit";await quit();
  stage="owner stop";client=await connect(profile,resources,{execPath:exe});assert.deepEqual(await client.request("background.stop"),{stopping:true});await client.close();client=null;
  await waitFor(async()=>await absent(path.join(profile,"owner","supervisor-owner.lock"))&&await absent(path.join(profile,r.NAME)),10000,"background owner clean shutdown");
  t.diagnostic(JSON.stringify({launchMs,reconnectMs,backgroundMs,bytes:fixture.state.data.length,hashMatch:true,sameOwner:true,busyStopDenied:true,cleanShutdown:true,desktopExitVerified:true}));
 }catch(e){t.diagnostic("Stage: "+stage);for(const name of ["shutdown-stage.json","startup-error.json"])try{t.diagnostic(name+": "+await fs.readFile(path.join(profile,name),"utf8"));}catch{}throw e;}
 finally{
  release();if(app){app.proc.kill();await deadline(app.done,5000,"cleanup exit").catch(()=>{});await app.browser?.close().catch(()=>{});}
  await client?.close().catch(()=>{});
  if(!(await absent(path.join(profile,r.NAME)))){try{const cleanup=await connect(profile,resources,{execPath:exe});try{await waitFor(async()=>{try{await cleanup.request("background.stop");return true;}catch(e){if(e.code!=="BUSY")throw e;return false;}},6000,"cleanup owner stop");}finally{await cleanup.close();}}catch{}}
 }
});
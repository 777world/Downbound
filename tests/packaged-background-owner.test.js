"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{spawn}=require("node:child_process"),{temporary,fixtureServer,waitFor,checksum}=require("./helpers"),{connect}=require("../src/main/supervisor/background-client"),r=require("../src/main/supervisor/background-rendezvous"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime");
const exe=process.env.QA_SUPERVISOR_BACKGROUND_EXE;
test("packaged detached owner and standalone native client survive session retirement, finish real file and stop",{skip:process.platform!=="win32"||!exe,timeout:40000},async t=>{
 const root=await temporary(t,"db-background-owner-"),profile=path.join(root,"candidate"),resources=path.join(path.dirname(exe),"resources"),fixture=await fixtureServer(t,{size:8*1024*1024,delay:40});
 await fs.mkdir(profile);await fs.writeFile(path.join(profile,"downbound-candidate-v1"),"Downbound isolated desktop candidate v1\n",{flag:"wx"});
 const owner=spawn(exe,[path.join(resources,"headless-launcher.js"),"--supervisor-background-owner",profile],{stdio:"ignore",windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:"1"}});
 const done=new Promise(resolve=>owner.once("close",resolve));let client,desktop,config;
 try{
 const start=performance.now();await waitFor(async()=>{try{config=await r.read(profile);return true;}catch{return false;}},10000,"rendezvous");
 client=await connect(profile,resources,{execPath:exe});const startupMs=performance.now()-start;
 assert.equal(config.ownerPid,owner.pid);
 const sealed=Buffer.from(config.sealed,"base64");assert.throws(()=>r.protect(r.helperPath(resources),"unseal",profile+"-wrong",sealed),/protection failed/);
 desktop=await createDesktopRuntime({request:client.request,heartbeatMs:0});
 const id=await desktop.jobs.add({url:fixture.url+"/file.bin",filename:"owner.bin",startImmediately:true});
 await waitFor(async()=>{await desktop.refresh();return desktop.library.get(id)?.status==="downloading";},5000,"active");
 await desktop.close();desktop=null;await client.close();client=null;
 assert.equal(owner.exitCode,null);
 const restart=performance.now();client=await connect(profile,resources,{execPath:exe});
 assert.deepEqual(await r.read(profile),config);const reconnectMs=performance.now()-restart;
 assert.equal((await client.request("unified.get",{id})).status,"downloading");
 await assert.rejects(client.request("background.stop"),{code:"BUSY"});
 await waitFor(async()=>{const row=await client.request("unified.get",{id});return row.status==="completed";},20000,"completed");
 assert.equal(checksum(await fs.readFile(path.join(profile,"downloads","owner.bin"))),checksum(fixture.state.data));
 assert.deepEqual(await client.request("background.stop"),{stopping:true});await client.close();client=null;
 assert.equal(await Promise.race([done,new Promise((_,j)=>setTimeout(()=>j(Error("Owner stop timeout")),8000))]),0);
 await assert.rejects(fs.stat(path.join(profile,r.NAME)),{code:"ENOENT"});
 await assert.rejects(fs.stat(path.join(profile,"owner","supervisor-owner.lock")),{code:"ENOENT"});
 t.diagnostic(JSON.stringify({startupMs,reconnectMs,bytes:fixture.state.data.length,hashMatch:true,sessionRetirement:true,busyStopDenied:true,dpapiBinding:true,cleanShutdown:true}));
 }finally{await desktop?.close().catch(()=>{});await client?.close().catch(()=>{});if(owner.exitCode===null){owner.kill();await done;}}
});
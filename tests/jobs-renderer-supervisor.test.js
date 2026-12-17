"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{fork}=require("node:child_process");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers");
const dotnet=process.env.QA_TRAY_DOTNET,pipeDll=process.env.QA_PIPE_DLL,vaultDll=process.env.QA_VAULT_DLL,nativeExe=process.env.QA_NATIVE_HELPER_EXE;
test("approved Add Download and bulk controls synchronize two real transfers",{skip:process.platform!=="win32"||!dotnet||!pipeDll||!vaultDll||!nativeExe,timeout:60000},async t=>{
 const root=await temporary(t,"downbound-controls-ui-"),clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);
 const fixture=await fixtureServer(t,{size:64*1024*1024,delay:120});
 const owner=fork(path.join(__dirname,"fixtures/jobs-renderer-owner.cjs"),[root,fixture.url+"/file.bin",dotnet,pipeDll,vaultDll,nativeExe,require("electron")],{silent:true,execArgv:[],env:{...process.env,QA_SUPERVISOR_SNAPSHOTS:"off"}});
 const messages=[];owner.on("message",m=>messages.push(m));owner.stdout.resume();let stderr="";owner.stderr.on("data",b=>stderr=(stderr+b).slice(-4096));
 const done=new Promise((resolve,reject)=>{owner.once("error",reject);owner.once("close",resolve)});done.catch(()=>{});
 const event=async(predicate,label,timeout=18000)=>{await waitFor(()=>messages.some(predicate)||owner.exitCode!==null,timeout,label);const m=messages.find(predicate);assert.ok(m,"Missing "+label+" "+stderr);return m;};
 try{
 const ready=await event(m=>m.type==="ready","owner ready");
 const tray=(state,n)=>event(m=>m.type===(state==="quit-request"?"tray":state==="quit-busy"?"owner-policy":"renderer")&&m.event===state&&(n===undefined||m.launches===n),state);
 owner.send({type:"show"});const first=await tray("launched",1);await tray("client-closed",1);
 const a=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.equal(a.pid,first.pid);assert.equal(a.ownerPid,owner.pid);assert.equal(a.renderer,true);assert.equal(a.lostAcknowledgementRecovered,true);assert.ok(a.receiptQueries>0);assert.ok(a.pausedBytes>0);assert.deepEqual(a.errors,[]);assert.equal(a.transfers.length,2);assert.equal(a.bulkVerified,true);
 const terminal=await event(m=>m.type==="terminal","transfer completion",25000);
 assert.equal(terminal.items[0].status,"completed");assert.equal(terminal.items[1].status,"completed");
 const output=await fs.readFile(path.join(root,"out","resume-fixture.bin"));assert.equal(checksum(output),checksum(fixture.state.data));const added=await fs.readFile(path.join(root,"out","added-fixture.bin"));assert.equal(checksum(added),checksum(fixture.state.data));
 owner.send({type:"show"});const second=await tray("launched",2);await tray("client-closed",2);
 const b=JSON.parse(await fs.readFile(path.join(clientRoot,"client-2.json"),"utf8"));assert.notEqual(first.pid,second.pid);assert.equal(b.ownerPid,owner.pid);assert.equal(b.transfers.find(r=>r.id===ready.ids[0]).status,"completed");assert.equal(b.transfers.length,2);assert.ok(b.transfers.every(r=>r.status==="completed"));
 owner.send({type:"quit"});await tray("quit-request");assert.equal((await event(m=>m.type==="broker-exit","broker exit")).code,0);owner.send({type:"stop"});assert.equal(await done,0);
 if(process.env.QA_RENDERER_EVIDENCE){await fs.mkdir(process.env.QA_RENDERER_EVIDENCE,{recursive:true});for(const name of ["client-1.json","client-2.json","client-1.json.png","client-2.json.png"])await fs.copyFile(path.join(clientRoot,name),path.join(process.env.QA_RENDERER_EVIDENCE,name));}
 t.diagnostic(JSON.stringify({actualRenderer:true,addVerified:true,bulkPauseResume:true,lostAcknowledgementRecovered:true,pausedBytes:a.pausedBytes,bytes:output.length+added.length,sha256:checksum(output),receiptQueries:a.receiptQueries,reconnected:true}));
 }catch(e){for(const i of [1,2])try{t.diagnostic(await fs.readFile(path.join(clientRoot,"client-"+i+".json.error"),"utf8"));}catch{}throw e;}finally{if(owner.exitCode===null){if(owner.connected)owner.send({type:"stop"});const timer=setTimeout(()=>owner.kill(),10000);await done.catch(()=>{});clearTimeout(timer);}}
});

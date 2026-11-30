"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{createHash}=require("node:crypto");
const {ChunkDownloader}=require("../src/main/engine/ChunkDownloader"),{HttpConnectionBudget}=require("../src/main/engine/http-connection-budget"),{fixtureServer,temporary,waitFor}=require("./helpers");
const total=128*1024*1024;
test("large write-behind pauses during a real checkpoint and resumes exact bytes",async t=>{
 const fixture=await fixtureServer(t,{size:1024,delay:1});
 const dir=await temporary(t,"downbound-large-writebehind-"),id="large-resume",filename="file.bin",url=fixture.url+"/large";
 const options={id,filename,url,savePath:dir,connections:4,requestBudget:new HttpConnectionBudget({global:4,initial:4,maximum:4})};
 const first=new ChunkDownloader(options);let failure;first.on("error",(_,e)=>failure=e);
 // Inject latency only into this test instance's real checkpoint operation.
 const prepare=first.prepare.bind(first);let checkpointStarted=false,checkpointFinished=false;
 first.prepare=async info=>{await prepare(info);const commit=first.partials.checkpointPositioned.bind(first.partials);first.partials.checkpointPositioned=async(...args)=>{checkpointStarted=true;await new Promise(r=>setTimeout(r,150));await commit(...args);checkpointFinished=true}};
 const task=first.start();t.after(async()=>{await first.pause();await task});
 await waitFor(()=>checkpointStarted&&!checkpointFinished,20000,"background checkpoint starts");
 await first.pause();await task;
 assert.equal(first.status,"paused",failure?.message);assert.equal(checkpointFinished,true);
 const state=JSON.parse(await fs.readFile(path.join(dir,".downbound-"+id+".json"),"utf8"));
 const durable=state.offsets.reduce((a,b)=>a+b,0);
 assert.ok(durable>0&&durable<total);
 assert.equal(first.downloadedSize,durable);
 await assert.rejects(fs.stat(path.join(dir,filename)),e=>e.code==="ENOENT");
 const second=new ChunkDownloader({...options,requestBudget:new HttpConnectionBudget({global:4,initial:4,maximum:4})});second.on("error",(_,e)=>failure=e);await second.start();
 assert.equal(second.status,"completed",failure?.message);const out=await fs.readFile(path.join(dir,filename));
 assert.equal(out.length,total);
 const expected=createHash("sha256"),block=Buffer.alloc(1048576,0x23);for(let i=0;i<128;i++)expected.update(block);
 assert.equal(createHash("sha256").update(out).digest("hex"),expected.digest("hex"));
 assert.ok(fixture.state.maxActive<=4);
 console.log(JSON.stringify({durableBytesAtPause:durable,total,peak:fixture.state.maxActive}));
});

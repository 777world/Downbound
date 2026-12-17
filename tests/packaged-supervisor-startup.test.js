"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{_electron:electron}=require("@playwright/test"),{temporary,fixtureServer,waitFor,checksum}=require("./helpers");
const exe=process.env.QA_SUPERVISOR_CANDIDATE_EXE;
test("packaged candidate uses actual main entry, separate owner, real renderer IPC and persistent history",{skip:process.platform!=="win32"||!exe,timeout:60000},async t=>{
 const root=await temporary(t,"db-packaged-startup-"),profile=path.join(root,"candidate"),fixture=await fixtureServer(t,{size:4*1024*1024});
 let app;
 try{
 const start=performance.now();
 app=await electron.launch({executablePath:exe,args:["--supervisor-candidate",profile],timeout:20000});
 const page=await app.firstWindow({timeout:20000}),errors=[];page.on("pageerror",e=>errors.push(e.message));
 await page.waitForFunction(()=>window.downbound?.desktop===true,null,{timeout:10000});
 const boot=await page.evaluate(()=>window.downbound.invoke("app:bootstrap"));
 const launchMs=performance.now()-start;
 assert.equal(boot.desktop,true);assert.equal(boot.downloads.length,0);
 const ownerPid=Number(await fs.readFile(path.join(profile,"owner","supervisor-owner.lock"),"utf8"));
 assert.notEqual(ownerPid,app.process().pid);process.kill(ownerPid,0);
 const addStart=performance.now();
 const id=await page.evaluate(url=>window.downbound.invoke("download:add",{url,filename:"candidate.bin",startImmediately:true}),fixture.url+"/file.bin");
 await page.waitForFunction(id=>document.querySelector('[data-download-row="'+id+'"]')!==null,id,{timeout:10000});
 await waitFor(async()=>{const rows=await page.evaluate(()=>window.downbound.invoke("download:get-all"));return rows.find(r=>r.id===id)?.status==="completed";},15000,"completed packaged transfer");
 const transferMs=performance.now()-addStart,file=path.join(profile,"downloads","candidate.bin");
 assert.equal(checksum(await fs.readFile(file)),checksum(fixture.state.data));
 await page.evaluate(()=>window.downbound.invoke("settings:set",{key:"theme",value:"graphite"}));
 assert.equal((await page.evaluate(()=>window.downbound.invoke("settings:get-all"))).theme,"graphite");
 assert.deepEqual(errors,[]);
 await app.close();app=null;await waitFor(async()=>{try{await fs.stat(path.join(profile,"owner","supervisor-owner.lock"));return false;}catch(e){return e.code==="ENOENT";}},5000,"owner release");
 app=await electron.launch({executablePath:exe,args:["--supervisor-candidate",profile],timeout:20000});
 const second=await app.firstWindow({timeout:15000});const restored=await second.evaluate(()=>window.downbound.invoke("app:bootstrap"));
 assert.equal(restored.downloads.find(r=>r.id===id).status,"completed");assert.equal(restored.settings.theme,"graphite");
 await app.close();app=null;
 t.diagnostic(JSON.stringify({launchMs,transferMs,bytes:fixture.state.data.length,sha256:checksum(fixture.state.data),separateOwner:true,settingsPersisted:true,historyRestored:true,rendererPageErrors:errors.length}));
 }finally{await app?.close().catch(()=>{});}
});
"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {createServices}=require("../src/main/services");
const {DebridService}=require("../src/main/media/DebridService");
const {validatePublicUrl,validatePublicHeaders}=require("../src/main/engine/public-transfer-policy");
const root=path.resolve(__dirname,"..");
const link="https://server.download.real-debrid.com/d/fixture-secret/file.zip";
test("private Debrid queue is integrated with actual manager, single-use preview, no signed URL in renderer or persistent history",async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-debrid-qa-"));let services;
 const options={userDataPath:path.join(dir,"profile"),downloadPath:path.join(dir,"out"),binPath:path.join(root,"bin"),extensionPath:path.join(root,"dist-extension"),port:0,startTransfers:false};
 try{
  services=await createServices(options);let closed=0;
  services.debrid.makeClient=()=>({account:async()=>({connected:true,username:"fixture",type:"premium"}),resolveLink:async()=>({url:link,filename:"file.zip",filesize:12345,provider:"real-debrid"}),close(){closed++}});
  const account=await services.debrid.connect("fixture-token-not-real");assert.equal(account.connected,true);
  const info=await services.debrid.analyze("https://example.org/file.zip");
  assert.equal(info.filesize,12345);assert.equal(JSON.stringify(info).includes("fixture-secret"),false);
  const id=await services.debrid.enqueue(info.id);
  assert.equal(services.manager.requireItem(id).url,link);
  const row=services.manager.getAll().find(x=>x.id===id);
  assert.equal(row.privateSession,true);assert.equal(row.url,"https://real-debrid.com/");assert.equal(JSON.stringify(row).includes("fixture-secret"),false);
  await assert.rejects(services.debrid.enqueue(info.id),/expired/);
  await assert.rejects(services.manager.addDownload({url:link,networkPolicy:"debrid-private",debridExpectedSize:12345}),/private/);
  await assert.rejects(services.manager.addDownload({url:link.replace("file.zip","different.zip"),networkPolicy:"debrid-private",privateSession:true}),/size-checked/);
  assert.equal(services.debrid.disconnect().connected,false);assert.equal(closed,1);
  await services.close();services=null;
  services=await createServices(options);assert.equal(services.manager.getAll().some(x=>x.id===id),false);
 }finally{await services?.close();await fs.rm(dir,{recursive:true,force:true})}
});
test("Debrid URL scope never allows other hosts, ports, credentials, HTTP or arbitrary headers",()=>{
 assert.equal(validatePublicUrl(link,"debrid-private"),link);
 for(const value of ["https://download.real-debrid.com.evil.invalid/file","https://evil.invalid/file","http://server.download.real-debrid.com/file","https://server.download.real-debrid.com:444/file","https://user:secret@server.download.real-debrid.com/file"])assert.throws(()=>validatePublicUrl(value,"debrid-private"));
 assert.throws(()=>validatePublicHeaders({Authorization:"token"}));
});
test("disconnect revokes previews, and pending account operation cannot restore a disconnected session",async()=>{
 let release;const d=new DebridService({manager:{},makeClient:()=>({account:()=>new Promise(r=>release=r),close(){}})});
 const pending=d.connect("fixture");d.disconnect();release({connected:true});await assert.rejects(pending,/cancelled/);assert.equal(d.status().connected,false);
});

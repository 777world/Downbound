"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const fs=require("node:fs/promises");
const path=require("node:path");
const os=require("node:os");
const {once}=require("node:events");
const {createHash}=require("node:crypto");
const {DownloadManager}=require("../src/main/engine/DownloadManager");
const {TransferWorker}=require("../src/main/engine/transfer-worker");
const {Database}=require("../src/main/database/database");
const {DownloadsRepo}=require("../src/main/database/downloads-repo");
const {mirrorPlan,nextMirror}=require("../src/main/engine/mirror-plan");
const {waitFor}=require("./helpers");
const good=Buffer.alloc(200000,31),bad=Buffer.alloc(200000,32);
const digest=createHash("sha256").update(good).digest("hex");

test("mirror plans reject ambiguous or authenticated sources and unsafe fallback decisions",()=>{
  const input={kind:"file",mirrorUrls:["https://mirror.example/file"],expectedSha256:digest};
  assert.deepEqual(mirrorPlan("https://example.com/file",input),{mirrorUrls:input.mirrorUrls,expectedSha256:digest,mirrorIndex:0});
  for(const changes of [{mirrorUrls:[]},{mirrorUrls:["https://example.com/file"]},{mirrorUrls:["http://mirror.example/file"]},{mirrorUrls:["https://mirror.example/file?token=x"]},{mirrorUrls:["https://mega.nz/file/test"]},{headers:{Cookie:"secret"}},{privateSession:true},{networkPolicy:"archive-public"},{expectedSha256:"bad"}])
    assert.throws(()=>mirrorPlan("https://example.com/file",{...input,...changes}));
  const item=mirrorPlan("https://example.com/file",input);
  for(const error of [{statusCode:429,retryable:true},{statusCode:403,retryable:true},{code:"AUTH_REQUIRED",retryable:true},{retryAfterMs:1000,retryable:true}])
    assert.equal(nextMirror(item,error),false);
  assert.equal(nextMirror(item,{statusCode:404}),true);
  assert.equal(nextMirror(item,{code:"CHECKSUM_MISMATCH"}),false);
});

test("real worker switches from 404 to corrupted mirror to correct file, preserving history and SHA256", {timeout:30000}, async t=>{
  const requests=[];
  const server=http.createServer((req,res)=>{
    requests.push({url:req.url,range:req.headers.range});
    if(req.url==="/missing"){res.writeHead(404);res.end();return;}
    if(req.url==="/auth"){res.writeHead(401);res.end();return;}
    const data=req.url==="/bad"?bad:good;
    res.setHeader("Content-Type","application/octet-stream");
    res.setHeader("Content-Length",data.length);
    res.end(data);
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-mirrors-"));
  const db=new Database(folder);await db.initialize();
  const repo=new DownloadsRepo(db);
  const worker=new TransferWorker("http");
  const manager=new DownloadManager({settings:{defaultDownloadPath:folder,maxConcurrentDownloads:1,retryAttempts:0},downloadsRepo:repo,tempPath:path.join(folder,"work"),engineFactory:(_item,options)=>worker.createTransfer(options)});
  t.after(async()=>{try{await manager.shutdown();await worker.close();}finally{db.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(folder,{recursive:true,force:true});}});
  const id=await manager.addDownload({url:base+"/missing",mirrorUrls:[base+"/bad",base+"/good"],expectedSha256:digest,filename:"verified.bin"});
  await waitFor(()=>manager.requireItem(id).status==="completed",15000,"verified mirror completion");
  const item=manager.requireItem(id);
  assert.equal(item.url,base+"/missing");
  assert.equal(item.mirrorIndex,2);
  assert.equal(item.filename,"verified.bin");
  assert.deepEqual(await fs.readFile(item.filePath),good);
  assert.equal(repo.get(id).mirrorIndex,2);
  assert.equal(repo.get(id).expectedSha256,digest);
  assert.ok(requests.some(r=>r.url==="/bad"));
  assert.ok(requests.some(r=>r.url==="/good"));
  const blocked=await manager.addDownload({url:base+"/auth",mirrorUrls:[base+"/good"],expectedSha256:digest,filename:"blocked.bin"});
  await waitFor(()=>manager.requireItem(blocked).status==="failed",5000,"authentication failure");
  assert.equal(manager.requireItem(blocked).mirrorIndex,0);
  await assert.rejects(fs.access(path.join(folder,"blocked.bin")));
  const wrong=await manager.addDownload({url:base+"/bad",mirrorUrls:[base+"/bad2"],expectedSha256:"0".repeat(64),filename:"wrong.bin"});
  await waitFor(()=>manager.requireItem(wrong).status==="failed" && manager.requireItem(wrong).mirrorIndex===1 && !manager.running.has(wrong),15000,"exhausted corrupt mirrors");
  await assert.rejects(fs.access(path.join(folder,"wrong.bin")));
});

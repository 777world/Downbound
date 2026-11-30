"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const { Server, utils } = require("ssh2");
const { SftpDownloader } = require("../src/main/engine/SftpDownloader");
const { sftpSource, validateSftpAuth } = require("../src/main/engine/sftp-session");
const { temporary, waitFor } = require("./helpers");
const { STATUS_CODE, OPEN_MODE } = utils.sftp;
const key = utils.generateKeyPairSync("ed25519").private;
const fingerprint = "SHA256:" + createHash("sha256").update(utils.parseKey(key).getPublicSSH()).digest("base64").replace(/=+$/, "");
const auth = { username:"fixture", password:"fixture-test-only", hostFingerprint:fingerprint };

async function fixture(t, data, { stall = false, change = false } = {}) {
  const clients = new Set();
  const state = { authAttempts:0, reads:0 };
  const attrs = () => ({ mode:0o100644, size:data.length, uid:0, gid:0, atime:123, mtime:change && state.reads ? 124 : 123 });
  const server = new Server({hostKeys:[key]}, client => {
    clients.add(client);
    client.on("error",()=>{});
    client.on("close",()=>clients.delete(client));
    client.on("authentication",ctx => {
      state.authAttempts++;
      if(ctx.method==="password" && ctx.username===auth.username && ctx.password===auth.password) ctx.accept();
      else ctx.reject(["password"]);
    });
    client.on("ready",()=>client.on("session",accept=> {
      const session=accept();
      session.on("sftp",accept=>{
        const sftp=accept();
        const handle=Buffer.from("read");
        sftp.on("STAT",(id,name)=>name==="/file.bin"?sftp.attrs(id,attrs()):sftp.status(id,STATUS_CODE.NO_SUCH_FILE));
        sftp.on("OPEN",(id,name,flags)=>name==="/file.bin" && flags===OPEN_MODE.READ?sftp.handle(id,handle):sftp.status(id,STATUS_CODE.PERMISSION_DENIED));
        sftp.on("FSTAT",(id,h)=>h.equals(handle)?sftp.attrs(id,attrs()):sftp.status(id,STATUS_CODE.FAILURE));
        sftp.on("READ",(id,h,offset,length)=>{
          if(!h.equals(handle))return sftp.status(id,STATUS_CODE.FAILURE);
          state.reads++;
          if(stall)return;
          if(offset>=data.length)return sftp.status(id,STATUS_CODE.EOF);
          sftp.data(id,data.subarray(offset,offset+length));
        });
        sftp.on("CLOSE",(id)=>sftp.status(id,STATUS_CODE.OK));
      });
    }));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{for(const client of clients)client.end();await new Promise(resolve=>server.close(resolve));});
  return {url:"sftp://127.0.0.1:"+server.address().port+"/file.bin",state};
}

test("SFTP URLs reject embedded credentials and unsafe paths; authentication requires a valid pin",()=>{
  assert.deepEqual(sftpSource("sftp://example.com:2222/a%20b.bin"),{host:"example.com",port:2222,remote:"/a b.bin"});
  for(const url of ["sftp://u:p@host/file","sftp://host/file?password=x","sftp://host/","sftp://host/a%00b","sftp://host/a%5Cb"])
    assert.throws(()=>sftpSource(url));
  assert.throws(()=>validateSftpAuth({...auth,hostFingerprint:"SHA256:wrong"}),/fingerprint/);
});

test("SFTP downloads exact bytes through a real pinned SSH server",async t=>{
  const data=Buffer.alloc(180000,123);
  const server=await fixture(t,data);
  const folder=await temporary(t);
  const engine=new SftpDownloader({url:server.url,savePath:folder,sftpAuth:auth,timeout:5000});
  let failure;
  engine.on("error",(_,error)=>failure=error);
  await engine.start();
  assert.equal(failure,undefined);
  assert.equal(engine.status,"completed");
  assert.deepEqual(await fs.readFile(path.join(folder,"file.bin")),data);
  assert.equal(engine.auth.password,"");
});

test("SFTP mismatched host key fails before any authentication attempt",async t=>{
  const server=await fixture(t,Buffer.from("data"));
  const folder=await temporary(t);
  const wrong="SHA256:"+Buffer.alloc(32,1).toString("base64").replace(/=+$/,"");
  const engine=new SftpDownloader({url:server.url,savePath:folder,sftpAuth:{...auth,hostFingerprint:wrong},timeout:5000});
  let failure;
  engine.on("error",(_,error)=>failure=error);
  await engine.start();
  assert.equal(engine.status,"failed");
  assert.equal(failure.code,"SFTP_HOST_KEY");
  assert.equal(server.state.authAttempts,0);
  await assert.rejects(fs.access(path.join(folder,"file.bin")));
});

test("SFTP wrong password is rejected without leaking it in the error",async t=>{
  const server=await fixture(t,Buffer.from("data"));
  const folder=await temporary(t);
  const engine=new SftpDownloader({url:server.url,savePath:folder,sftpAuth:{...auth,password:"wrong-secret"},timeout:5000});
  let failure;
  engine.on("error",(_,error)=>failure=error);
  await engine.start();
  assert.equal(failure.code,"SFTP_AUTH");
  assert.doesNotMatch(failure.message,/wrong-secret/);
});

test("SFTP source changes prevent publication",async t=>{
  const server=await fixture(t,Buffer.alloc(10000,1),{change:true});
  const folder=await temporary(t);
  const engine=new SftpDownloader({url:server.url,savePath:folder,sftpAuth:auth,timeout:5000});
  let failure;
  engine.on("error",(_,error)=>failure=error);
  await engine.start();
  assert.equal(failure.code,"SOURCE_CHANGED");
  await assert.rejects(fs.access(path.join(folder,"file.bin")));
});

test("SFTP stalled reads time out and never publish",async t=>{
  const server=await fixture(t,Buffer.alloc(10000,1),{stall:true});
  const folder=await temporary(t);
  const engine=new SftpDownloader({url:server.url,savePath:folder,sftpAuth:auth,timeout:2000});
  let failure;
  engine.on("error",(_,error)=>failure=error);
  await engine.start();
  assert.equal(failure.code,"ETIMEDOUT");
  await assert.rejects(fs.access(path.join(folder,"file.bin")));
});

test("SFTP queue, SQLite restart and worker transfer never persist or expose credentials", {timeout:30000}, async t=>{
  const { Database }=require("../src/main/database/database");
  const { DownloadsRepo }=require("../src/main/database/downloads-repo");
  const { DownloadManager }=require("../src/main/engine/DownloadManager");
  const { TransferWorker }=require("../src/main/engine/transfer-worker");
  const data=Buffer.alloc(230000,42);
  const server=await fixture(t,data);
  const folder=await fs.mkdtemp(path.join(require("node:os").tmpdir(),"downbound-sftp-db-"));
  const db=new Database(folder);
  await db.initialize();
  const repo=new DownloadsRepo(db);
  const worker=new TransferWorker("http");
  const settings={defaultDownloadPath:folder,autoStartDownloads:false,resumeOnStartup:true};
  const makeManager=()=>new DownloadManager({settings,downloadsRepo:repo,tempPath:path.join(folder,"work"),engineFactory:(_item,options)=>worker.createTransfer(options)});
  let manager=makeManager();
  t.after(async()=>{try {await manager.shutdown();await worker.close();} finally {db.close();await fs.rm(folder,{recursive:true,force:true});}});
  await assert.rejects(manager.addDownload({url:server.url}),/username and password/);
  const id=await manager.addDownload({url:server.url,sftpAuth:auth});
  assert.equal(manager.requireItem(id).status,"paused");
  const publicRecord=manager.getAll()[0];
  assert.equal(publicRecord.sftpNeedsAuth,false);
  assert.doesNotMatch(JSON.stringify(publicRecord),/fixture-test-only|hostFingerprint|sftpAuth"/);
  assert.doesNotMatch(JSON.stringify(repo.get(id)),/fixture-test-only|hostFingerprint|sftpAuth"/);
  await manager.shutdown();
  assert.equal(manager.sftpAuths.size,0);
  manager=makeManager();
  await manager.restoreDownloads();
  assert.equal(manager.getAll()[0].sftpNeedsAuth,true);
  assert.equal(manager.getAll()[0].status,"paused");
  assert.equal(manager.running.size,0);
  assert.throws(()=>manager.resume(id),/credentials/);
  assert.equal(manager.authenticateSftp(id,auth),true);
  await waitFor(()=>["completed","failed"].includes(manager.requireItem(id).status),15000,"SFTP worker completion");
  assert.equal(manager.requireItem(id).status,"completed",manager.requireItem(id).error);
  assert.deepEqual(await fs.readFile(manager.requireItem(id).filePath),data);
  assert.equal(manager.sftpAuths.size,0);
  assert.doesNotMatch(JSON.stringify(repo.get(id)),/fixture-test-only|hostFingerprint|sftpAuth"/);
});

test("SFTP pause cancels pending SSH reads promptly without publishing", {timeout:10000},async t=>{
  const server=await fixture(t,Buffer.alloc(200000,1),{stall:true});
  const folder=await temporary(t);
  const engine=new SftpDownloader({url:server.url,savePath:folder,sftpAuth:auth,timeout:5000});
  let failure;
  engine.on("error",(_,error)=>failure=error);
  const task=engine.start();
  await waitFor(()=>server.state.reads>0,3000,"pending SSH read");
  const started=Date.now();
  await engine.pause();
  await task;
  assert.ok(Date.now()-started<2000);
  assert.equal(engine.status,"paused");
  assert.equal(failure,undefined);
  await assert.rejects(fs.access(path.join(folder,"file.bin")));
});

test("SFTP empty files complete as empty files through a verified session",async t=>{
  const server=await fixture(t,Buffer.alloc(0));
  const folder=await temporary(t);
  const engine=new SftpDownloader({url:server.url,savePath:folder,sftpAuth:auth,timeout:5000});
  let failure;
  engine.on("error",(_,error)=>failure=error);
  await engine.start();
  assert.equal(failure,undefined);
  assert.equal(engine.status,"completed");
  assert.equal((await fs.stat(path.join(folder,"file.bin"))).size,0);
});

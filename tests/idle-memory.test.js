"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {Database}=require("../src/main/database/database");
const {DownloadsRepo}=require("../src/main/database/downloads-repo");
const {PreviewService}=require("../src/main/previews/PreviewService");
const {temporary}=require("./helpers");
test("SQLite idle release keeps the same connection, prepared statements, WAL and stored data",async t=>{
 const root=await temporary(t),db=new Database(root);await db.initialize();
 try {
 const repo=new DownloadsRepo(db);
 const item=repo.save({id:"fixture",filename:"file.bin",url:"https://example.test/file",savePath:root,status:"paused"});
 const connection=db.db;
 assert.equal(db.releaseIdleCache(),true);
 assert.equal(db.db,connection);assert.deepEqual(repo.get("fixture"),item);
 assert.equal(db.db.pragma("journal_mode",{simple:true}),"wal");
 db.db.transaction(()=>{assert.equal(db.releaseIdleCache(),false);repo.save({...item,status:"completed"});})();
 assert.equal(repo.get("fixture").status,"completed");
 assert.equal(db.releaseIdleCache(),true);
 } finally {db.close();}
 assert.equal(db.releaseIdleCache(),false);
});
test("preview queue tail retains no image data, maintains serialization after failure",async t=>{
 const root=await temporary(t),p=new PreviewService({userDataPath:root,binPath:root});
 const calls=[];
 const a=p.enqueue(async()=>{calls.push("first");return {url:"data:image/png;base64,"+"x".repeat(300000)}});
 const b=p.enqueue(async()=>{calls.push("second");throw Error("fixture failed")});
 const c=p.enqueue(async()=>{calls.push("third");return {url:"last"}});
 assert.equal((await a).url.length,300022);
 assert.deepEqual(await b,{url:null});assert.deepEqual(await c,{url:"last"});
 assert.deepEqual(calls,["first","second","third"]);
 assert.equal(await p.queue,undefined);await p.close();
});


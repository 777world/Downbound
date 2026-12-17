"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {Database}=require("../src/main/database/database");
const {DownloadsRepo}=require("../src/main/database/downloads-repo");
const {temporary}=require("./helpers");
test("unchanged restored terminal history avoids writes; real migrations and active writes are preserved",async t=>{
 const root=await temporary(t),db=new Database(root);await db.initialize();
 try {
 const repo=new DownloadsRepo(db);
 repo.save({id:"history",url:"https://example.test/file",filename:"file.bin",savePath:root,status:"completed",totalSize:4,downloadedSize:4,headers:{Accept:"*/*"}});
 let item=repo.get("history");
 // Normalize once to account for legacy default values / derived paths.
 repo.saveRestoredHistoryBatch([item]);
 item=repo.get("history");
 const before=db.db.prepare("SELECT total_changes() AS n").get().n;
 const unchanged=repo.saveRestoredHistoryBatch([item])[0];
 assert.equal(db.db.prepare("SELECT total_changes() AS n").get().n,before);
 assert.deepEqual(unchanged,item);
 const migrated=repo.saveRestoredHistoryBatch([{...item,url:"https://example.test/new",headers:{Accept:"text/plain"}}])[0];
 assert.equal(db.db.prepare("SELECT total_changes() AS n").get().n,before+1);
 assert.deepEqual(repo.get("history"),migrated);
 const active=repo.save({...item,id:"active",status:"downloading"});
 const activeBefore=db.db.prepare("SELECT total_changes() AS n").get().n;
 repo.saveRestoredHistoryBatch([active]);
 assert.equal(db.db.prepare("SELECT total_changes() AS n").get().n,activeBefore+1);
 const regularBefore=db.db.prepare("SELECT total_changes() AS n").get().n;
 repo.saveProgressBatch([migrated]);
 assert.equal(db.db.prepare("SELECT total_changes() AS n").get().n,regularBefore+1);
 }finally{db.close();}
});

test("manager restoration does not rewrite stable history on a second startup",async t=>{
 const {DownloadManager}=require("../src/main/engine/DownloadManager");
 const root=await temporary(t),db=new Database(root);await db.initialize();
 try{
 const repo=new DownloadsRepo(db);
 repo.save({id:"complete",url:"https://example.test/file",filename:"file.bin",savePath:root,status:"completed",kind:"file",totalSize:4,downloadedSize:4});
 repo.save({id:"cancelled",url:"https://example.test/other",filename:"other.bin",savePath:root,status:"cancelled",kind:"file"});
 const create=()=>new DownloadManager({downloadsRepo:repo,settings:{defaultDownloadPath:root,resumeOnStartup:false},tempPath:require("node:path").join(root,"work")});
 const first=create();await first.restoreDownloads();await first.shutdown();
 const saved=repo.getAll(),before=db.db.prepare("SELECT total_changes() AS n").get().n;
 const second=create();await second.restoreDownloads();
 assert.equal(db.db.prepare("SELECT total_changes() AS n").get().n,before);
 assert.deepEqual(repo.getAll(),saved);
 assert.equal(second.requireItem("complete").status,"completed");
 assert.equal(second.requireItem("cancelled").status,"cancelled");
 await second.shutdown();
 }finally{db.close();}
});


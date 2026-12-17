"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {Database}=require("../src/main/database/database");
const {DownloadsRepo}=require("../src/main/database/downloads-repo");
const {temporary}=require("./helpers");
test("status query projects only matching records with the original order",async t=>{
 const root=await temporary(t),db=new Database(root);await db.initialize();
 try{const repo=new DownloadsRepo(db);
 for(let i=0;i<10;i++)repo.save({id:String(i),url:"https://example.test/"+i,filename:"file",savePath:root,status:i%3===0?"paused":"completed",createdAt:"2026-01-01T00:00:00Z"});
 const expected=repo.getAll().filter(x=>x.status==="paused");
 let decoded=0;const decode=repo.decode.bind(repo);repo.decode=row=>{decoded++;return decode(row);};
 assert.deepEqual(repo.byStatus("paused"),expected);assert.equal(decoded,4);
 assert.deepEqual(repo.byStatus("missing"),[]);assert.deepEqual(repo.byStatus(null),[]);
 }finally{db.close();}
});
test("restoration snapshot preserves query ordering, permits recovery writes and does not admit later rows",async t=>{
 const root=await temporary(t),db=new Database(root);await db.initialize();
 try{const repo=new DownloadsRepo(db);
 for(let i=0;i<10;i++)repo.save({id:String(i),url:"https://example.test/"+i,filename:"file",savePath:root,status:"completed",createdAt:"2026-01-01T00:00:00Z"});
 const expected=repo.getAll(),iter=repo.restoreEntries();const first=iter.next().value;
 repo.save({...first,id:"late"});repo.save({...first,status:"cancelled"});
 assert.deepEqual([first,...iter],expected);
 assert.equal(repo.get(first.id).status,"cancelled");
 }finally{db.close();}
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {DownloadManager}=require("../src/main/engine/DownloadManager");
function fixture(count){const m=new DownloadManager();for(let i=0;i<count;i++){const id=String(i);m.items.set(id,{id,url:"https://example.test/"+i,filename:id,createdAt:new Date(1700000000000+Math.floor(i/3)*1000).toISOString(),status:i%5===0?"paused":"completed",headers:{Accept:"*/*"},privateSession:i%11===0,sessionRequired:i%7===0});}return m;}
test("unobserved history snapshots avoid public copies while activity stays synchronous",()=>{
 const m=fixture(20000);let calls=0,events=0;const get=m.getAll.bind(m);m.getAll=()=>{calls++;return get()};m.on("activity",()=>events++);
 m.snapshot();m.snapshot();assert.equal(calls,0);assert.equal(events,2);
 let payload;const listener=rows=>payload=rows;m.on("changed",listener);m.snapshot();assert.equal(calls,1);assert.deepEqual(payload,get());m.off("changed",listener);m.snapshot();assert.equal(calls,1);assert.equal(events,4);
});
test("headless services do not materialize history for browser activity notifications", async t => {
 const path = require("node:path"), {temporary, waitFor} = require("./helpers");
 const root = await temporary(t, "downbound-activity-memory-");
 const services = await require("../src/main/services").createServices({
  userDataPath: path.join(root, "profile"),
  downloadPath: path.join(root, "downloads"),
  binPath: path.resolve("bin"),
  extensionPath: path.resolve("dist-extension"),
  port: 0,
  publishDownloadSnapshots: false,
 });
 const manager = services.manager;
 try {
  let copies = 0, publications = 0;
  const original = manager.getAll.bind(manager);
  manager.getAll = () => { copies++; return original(); };
  services.wsServer.publishActivity = () => { publications++; };
  assert.equal(manager.listenerCount("changed"), 0);
  for (let i=0; i<100; i++) manager.snapshot();
  await waitFor(() => publications === 1, 3000, "coalesced browser activity");
  assert.equal(copies, 0);
  assert.equal(publications, 1);
 } finally { await services.close(); }
 assert.equal(manager.listenerCount("activity"), 0);
});
test("remote projection preserves exact prior ordering, limit, privacy and public sanitization",()=>{
 const m=fixture(20000),original=m.getAll().filter(x=>!x.privateSession&&!x.sessionRequired).slice(0,500);
 let copies=0;const pub=m.publicItem.bind(m);m.publicItem=x=>{copies++;return pub(x)};
 assert.deepEqual(m.getRemoteDownloads(),original);assert.equal(copies,500);
 const item=original[100];assert.deepEqual(m.findRemoteDownload(item.id),item);assert.equal(copies,501);
 for(const id of ["0","7","11","missing"])assert.equal(m.findRemoteDownload(id),undefined);
 assert.equal(copies,501);
});

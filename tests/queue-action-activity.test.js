"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {DownloadManager}=require("../src/main/engine/DownloadManager");
const {QueueAction}=require("../src/main/utils/queue-action");
test("queue action responds to activity without copying history when unarmed",()=>{
 const manager=new DownloadManager(),item={id:"a",status:"downloading",url:"https://example.test/file",createdAt:"2026-01-01",headers:{}};
 manager.items.set(item.id,item);let copies=0,quits=0;
 const get=manager.getAll.bind(manager);manager.getAll=()=>{copies++;return get()};
 const action=new QueueAction(manager,{mainWindow:()=>null,app:{quit:()=>quits++}});
 try {
  manager.snapshot();assert.equal(copies,0);assert.equal(manager.listenerCount("changed"),0);
  action.arm("quit");item.status="completed";manager.snapshot();assert.ok(action.state.deadline>Date.now());
  manager.items.set("b",{...item,id:"b",status:"queued"});manager.snapshot();assert.equal(action.state.deadline,null);
  action.execute();assert.equal(quits,0);assert.equal(action.state.action,"none");
  item.status="downloading";action.arm("quit");item.status="failed";manager.snapshot();assert.equal(action.state.action,"none");assert.equal(quits,0);
 }finally{action.cancel()}
});

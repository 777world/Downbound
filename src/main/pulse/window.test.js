const test=require("node:test"),assert=require("node:assert/strict");
const {selectTransfer}=require("./window");
test("Pulse only exposes bounded display fields, not transfer URLs or headers",()=>{
const state=selectTransfer([{id:"1",status:"downloading",filename:"file",speed:10,totalSize:100,downloadedSize:50,url:"private",headers:{token:"secret"}}]);
assert.deepEqual(state,{count:1,item:{id:"1",status:"downloading",filename:"file",speed:10,totalSize:100,downloadedSize:50}});
});
test("Pulse prioritizes running transfers and preserves selected running ID",()=>{
const list=[{id:"paused",status:"paused"},{id:"one",status:"downloading"},{id:"two",status:"connecting"}];
assert.equal(selectTransfer(list,"two").item.id,"two");
assert.equal(selectTransfer(list,"paused").item.id,"one");
assert.equal(selectTransfer([{id:"paused",status:"paused"}]).item.id,"paused");
assert.equal(selectTransfer([{id:"done",status:"completed"}]).item,null);
});


test("Pulse reads live progress without rescanning history and releases listeners on close",()=>{
 const {EventEmitter}=require("node:events");
 const {createPulseSelection}=require("./window");
 const manager=new EventEmitter();
 const current={id:"active",status:"downloading",filename:"file",speed:1};
 const paused={id:"paused",status:"paused",filename:"paused"};
 manager.items=new Map([[current.id,current],[paused.id,paused]]);
 let scans=0; const values=manager.items.values.bind(manager.items);
 manager.items.values=()=>{scans++;return values();};
 const selection=createPulseSelection(manager);
 selection.attach();selection.attach();
 assert.equal(manager.listenerCount("activity"),1);
 assert.equal(selection.read().item.id,"active");
 current.speed=42;
 for(let i=0;i<1000;i++)assert.equal(selection.read().item.speed,42);
 assert.equal(scans,1);
 current.status="completed";manager.emit("activity");
 assert.equal(selection.read().item.id,"paused");
 assert.equal(selection.read().count,0);
 manager.items.delete(paused.id);manager.emit("activity");
 assert.equal(selection.read().item,null);
 selection.detach();selection.detach();assert.equal(manager.listenerCount("activity"),0);
});


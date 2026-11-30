"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {DurablePartials}=require("../src/main/engine/durable-partials");
const MiB=1024*1024;
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-global-barrier-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const state=path.join(dir,"state.json"),file=path.join(dir,"payload.part"),p=new DurablePartials(state,{totalSize:64*MiB},2,null,[{start:0,end:32*MiB-1},{start:32*MiB,end:64*MiB-1}],"positioned");
 await p.initialize();const handle=await fs.open(file,"w+");await handle.truncate(64*MiB);await handle.close();return{p,state,file}
}
test("global reservation accounts for all lanes and releases credit only after durable commit",async t=>{
 const {p,state,file}=await fixture(t),signal=new AbortController().signal;
 await p.reservePositionedBatch(file,16*MiB,signal);await p.reservePositionedBatch(file,16*MiB,signal);
 assert.equal(p.positionedReservations,32*MiB);assert.equal(p.positionedDirtyLimit(),32*MiB);
 const handle=await fs.open(file,"r+");try{await handle.write(Buffer.alloc(16*MiB,0x31),0,16*MiB,0);p.positionedOffsets[0]=16*MiB;p.afterPositionedBatch(file,16*MiB);assert.ok(p.positionedDirtyBytes()+p.positionedReservations<=p.positionedDirtyLimit());await p.reservePositionedBatch(file,4*MiB,signal);assert.equal((await DurablePartials.read(state)).offsets[0],16*MiB);assert.ok(p.positionedDirtyBytes()+p.positionedReservations<=p.positionedDirtyLimit());p.afterPositionedBatch(file,4*MiB);p.afterPositionedBatch(file,16*MiB);await p.settlePositionedGlobal();assert.equal(p.positionedReservations,0)}finally{await handle.close()}
});
test("global flush failure never advances persisted or in-memory durable offsets and blocks more writes",async t=>{
 const {p,state,file}=await fixture(t),signal=new AbortController().signal;
 await fs.mkdir(state+".tmp");
 await p.reservePositionedBatch(file,16*MiB,signal);
 const handle=await fs.open(file,"r+");try{await handle.write(Buffer.alloc(16*MiB,0x32),0,16*MiB,0);p.positionedOffsets[0]=16*MiB;p.afterPositionedBatch(file,16*MiB);await assert.rejects(p.settlePositionedGlobal());assert.deepEqual(p.state.offsets,[0,0]);assert.deepEqual((await DurablePartials.read(state)).offsets,[0,0]);await assert.rejects(p.reservePositionedBatch(file,1,signal));await assert.rejects(p.flushCompletedPositioned(file,[]));}finally{await handle.close()}
});
test("single-part checkpoint write failure preserves last committed offset",async t=>{
 const {p,state}=await fixture(t);await fs.mkdir(state+".tmp");
 await assert.rejects(p.checkpoint(0,4));assert.deepEqual(p.state.offsets,[0,0]);assert.deepEqual((await DurablePartials.read(state)).offsets,[0,0]);
});

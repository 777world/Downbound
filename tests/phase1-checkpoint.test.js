const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {DurablePartials}=require("../src/main/engine/durable-partials");
test("failed metadata commit never advances in-memory durable offsets", async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-async-meta-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const state=path.join(dir,"state.json"),file=path.join(dir,"payload");
 const p=new DurablePartials(state,{},1,null,[{start:0,end:7}],"positioned");
 await p.initialize();await fs.writeFile(file,Buffer.alloc(8));await fs.mkdir(state+".tmp");
 const handle=await fs.open(file,"r+");try{await assert.rejects(p.checkpointPositioned(handle,0,4));
 assert.deepEqual(p.state.offsets,[0]);assert.deepEqual((await DurablePartials.read(state)).offsets,[0]);
 await fs.rmdir(state+".tmp");await p.checkpointPositioned(handle,0,4);assert.deepEqual(p.state.offsets,[4]);}finally{await handle.close()}
});
test("splitting one range preserves other uncommitted writer offsets",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-async-split-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const state=path.join(dir,"state.json"),p=new DurablePartials(state,{},2,null,[{start:0,end:7},{start:8,end:15}],"positioned");
 await p.initialize();p.positionedOffsets[1]=3;await p.split(0,3);
 assert.deepEqual(p.positionedOffsets,[0,3,0]);assert.deepEqual((await DurablePartials.read(state)).offsets,[0,0,0]);
});

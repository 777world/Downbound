"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {startOwnerIdleMaintenance}=require("../src/main/supervisor/owner-idle");
function fixture({canIdle=()=>true,release=()=>{},onError=()=>{}}={}){
 let tick,cancels=0,unrefs=0;
 const timer={unref(){unrefs++;}};
 const controller=startOwnerIdleMaintenance({canIdle,release,onError,
  schedule(fn,ms){assert.equal(ms,60000);tick=fn;return timer;},
  cancel(value){assert.equal(value,timer);cancels++;}});
 return {controller,tick:()=>tick(),cancels:()=>cancels,unrefs:()=>unrefs};
}
test("owner maintenance skips active work and releases only when idle",async()=>{
 let busy=true,releases=0;
 const f=fixture({canIdle:()=>!busy,release:()=>{releases++;}});
 assert.equal(f.unrefs(),1);
 await f.tick();assert.equal(releases,0);
 busy=false;await f.tick();assert.equal(releases,1);
 busy=true;await f.tick();assert.equal(releases,1);
 await f.controller.close();await f.controller.close();
 await f.tick();assert.equal(releases,1);assert.equal(f.cancels(),1);
});
test("owner maintenance coalesces concurrent ticks and drains before shutdown",async()=>{
 let finish,releases=0,closed=false;
 const f=fixture({release:()=>{releases++;return new Promise(r=>{finish=r;});}});
 const first=f.tick();assert.equal(f.tick(),first);
 await Promise.resolve();assert.equal(releases,1);
 const close=f.controller.close().then(()=>{closed=true;});
 await Promise.resolve();assert.equal(closed,false);
 assert.equal(f.tick(),first);assert.equal(releases,1);
 finish();await close;assert.equal(closed,true);
 await f.tick();assert.equal(releases,1);
});
test("owner maintenance recovers from failed checks and cleanup",async()=>{
 let checks=0,releases=0,errors=0;
 const f=fixture({canIdle:()=>{if(++checks===1)throw Error("check");return true;},
  release:()=>{if(++releases===1)throw Error("release");},onError:()=>{errors++;}});
 await f.tick();await f.tick();await f.tick();
 assert.equal(checks,3);assert.equal(releases,2);assert.equal(errors,2);
 await f.controller.close();
});
test("close before the queued tick prevents any cleanup",async()=>{
 let releases=0;const f=fixture({release:()=>{releases++;}});
 const tick=f.tick();await f.controller.close();await tick;
 assert.equal(releases,0);
});

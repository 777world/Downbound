"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {PhonePairingService}=require("../src/main/remote/PhonePairingService");
test("pairing service is off by default, creates a one-time secret, stops and revokes access",async()=>{
 let closes=0,options;
 const p=new PhonePairingService({manager:{},interfaces:()=>({wifi:[{address:"192.168.1.2",internal:false}],other:[{address:"8.8.8.8",internal:false}]}),makeServer:o=>{options=o;return{start:async()=>({address:"192.168.1.2",port:12345}),close:async()=>{closes++}}}});
 assert.deepEqual(p.status(),{active:false});assert.equal(p.addresses().length,1);
 const result=await p.start({address:"192.168.1.2",peer:"192.168.1.3",key:"fixture",cert:"fixture"});
 assert.equal(result.active,true);assert.equal(result.token.length,43);assert.equal(result.token,options.token);assert.equal(Object.hasOwn(p.status(),"token"),false);
 await assert.rejects(p.start({address:"192.168.1.2"}),/Stop the current/);
 assert.deepEqual(await p.stop(),{active:false});assert.equal(closes,1);
 await assert.rejects(p.start({address:"8.8.8.8"}),/private network/);
});
test("stop while starting cannot restore a cancelled pairing",async()=>{
 let release,closed=0;
 const p=new PhonePairingService({manager:{},interfaces:()=>({wifi:[{address:"192.168.1.2",internal:false}]}),makeServer:()=>({start:()=>new Promise(r=>release=r),close:async()=>closed++})});
 const pending=p.start({address:"192.168.1.2",peer:"192.168.1.3"});
 await p.stop();release({address:"192.168.1.2",port:12345});
 await assert.rejects(pending,/cancelled/);assert.equal(p.status().active,false);assert.equal(closed,1);
});

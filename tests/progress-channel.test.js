const test=require("node:test");
const assert=require("node:assert/strict");
const {createProgressSender}=require("../src/main/engine/progress-channel");
const progress=(id,n)=>({type:"event",name:"progress",id,args:[{downloadedSize:n}]});
test("a stalled IPC transport coalesces progress without dropping terminal events",()=>{
 const messages=[],callbacks=[],errors=[];
 const channel=createProgressSender((m,cb)=>{messages.push(m);callbacks.push(cb);},e=>errors.push(e));
 for(let i=0;i<10000;i++)channel.send(progress("a",i));
 channel.send(progress("b",1));channel.send(progress("b",2));
 assert.equal(messages.length,2);
 channel.send({type:"event",name:"status",id:"a",args:["completed"]});
 channel.send({type:"settled",id:"a"});
 assert.deepEqual(messages.map(m=>[m.id,m.name||m.type,m.args?.[0]?.downloadedSize]),[
 ["a","progress",0],["b","progress",1],["a","progress",9999],["a","status",undefined],["a","settled",undefined]]);
 callbacks[0]();callbacks[1]();
 assert.deepEqual(messages.at(-1),progress("b",2));
 assert.equal(errors.length,0);
 channel.close();
 callbacks.forEach(cb=>cb());assert.equal(messages.length,6);
});
test("late callbacks from a settled job cannot disturb a new job using its id",()=>{
 const messages=[],callbacks=[];
 const channel=createProgressSender((m,cb)=>{messages.push(m);callbacks.push(cb);},assert.fail);
 channel.send(progress("a",1));channel.send({type:"settled",id:"a"});
 channel.send(progress("a",2));channel.send(progress("a",3));
 callbacks[0]();assert.equal(messages.length,3);
 callbacks[2]();assert.deepEqual(messages.at(-1),progress("a",3));
});
test("a transport error closes the channel and reports exactly once",()=>{
 let cb,calls=0,errors=0;
 const channel=createProgressSender((m,callback)=>{calls++;cb=callback;},()=>errors++);
 channel.send(progress("a",1));channel.send(progress("a",2));
 cb(new Error("closed"));cb(new Error("closed"));
 channel.send(progress("a",3));
 assert.equal(calls,1);assert.equal(errors,1);
});

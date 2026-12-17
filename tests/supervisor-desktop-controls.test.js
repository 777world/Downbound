"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto"),{EventEmitter}=require("node:events");
const {createControl}=require("../src/main/supervisor/control"),{createPauseUndo}=require("../src/main/engine/pause-undo"),{createDesktopControls}=require("../src/main/supervisor/desktop-controls"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
function setup(){
 let clock=0,calls=0,resumes=0,refreshes=0,lost=false,failStatus=false,uncertain=false;
 const row={id:randomUUID(),kind:"file",url:"https://example.test/file",status:"downloading",updatedAt:0};
 const manager=Object.assign(new EventEmitter(),{items:new Map([[row.id,row]]),async pause(){calls++;row.status="paused";row.updatedAt++;manager.emit("activity");return true;},resume(){resumes++;row.status="downloading";row.updatedAt++;manager.emit("activity");return true;},async cancel(){if(uncertain)throw Error("test failure");row.status="cancelled";return true;}});
 const owner=createControl(manager,{pauseUndo:createPauseUndo(manager,{now:()=>clock,event:"activity"})});
 let seq=0;const epoch=owner.handle({op:"control.info",args:{}}).epoch;
 const request=async(op,args)=>{
  if(op==="transfers.get")return {id:row.id,status:row.status};
  const req=parseRequest({v:1,id:++seq,op,args});
  if(failStatus&&op==="control.status")throw Object.assign(Error("restart"),{code:"NOT_FOUND"});
  const result=owner.handle(req);
  if(lost&&op==="control.submit"){lost=false;throw Error("Reply lost");}
  return parseReply({v:1,id:req.id,ok:true,result},req);
 };
 const adapter=createDesktopControls({request,epoch,refresh:async()=>{refreshes++},now:()=>clock,wait:async()=>{clock+=100;await new Promise(setImmediate);}});
 return{row,manager,owner,adapter,epoch,request,get calls(){return calls},get resumes(){return resumes},get refreshes(){return refreshes},advance:ms=>clock+=ms,lose:()=>lost=true,failStatus:()=>failStatus=true,uncertain:()=>uncertain=true};
}
test("lost pause acknowledgment is reconciled by receipt and undo executes once",async()=>{
 const x=setup();x.lose();const p=await x.adapter.pause(x.row.id);assert.equal(p.paused,true);assert.ok(p.token);assert.equal(x.calls,1);assert.equal(x.row.status,"paused");
 assert.equal(await x.adapter.undo(p.token),true);assert.equal(await x.adapter.undo(p.token),false);assert.equal(x.resumes,1);assert.equal(x.row.status,"downloading");assert.equal(x.refreshes,2);
 await x.adapter.close();await x.owner.close();assert.equal(x.manager.listenerCount("activity"),0);
});
test("expired and stale undo cannot resume a new pause or a changed transfer",async()=>{
 const x=setup();const p=await x.adapter.pause(x.row.id);x.advance(12001);assert.equal(await x.adapter.undo(p.token),false);assert.equal(x.resumes,0);
 assert.equal(await x.adapter.resume(x.row.id),true);const q=await x.adapter.pause(x.row.id);x.row.updatedAt++;x.manager.emit("activity");assert.equal(await x.adapter.undo(q.token),false);assert.equal(x.row.status,"paused");
 await x.owner.close();
});
test("unknown receipt and uncertain result refresh state and never blindly replay",async()=>{
 const x=setup();x.lose();x.failStatus();await assert.rejects(x.adapter.pause(x.row.id),/could not be confirmed/);assert.equal(x.calls,1);assert.equal(x.refreshes,1);await x.owner.close();
 const y=setup();y.uncertain();await assert.rejects(y.adapter.cancel(y.row.id),/could not be confirmed/);assert.equal(y.refreshes,1);assert.equal(y.row.status,"downloading");await y.owner.close();
});

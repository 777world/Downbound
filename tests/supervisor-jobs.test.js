"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createControl}=require("../src/main/supervisor/control"),{createDesktopJobs}=require("../src/main/supervisor/desktop-jobs"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
function setup(){
 const items=new Map(),counts={add:0,bulk:0,refresh:0};let lost=false;
 const manager={items,async addDownload(input){counts.add++;const id=randomUUID();items.set(id,{...input,id,kind:"file",status:input.startImmediately?"queued":"paused"});return id;},async pauseAll({ids}){counts.bulk++;for(const id of ids)items.get(id).status="paused";return{count:ids.length,total:ids.length,failed:0};},resumeAll({ids}){counts.bulk++;for(const id of ids)items.get(id).status="queued";return{count:ids.length,total:ids.length,failed:0};}};
 const owner=createControl(manager,{enableJobs:true}),epoch=owner.handle({op:"control.info",args:{}}).epoch;
 let seq=0;const request=async(op,args)=>{const req=parseRequest({v:1,id:++seq,op,args}),result=owner.handle(req);if(lost&&op==="control.add"){lost=false;throw Error("Lost reply");}return parseReply({v:1,id:req.id,ok:true,result},req);};
 const jobs=createDesktopJobs({request,epoch,refresh:async()=>counts.refresh++,autoStart:false,wait:()=>new Promise(setImmediate)});
 return{items,counts,owner,epoch,request,jobs,lose:()=>lost=true};
}
test("add returns the authoritative ID, recovers lost receipt without duplicate, rejects unsupported fields",async()=>{
 const x=setup();x.lose();const id=await x.jobs.add({url:"https://example.test/file",queueId:"default",filename:"fixture.bin"});assert.equal(x.counts.add,1);assert.equal(x.items.get(id).status,"paused");
 for(const options of [{url:"file:///C:/x"},{url:"https://user:pass@example.test/file"},{url:"https://mega.nz/file/x"},{url:"https://example.test/file",filename:"../x"},{url:"https://example.test/file",savePath:"C:\\other"},{url:"https://example.test/file",headers:{Cookie:"x"}},{url:"https://example.test/file",queueId:"other"}])assert.throws(()=>x.jobs.add(options));
 assert.equal(x.counts.add,1);await x.owner.close();
});
test("batch reports partial success, excludes terminal records, and never changes private records",async()=>{
 const x=setup();const a=await x.jobs.add({url:"https://example.test/a"}),b=await x.jobs.add({url:"https://example.test/b"});
 const privateId=randomUUID(),done=randomUUID(),missing=randomUUID();x.items.set(privateId,{id:privateId,kind:"file",privateSession:true,status:"paused",url:"https://example.test/private"});x.items.set(done,{id:done,kind:"file",status:"completed",url:"https://example.test/done"});
 const r=await x.jobs.bulk("resume",{kind:"all",ids:[a,b,privateId,done,missing]});assert.deepEqual(r,{count:2,total:4,failed:2});assert.equal(x.items.get(privateId).status,"paused");assert.equal(x.items.get(done).status,"completed");
 assert.deepEqual(await x.jobs.bulk("pause",{kind:"all",ids:[a,b]}),{count:2,total:2,failed:0});
 assert.throws(()=>x.jobs.bulk("pause",{kind:"all",ids:[a,a]}));assert.throws(()=>x.jobs.bulk("pause",{kind:"torrent",ids:[a]}));await x.owner.close();
});
test("job receipts are owner-scoped, duplicate-safe and exclusive with individual control",async()=>{
 const x=setup(),commandId=randomUUID(),args={epoch:x.epoch,commandId,input:{url:"https://example.test/file",filename:"",startImmediately:false}};
 const a=await x.request("control.add",args);assert.equal(a.state,"pending");const b=await x.request("control.add",args);assert.ok(["pending","applied"].includes(b.state));
 await assert.rejects(x.request("control.add",{...args,input:{...args.input,filename:"different"}}),{code:"INVALID_REQUEST"});
 await x.owner.close();assert.equal(x.counts.add,1);assert.equal((await x.request("control.job-status",{epoch:x.epoch,commandId})).state,"applied");
 const disabled=createControl({items:new Map()});assert.throws(()=>disabled.handle({op:"control.add",args:{...args,epoch:disabled.handle({op:"control.info",args:{}}).epoch}}),{code:"NOT_FOUND"});
});

test("active bulk job excludes individual commands and duplicate batch is not executed twice",async()=>{
 const id=randomUUID(),row={id,kind:"file",url:"https://example.test/file",status:"downloading"};
 let release,calls=0;
 const manager={items:new Map([[id,row]]),async pauseAll({ids}){calls++;assert.deepEqual(ids,[id]);await new Promise(r=>release=r);row.status="paused";return{count:1,total:1,failed:0};}};
 const owner=createControl(manager,{enableJobs:true}),epoch=owner.handle({op:"control.info",args:{}}).epoch;
 const args={epoch,commandId:randomUUID(),action:"pause",ids:[id]},request={op:"control.bulk",args};
 assert.equal(owner.handle(request).state,"pending");
 assert.equal(owner.handle(request).state,"pending");
 assert.throws(()=>owner.handle({op:"control.submit",args:{epoch,commandId:randomUUID(),id,action:"pause",expected:"downloading"}}),{code:"BUSY"});
 assert.throws(()=>owner.handle({...request,args:{...args,commandId:randomUUID()}}),{code:"BUSY"});
 await Promise.resolve();assert.equal(calls,1);release();await owner.close();
 assert.deepEqual(owner.handle({op:"control.job-status",args:{epoch,commandId:args.commandId}}).result,{count:1,total:1,failed:0});
 assert.equal(owner.handle(request).state,"applied");assert.equal(calls,1);
 for(const ids of [Array.from({length:65},()=>randomUUID()),[id,id],["bad"]])assert.throws(()=>parseRequest({v:1,id:1,op:"control.bulk",args:{...args,ids}}),{code:"INVALID_REQUEST"});
});


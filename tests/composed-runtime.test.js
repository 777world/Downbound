"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto"),{EventEmitter}=require("node:events");
const {createOwnerRuntime}=require("../src/main/supervisor/owner-runtime"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime");
const {parseRequest,parseReply}=require("../src/main/supervisor/protocol");
test("common runtime coordinates mutations across namespaces and reconnects without legacy authority",async()=>{
 const items=new Map(),id=randomUUID(),item={id,kind:"file",filename:"fixture.bin",url:"https://example.test/file",createdAt:new Date().toISOString(),category:"Other",status:"paused"};items.set(id,item);
 let release,admissions=0,renames=0;
 const manager=Object.assign(new EventEmitter(),{items,running:new Map(),pausedEngines:new Map(),async addDownload(input){admissions++;await new Promise(r=>release=r);const id=randomUUID();items.set(id,{...item,...input,id});return id;}});
 const queue={id:"default",name:"Default",paused:false,settings:require("../src/main/database/download-queues-repo").QUEUE_SETTINGS_DEFAULTS,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 const services={manager,mediaDetector:{},downloadQueues:{manager,list:()=>[queue],rename(){renames++;return queue;}},torrentFeeds:{getAll:()=>[]}};
 const owner=await createOwnerRuntime(services,{preview:false});let seq=0,desktop,second;
 const request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);};
 try{
 desktop=await createDesktopRuntime({request});assert.equal(desktop.library.snapshot().length,1);assert.equal(desktop.jobs.bulk,undefined);assert.equal(desktop.torrent.pause,undefined);
 const {epoch}=await request("control.info"),{epoch:qEpoch}=await request("queues.info"),{epoch:tEpoch}=await request("torrent.info");
 const args={epoch,commandId:randomUUID(),input:{url:"https://example.test/new",filename:"new.bin",startImmediately:false}};
 assert.equal((await request("control.add",args)).state,"pending");
 await new Promise(setImmediate);
 const rename={epoch:qEpoch,commandId:randomUUID(),action:"rename",id:"default",name:"New"};
 await assert.rejects(request("queues.submit",rename),{code:"BUSY"});
 await assert.rejects(request("torrent.submit",{epoch:tEpoch,id,commandId:randomUUID(),action:"resume",expected:"paused"}),{code:"NOT_FOUND"});
 await assert.rejects(request("control.bulk",{epoch,commandId:randomUUID(),action:"resume",ids:[id]}),{code:"NOT_FOUND"});
 assert.equal(admissions,1);assert.equal(renames,0);release();await new Promise(setImmediate);
 assert.equal((await request("control.add",args)).state,"applied");
 assert.equal((await request("queues.submit",rename)).state,"pending");await new Promise(setImmediate);assert.equal(renames,1);
 assert.equal((await desktop.refresh()).changes,1);assert.equal(desktop.library.snapshot().length,2);
 await desktop.close();desktop=null;second=await createDesktopRuntime({request});assert.equal(second.library.snapshot().length,2);
 await owner.close();await assert.rejects(request("health"),{code:"UNAVAILABLE"});await owner.close();
 }finally{release?.();await desktop?.close();await second?.close();await owner.close();}
});
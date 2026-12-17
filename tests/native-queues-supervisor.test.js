"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {temporary,waitFor,checksum,fixtureServer}=require("./helpers"),{createServices}=require("../src/main/services"),{createQueuesControl}=require("../src/main/supervisor/queues-control"),{createDesktopQueues}=require("../src/main/supervisor/desktop-queues"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("authenticated queue supervisor configures scheduling, approved destination, pause and one-item progression with actual HTTP transfers",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:90000},async t=>{
 const root=await temporary(t,"db-queues-native-"),dest=path.join(root,"approved");await fs.mkdir(dest);
 let hold=true;const f=await fixtureServer(t,{size:2*1024*1024,delay:8,holdAfterBytes:()=>hold?65536:null});
 const options={userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false};
 let services,owner,helper,session,stopped,key;
 try{
 services=await createServices(options);const manager=services.manager;owner=createQueuesControl(services.downloadQueues);
 const name="downbound-test-"+randomBytes(16).toString("hex");key=randomBytes(32);
 helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready;parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event)return;let reply;try{const req=parseRequest(msg),result=owner.handle(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
 session=openSession({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid},key);await session.initialized;
 let lost=false,queries=0;const request=async(op,args)=>{const r=await session.request(op,args);if(op==="queues.status")queries++;if(op==="queues.submit"&&args.action==="create"&&!lost){lost=true;throw Error("lost ack");}return r;};
 const {epoch}=await request("queues.info",{}),desktop=createDesktopQueues({request,epoch,resolveDestination:async(id,d)=>d.defaultDownloadPath===dest&&Object.keys(d.destinationRules||{}).length===0?{root:owner.approveDestination(id,dest),rules:{}}:null});
 const start=performance.now(),q=await desktop.create({name:"Fixture queue"}),createMs=performance.now()-start;
 assert.ok(lost&&queries);assert.equal((await desktop.list()).length,2);
 assert.equal((await desktop.rename({id:q.id,name:"Night queue"})).name,"Night queue");
 const date=new Date(),minute=date.getHours()*60+date.getMinutes(),blockedStart=(minute+120)%1440,blockedEnd=(minute+180)%1440;
 await assert.rejects(desktop.update({id:q.id,settings:{priority:5,defaultDownloadPath:path.join(root,"unapproved")}}),/approved/);
 await desktop.update({id:q.id,settings:{priority:25,maxConcurrentDownloads:1,speedLimit:0,scheduleEnabled:true,scheduleStartMinute:blockedStart,scheduleEndMinute:blockedEnd,automaticProgression:false,defaultDownloadPath:dest,destinationRules:{}}});
 const a=await manager.addDownload({url:f.url+"/file.bin?a=1",filename:"first.bin",queueId:q.id});
 const b=await manager.addDownload({url:f.url+"/file.bin?a=2",filename:"second.bin",queueId:q.id});
 assert.equal(manager.requireItem(a).status,"queued");assert.equal(manager.requireItem(b).status,"queued");
 assert.equal(await desktop.startNext(q.id),true);await new Promise(r=>setTimeout(r,200));assert.equal(manager.running.size,0);assert.equal(f.state.requests.length,0);
 await desktop.update({id:q.id,settings:{scheduleEnabled:false}});
 await waitFor(()=>manager.requireItem(a).status==="downloading",15000,"first running");
 assert.equal(manager.requireItem(b).status,"queued");assert.equal(manager.running.size,1);
 const paused=await desktop.pause(q.id);assert.deepEqual(paused,{paused:1,total:1,failed:0});assert.equal(manager.requireItem(a).status,"paused");assert.equal(manager.requireItem(b).status,"queued");
 await assert.rejects(desktop.startNext(q.id),/uncertain|unavailable/);
 hold=false;const transferStart=performance.now();assert.deepEqual(await desktop.resume(q.id),{resumed:1,total:1,failed:0});
 await waitFor(()=>manager.requireItem(a).status==="completed",25000,"resumed first complete");
 assert.equal(manager.requireItem(b).status,"queued");assert.equal(await desktop.startNext(q.id),true);
 await waitFor(()=>manager.requireItem(b).status==="completed",25000,"manual second complete");
 for(const id of [a,b]){const item=manager.requireItem(id);assert.equal(path.dirname(item.filePath),dest);assert.equal(checksum(await fs.readFile(item.filePath)),checksum(f.state.data));}
 const transferMs=performance.now()-transferStart;
 const c=await manager.addDownload({url:f.url+"/file.bin?a=3",filename:"third.bin",startImmediately:false});
 assert.equal(await desktop.move({downloadIds:[c],queueId:q.id}),1);assert.equal(manager.requireItem(c).queueId,q.id);
 assert.equal(manager.requireItem(c).savePath,dest);
 assert.equal((await desktop.list()).find(x=>x.id===q.id).settings.maxConcurrentDownloads,1);
 assert.ok(!JSON.stringify(await desktop.list()).includes(dest));
 await desktop.close();await session.close();session=null;await owner.close();owner=null;helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
 await services.close();services=null;
 services=await createServices(options);assert.equal(services.downloadQueues.list().find(x=>x.id===q.id).settings.priority,25);assert.equal(services.manager.requireItem(c).queueId,q.id);assert.equal(services.manager.requireItem(c).status,"queued");assert.notEqual(services.manager.requireItem(c).manualQueueStart,true);assert.equal(services.manager.running.has(c),false);
 assert.deepEqual(services.downloadQueues.delete(q.id),{deleted:true,moved:3});assert.equal(services.manager.requireItem(c).queueId,"default");
 t.diagnostic(JSON.stringify({createMs,transferMs,bytes:4*1024*1024,receiptQueries:queries,lostAckRecovered:lost,scheduleBlocked:true,manualProgression:true,pauseResume:true,destinationVerified:true,persisted:true,hashMatch:true}));
 }finally{await session?.close();await owner?.close();if(helper&&helper.exitCode===null)helper.kill();await stopped?.catch(()=>{});key?.fill(0);await services?.close();}
});
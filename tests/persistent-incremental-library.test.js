"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto"),{performance}=require("node:perf_hooks"),path=require("node:path");
const {temporary,waitFor}=require("./helpers"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,validResult,parseReply}=require("../src/main/supervisor/protocol"),{readUnifiedLibrary}=require("../src/main/supervisor/unified-library"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(b){if(!Buffer.isBuffer(b))b=Buffer.from(JSON.stringify(b));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(4+n);cb(m);}});}
function done(p){return new Promise((resolve,reject)=>{p.once("error",reject);p.once("close",resolve);});}
test("persistent authenticated pipe incrementally synchronizes 20,000 mixed records and reconnects",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:55000},async t=>{
 const root=await temporary(t),key=randomBytes(32),name="downbound-test-"+randomBytes(16).toString("hex");
 const rows=Array.from({length:20000},(_,i)=>({id:randomUUID(),status:"completed",downloadedSize:1024,totalSize:1024,speed:0,filename:"file-"+i+".bin",createdAt:new Date(1700000000000+i*1000).toISOString(),kind:["file","media","torrent"][i%3],category:"Other"}));
 const manager={items:new Map(rows.map(x=>[x.id,x]))},model=createReadModel(manager,{enableUnified:true,enableIncremental:true});
 const helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const stopped=done(helper);stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready,forwarded=0,quit=false;parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event==="quit-request"){quit=true;return;}forwarded++;let reply;try{const req=parseRequest(msg),result=model(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));
 let session,second;
 try{
 await waitFor(()=>ready||helper.exitCode!==null,5000,"helper ready");assert.equal(ready.pid,helper.pid);
 const cfg={dotnet,pipeDll:dll,pipeName:name,pipePid:ready.pid};
 let calls=0,bytes=0,transport;
 const request=async(op,args)=>{const r=await transport(op,args);calls++;bytes+=Buffer.byteLength(JSON.stringify(r));return r;};
 const client=require("../src/main/supervisor/incremental-library").createDesktopIncrementalLibrary({request});
 session=openSession(cfg,key);await session.initialized;transport=session.request;
 let start=performance.now();const full=await client.refresh(),fullMs=performance.now()-start,fullRequests=calls,fullBytes=bytes;
 assert.equal(full.total,20000);assert.deepEqual(client.snapshot().map(r=>r.id),rows.slice().reverse().map(r=>r.id));
 let prevCalls=calls,prevBytes=bytes;start=performance.now();const idle=await client.refresh(),idleMs=performance.now()-start,idleRequests=calls-prevCalls,idleBytes=bytes-prevBytes;
 assert.equal(idle.changes,0);assert.equal(idleRequests,2);
 rows[0].status="paused";rows[1].stage="merging";rows[1].stageProgress=70;rows[2].peers=5;rows[3].privateSession=true;manager.items.delete(rows[4].id);
 const added={...rows[5],id:randomUUID(),filename:"new.bin"};manager.items.set(added.id,added);
 prevCalls=calls;prevBytes=bytes;start=performance.now();const delta=await client.refresh(),deltaMs=performance.now()-start,deltaRequests=calls-prevCalls,deltaBytes=bytes-prevBytes;
 assert.equal(delta.changes,6);assert.equal(delta.total,19999);assert.equal(client.get(rows[3].id),null);assert.equal(client.get(rows[4].id),null);assert.equal(client.get(added.id).filename,"new.bin");
 assert.equal(await session.close(),0);const firstPid=session.pid;session=null;
 rows[0].status="queued";second=openSession(cfg,key);await second.initialized;assert.notEqual(second.pid,firstPid);transport=second.request;
 prevCalls=calls;start=performance.now();const resumed=await client.refresh(),reconnectSyncMs=performance.now()-start;
 assert.equal(resumed.mode,"delta");assert.equal(resumed.changes,1);assert.equal(calls-prevCalls,3);assert.equal(client.get(rows[0].id).status,"queued");
 await client.close();assert.equal(await second.close(),0);second=null;
 require("./fixtures/native-tray-command.cjs").requestQuit(helper);await waitFor(()=>quit,5000,"native quit request");assert.equal(helper.exitCode,null);helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);assert.equal(quit,true);
 t.diagnostic(JSON.stringify({rows:full.total,fullMs,fullRequests,fullBytes,idleMs,idleRequests,idleBytes,deltaMs,deltaRequests,deltaBytes,changes:delta.changes,reconnectSyncMs,reconnected:true,forwarded}));
 }finally{await session?.close();await second?.close();model.close();key.fill(0);if(helper.exitCode===null)helper.kill();await stopped.catch(()=>{});}
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto"),{performance}=require("node:perf_hooks"),path=require("node:path");
const {temporary,waitFor}=require("./helpers"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,validResult,parseReply}=require("../src/main/supervisor/protocol"),{readUnifiedLibrary}=require("../src/main/supervisor/unified-library"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_LONG_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_LONG_PIPE_DLL;
function frame(b){if(!Buffer.isBuffer(b))b=Buffer.from(JSON.stringify(b));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(4+n);cb(m);}});}
function done(p){return new Promise((resolve,reject)=>{p.once("error",reject);p.once("close",resolve);});}
test("opt-in native session survives idle, request count and helper lifetime limits",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:120000},async t=>{
 const root=await temporary(t),key=randomBytes(32),name="downbound-test-"+randomBytes(16).toString("hex");
 const model=createReadModel({items:new Map()},{enableUnified:true,enableIncremental:true});
 const helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const stopped=done(helper);stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready,forwarded=0,quit=false;parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event==="quit-request"){quit=true;return;}forwarded++;let reply;try{const req=parseRequest(msg),result=model(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));
 let session,second;
 try{
 await waitFor(()=>ready||helper.exitCode!==null,5000,"helper ready");assert.equal(ready.pid,helper.pid);
 const cfg={dotnet,pipeDll:dll,pipeName:name,pipePid:ready.pid,longSession:true};
 const started=performance.now();session=openSession(cfg,key);await session.initialized;
 const first=await session.request("health");assert.equal(first.ready,true);
 await new Promise(r=>setTimeout(r,6500));assert.equal((await session.request("health")).ready,true);
 const batch=performance.now();for(let i=0;i<2050;i++)assert.equal((await session.request("health")).ready,true);
 const batchMs=performance.now()-batch,remaining=53000-(performance.now()-started);
 if(remaining>0)await new Promise(r=>setTimeout(r,remaining));
 assert.equal((await session.request("health")).ready,true);const lifetimeMs=performance.now()-started;assert.ok(lifetimeMs>50000);assert.equal(await session.close(),0);session=null;
 second=openSession(cfg,key);await second.initialized;assert.equal((await second.request("health")).ready,true);assert.equal(await second.close(),0);second=null;
 assert.equal(forwarded,2054);require("./fixtures/native-tray-command.cjs").requestQuit(helper);await waitFor(()=>quit,5000,"native quit request");assert.equal(helper.exitCode,null);helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);assert.equal(quit,true);
 t.diagnostic(JSON.stringify({lifetimeMs,batchMs,forwarded,idleWithoutHeartbeatMs:6500,authenticatedReconnect:true,gracefulQuit:true}));
 }finally{await session?.close();await second?.close();model.close();key.fill(0);if(helper.exitCode===null)helper.kill();await stopped.catch(()=>{});}
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto"),{performance}=require("node:perf_hooks"),path=require("node:path");
const {temporary,waitFor}=require("./helpers"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,validResult,parseReply}=require("../src/main/supervisor/protocol"),{readUnifiedLibrary}=require("../src/main/supervisor/unified-library"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(b){if(!Buffer.isBuffer(b))b=Buffer.from(JSON.stringify(b));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(4+n);cb(m);}});}
function done(p){return new Promise((resolve,reject)=>{p.once("error",reject);p.once("close",resolve);});}
test("persistent authenticated pipe synchronizes 20,000 mixed records and reconnects",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:55000},async t=>{
 const root=await temporary(t),key=randomBytes(32),name="downbound-test-"+randomBytes(16).toString("hex");
 const rows=Array.from({length:20000},(_,i)=>({id:randomUUID(),status:"completed",downloadedSize:1024,totalSize:1024,speed:0,filename:"file-"+i+".bin",createdAt:new Date(1700000000000+i*1000).toISOString(),kind:["file","media","torrent"][i%3],category:"Other"}));
 const model=createReadModel({items:new Map(rows.map(x=>[x.id,x]))},{enableUnified:true});
 const helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const stopped=done(helper);stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready,forwarded=0,quit=false;parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event==="quit-request"){quit=true;return;}forwarded++;let reply;try{const req=parseRequest(msg),result=model(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));
 let session,second;
 try{
 await waitFor(()=>ready||helper.exitCode!==null,5000,"helper ready");assert.equal(ready.pid,helper.pid);
 const cfg={dotnet,pipeDll:dll,pipeName:name,pipePid:ready.pid};
 async function once(i){const req={v:1,id:i,op:"health",args:{}};const p=spawn(dotnet,[dll,"client",name,String(ready.pid),"request"],{stdio:["pipe","pipe","pipe"],windowsHide:true});const end=done(p);let reply;parse(p.stdout,m=>reply=m);p.stderr.resume();p.stdin.on("error",()=>{});const input=Buffer.concat([frame(key),frame(req)]);p.stdin.end(input,()=>input.fill(0));const timer=setTimeout(()=>p.kill(),5000);try{assert.equal(await end,0);return parseReply(reply,req);}finally{clearTimeout(timer);}}
 let start=performance.now();for(let i=1;i<=24;i++)assert.equal((await once(i)).ready,true);const oneShotMs=performance.now()-start;
 start=performance.now();session=openSession(cfg,key);await session.initialized;for(let i=0;i<24;i++)assert.equal((await session.request("health")).ready,true);const persistentMs=performance.now()-start;
 start=performance.now();const actual=await readUnifiedLibrary(session.request);const syncMs=performance.now()-start;
 assert.deepEqual(actual.map(x=>x.id),rows.slice().reverse().map(x=>x.id));assert.deepEqual(actual.map(x=>x.kind),rows.slice().reverse().map(x=>x.kind));assert.equal(await session.close(),0);const firstPid=session.pid;session=null;
 second=openSession(cfg,key);await second.initialized;assert.notEqual(second.pid,firstPid);assert.equal((await second.request("unified.get",{id:rows[0].id})).status,"completed");
 await assert.rejects(second.request("control.info"),{code:"NOT_FOUND"});assert.equal((await second.request("health")).ready,true);assert.equal(await second.close(),0);second=null;
 require("./fixtures/native-tray-command.cjs").requestQuit(helper);await waitFor(()=>quit,5000,"native quit request");assert.equal(helper.exitCode,null);helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);assert.equal(quit,true);
 t.diagnostic(JSON.stringify({rows:actual.length,oneShotRequests:24,oneShotMs,persistentMs,syncMs,forwarded,clientLaunchesForLibrary:1,reconnected:true}));
 }finally{await session?.close();await second?.close();key.fill(0);if(helper.exitCode===null)helper.kill();await stopped.catch(()=>{});}
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto"),path=require("node:path");
const {temporary,waitFor}=require("./helpers"),{mediaFixture}=require("./media-fixture");
const {MediaDetector}=require("../src/main/media/MediaDetector"),{createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("native session carries real media extraction metadata and retains owner-only source URLs",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:55000},async t=>{
 const fixture=await mediaFixture(t);if(!fixture)return;
 const root=await temporary(t,"downbound-media-pipe-"),name="downbound-test-"+randomBytes(16).toString("hex"),key=randomBytes(32),url="https://www.youtube.com/watch?v=abcdefghijk";
 let calls=0;
 // Deliberate test-only provider adapter: use real yt-dlp and generated loopback
 // media, not a live YouTube request or a relaxation of the public URL policy.
 const detector=new MediaDetector({wrapper:{availability:()=>fixture.wrapper.availability(),getFormats:async(input,options)=>{assert.equal(input,url);calls++;return fixture.wrapper.getFormats(fixture.server.url+"/adaptive.mpd",options);}},logger:{warn(){},info(){}}});
 const owner=createMediaAnalysis(detector),read=createReadModel({items:new Map()});
 const helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const stopped=new Promise((resolve,reject)=>{helper.once("error",reject);helper.once("close",resolve)});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready,quit=false,forwarded=0;
 parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event==="quit-request"){quit=true;return;}forwarded++;let reply;try{const req=parseRequest(msg),result=req.op.startsWith("media.")?owner.handle(req):read(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));let session,second;
 try{
 await waitFor(()=>ready||helper.exitCode!==null,5000,"media helper ready");assert.equal(ready.pid,helper.pid);
 const cfg={dotnet,pipeDll:dll,pipeName:name,pipePid:ready.pid};
 session=openSession(cfg,key);await session.initialized;const {epoch}=await session.request("media.info"),args={epoch,jobId:randomUUID()};
 assert.equal((await session.request("media.begin",{...args,url})).state,"pending");assert.equal((await session.request("health")).ready,true);
 let result;for(let i=0;i<150;i++){result=await session.request("media.status",args);if(result.state!=="pending")break;await new Promise(r=>setTimeout(r,100));}
 assert.equal(result.state,"ready",JSON.stringify(result));assert.ok(result.metadata.formatCount>0);assert.equal(result.metadata.tools.ffmpeg,true);
 const rows=[];for(let offset=0;offset<result.metadata.formatCount;){const page=await session.request("media.formats",{...args,offset});rows.push(...page.formats);offset=page.next;}
 assert.ok(rows.some(f=>f.group==="video"));assert.ok(rows.some(f=>f.group==="audio"));assert.ok(rows.some(f=>f.mergeAudio));
 assert.ok(!JSON.stringify({result,rows}).includes(fixture.server.url));assert.ok(!JSON.stringify(rows).includes("previewUrl"));
 assert.equal(await session.close(),0);session=null;
 second=openSession(cfg,key);await second.initialized;assert.deepEqual(await second.request("media.status",args),result);assert.equal(calls,1);
 assert.equal((await second.request("media.release",args)).released,true);await assert.rejects(second.request("media.status",args),{code:"NOT_FOUND"});assert.equal(await second.close(),0);second=null;
 await owner.close();require("./fixtures/native-tray-command.cjs").requestQuit(helper);await waitFor(()=>quit,5000,"native quit request");assert.equal(helper.exitCode,null);helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);assert.equal(quit,true);
 t.diagnostic(JSON.stringify({realLocalYtDlp:true,generatedFfmpegFixture:true,formatCount:rows.length,video:rows.filter(f=>f.group==="video").length,audio:rows.filter(f=>f.group==="audio").length,mergeAudio:rows.some(f=>f.mergeAudio),reconnected:true,extractions:calls,forwarded,sourceUrlsExcluded:true}));
 }finally{await session?.close();await second?.close();await owner.close();key.fill(0);if(helper.exitCode===null)helper.kill();await stopped.catch(()=>{});}
});

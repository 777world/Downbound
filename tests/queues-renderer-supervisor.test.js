"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {temporary,waitFor,checksum}=require("./helpers"),{createServices}=require("../src/main/services"),{createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrentAdmission}=require("../src/main/supervisor/desktop-torrent-admission"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL,vault=process.env.QA_VAULT_DLL;const {createProvider}=require("./fixtures/dpapi-provider.cjs"),{randomUUID}=require("node:crypto");
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("approved queue dialog creates, renames, schedules and pauses a persistent queue through native supervisor",{skip:process.platform!=="win32"||!exe||!dotnet||!dll||!vault,timeout:90000},async t=>{
 const root=await temporary(t,"db-queues-ui-"),dest=path.join(root,"approved");await fs.mkdir(dest);
 let renderer,services,owner,helper,session,stopped,key;
 const options={userDataPath:path.join(root,"owner"),downloadPath:dest,binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false};
 try{
 services=await createServices(options);owner=require("../src/main/supervisor/queues-control").createQueuesControl(services.downloadQueues);
 const clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);const protection={dotnet,dll:vault,binding:randomUUID()};const name="downbound-test-"+randomBytes(16).toString("hex");key=randomBytes(32);
 helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready,events=[];parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event){events.push(msg);return;}let reply;try{const req=parseRequest(msg),result=owner.handle(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
 const provider=createProvider(protection),sealed=await provider.encryptStringAsync(key.toString("base64url"));
 await fs.writeFile(path.join(clientRoot,"connection.sealed"),sealed,{flag:"wx"});await fs.writeFile(path.join(clientRoot,"connection.json"),JSON.stringify({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid,protection,dest}),{flag:"wx"});
 renderer=require("./fixtures/isolated-renderer-launch.cjs").launchRenderer("queues-renderer-client.cjs",clientRoot,helper);
 await waitFor(()=>renderer.exited||helper.exitCode!==null,45000,"UI exit");
 await renderer.verify();
 const report=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.ok(report.lost&&report.queries>0);assert.equal(report.queue.name,"Night queue");assert.equal(report.queue.paused,false);
 const settings=report.queue.settings;assert.equal(settings.priority,42);assert.equal(settings.maxConcurrentDownloads,1);assert.equal(settings.speedLimit,1024*1024);assert.equal(settings.scheduleEnabled,true);assert.equal(settings.scheduleStartMinute,1320);assert.equal(settings.scheduleEndMinute,360);assert.equal(settings.automaticProgression,false);
 assert.equal(services.downloadQueues.list().find(q=>q.id===report.id).settings.defaultDownloadPath,dest);
 await owner.close();owner=null;helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
 await services.close();services=null;services=await createServices(options);const restored=services.downloadQueues.list().find(q=>q.id===report.id);assert.equal(restored.name,"Night queue");assert.equal(restored.settings.scheduleStartMinute,1320);
 t.diagnostic(JSON.stringify({...report,persisted:true}));
 }catch(e){try{t.diagnostic(await fs.readFile(path.join(root,"client","client-1.json.error"),"utf8"));}catch{}throw e;
 }finally{await renderer?.close();await session?.close();await owner?.close();if(helper&&helper.exitCode===null)helper.kill();await stopped?.catch(()=>{});key?.fill(0);await services?.close();}
});
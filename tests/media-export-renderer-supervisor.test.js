"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{spawn,execFileSync}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto");
const {temporary,waitFor}=require("./helpers"),{mediaFixture}=require("./media-fixture"),{createServices}=require("../src/main/services"),{createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{createProvider}=require("./fixtures/dpapi-provider.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL,vault=process.env.QA_VAULT_DLL;
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("approved Media Studio trims and exports with real transfer progress",{skip:process.platform!=="win32"||!exe||!dotnet||!dll||!vault,timeout:65000},async t=>{
 const fixture=await mediaFixture(t,{largeVideo:true,mediaDelay:40});if(!fixture)return;
 const root=await temporary(t,"db-media-ui-"),clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);
 const services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false});
 const url="https://www.youtube.com/watch?v=abcdefghijk",local=fixture.server.url+"/adaptive.mpd",poster=await fs.readFile(path.join(fixture.dir,"poster.jpg"));
 // Explicit test-only mapping to generated local media; all real engine paths remain in use.
 const wrapper=services.mediaDetector.ytdlp;let extractions=0,queued=0;
 const sourceDuration=Number(execFileSync(path.resolve("bin/ffprobe.exe"),["-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",path.join(fixture.dir,"video.mp4")],{encoding:"utf8",windowsHide:true}).trim());
 wrapper.getFormats=async(input,opts)=>{assert.equal(input,url);extractions++;return{...await fixture.wrapper.getFormats(local,opts),duration:sourceDuration,thumbnail:"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"};};
 wrapper.download=options=>{assert.equal(options.url,url);return fixture.wrapper.download({...options,url:local});};
 const originalAdd=services.manager.addMedia.bind(services.manager);services.manager.addMedia=async input=>{queued++;return originalAdd(input);};
 const owner=createMediaAnalysis(services.mediaDetector,{manager:services.manager,loadPoster:async value=>{assert.equal(value,"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg");return poster;}});
 const read=createReadModel(services.manager),key=randomBytes(32),name="downbound-test-"+randomBytes(16).toString("hex"),protection={dotnet,dll:vault,binding:randomUUID()};
 const helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let renderer,ready,events=[];parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event){events.push(msg);return;}let reply;try{const req=parseRequest(msg),result=req.op.startsWith("media.")?owner.handle(req):read(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));
 try{
 await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
 const provider=createProvider(protection),sealed=await provider.encryptStringAsync(key.toString("base64url"));
 await fs.writeFile(path.join(clientRoot,"connection.sealed"),sealed,{flag:"wx"});await fs.writeFile(path.join(clientRoot,"connection.json"),JSON.stringify({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid,fixtureUrl:url,protection}),{flag:"wx"});
 renderer=require("./fixtures/isolated-renderer-launch.cjs").launchRenderer("media-export-renderer-client.cjs",clientRoot,helper);
 await waitFor(()=>renderer.exited||helper.exitCode!==null||helper.exitCode!==null,43000,"renderer exit");
 await renderer.verify();
 const report=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.equal(report.dimensions.width,320);assert.equal(report.dimensions.height,180);assert.equal(report.formatCount,2);assert.equal(queued,1);assert.equal(extractions,1);assert.equal(report.lost,true);assert.ok(report.receiptQueries>0);
 await waitFor(()=>["completed","failed"].includes(services.manager.requireItem(report.id).status),25000,"media completion");
 const item=services.manager.requireItem(report.id);assert.equal(item.status,"completed",JSON.stringify({status:item.status,error:item.error}));
 const probe=JSON.parse(execFileSync(path.resolve("bin/ffprobe.exe"),["-v","error","-show_streams","-show_format","-of","json",item.filePath],{encoding:"utf8",windowsHide:true}));
 assert.ok(probe.streams.some(s=>s.codec_type==="video"&&s.width===320&&s.height===180));assert.ok(!probe.streams.some(s=>s.codec_type==="audio"));assert.ok(Math.abs(Number(probe.format.duration)-1.5)<0.15);assert.ok(item.filePath.endsWith(".mp4"));assert.deepEqual(item.media.segment,{start:0.5,end:2});assert.equal(item.media.exportOptions.quality,"balanced");assert.equal(report.visibleProgress,true);assert.ok(report.samples.some(s=>s.status==="processing"));
 await owner.close();helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
 if(process.env.QA_RENDERER_EVIDENCE){await fs.mkdir(process.env.QA_RENDERER_EVIDENCE,{recursive:true});for(const n of ["client-1.json","client-1.json.png","client-1.json.completed.png"])await fs.copyFile(path.join(clientRoot,n),path.join(process.env.QA_RENDERER_EVIDENCE,n));}
 t.diagnostic(JSON.stringify({actualRenderer:true,thumbnail:report.dimensions,formats:report.formatCount,selected:report.selected,queued,extractions,videoVerified:true,audioRemoved:true,visibleProgress:report.visibleProgress,observedStages:[...new Set(report.samples.map(s=>s.stage).filter(Boolean))],samples:report.samples.length,duration:Number(probe.format.duration),bytes:Number(probe.format.size),receiptQueries:report.receiptQueries}));
 }catch(e){try{t.diagnostic(await fs.readFile(path.join(clientRoot,"client-1.json.error"),"utf8"));}catch{}throw e;}finally{await renderer?.close();await owner.close();key.fill(0);if(helper.exitCode===null)helper.kill();await stopped.catch(()=>{});await services.close();}
});

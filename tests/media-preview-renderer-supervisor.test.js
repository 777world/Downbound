"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{spawn,execFileSync}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto");
const {temporary,waitFor}=require("./helpers"),{mediaFixture}=require("./media-fixture"),{createServices}=require("../src/main/services"),{createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{createProvider}=require("./fixtures/dpapi-provider.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL,vault=process.env.QA_VAULT_DLL;
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("approved Media Studio plays and seeks owner-scoped preview",{skip:process.platform!=="win32"||!exe||!dotnet||!dll||!vault,timeout:65000},async t=>{
 const rssBefore=process.memoryUsage().rss;const fixture=await mediaFixture(t,{largeVideo:true,mediaDelay:40});if(!fixture)return;
 const root=await temporary(t,"db-media-ui-"),clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);
 const services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false});
 const url="https://www.youtube.com/watch?v=abcdefghijk",local=fixture.server.url+"/adaptive.mpd",poster=await fs.readFile(path.join(fixture.dir,"poster.jpg"));
 // Explicit test-only mapping to generated local media; all real engine paths remain in use.
 const wrapper=services.mediaDetector.ytdlp;let extractions=0,queued=0;
 const sourceDuration=Number(execFileSync(path.resolve("bin/ffprobe.exe"),["-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",path.join(fixture.dir,"video.mp4")],{encoding:"utf8",windowsHide:true}).trim());
 wrapper.getFormats=async(input,opts)=>{assert.equal(input,url);extractions++;return{...await fixture.wrapper.getFormats(local,opts),duration:sourceDuration,formats:[{formatId:"p1",group:"video",ext:"mp4",width:320,height:180,fps:15,hasVideo:true,hasAudio:true,mergeAudio:false,previewUrl:"https://r1.googlevideo.com/videoplayback?sig=fixture-secret"}],thumbnail:"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"};};
 wrapper.download=options=>{assert.equal(options.url,url);return fixture.wrapper.download({...options,url:local});};
 const originalAdd=services.manager.addMedia.bind(services.manager);services.manager.addMedia=async input=>{queued++;return originalAdd(input);};
 const {createMediaPreview}=require("../src/main/supervisor/media-preview");
 let upstreamRequests=0,issued=null,requestedRanges=[];
 const preview=await createMediaPreview({open:(source,range,signal)=>new Promise((resolve,reject)=>{
  assert.equal(source,"https://r1.googlevideo.com/videoplayback?sig=fixture-secret");upstreamRequests++;requestedRanges.push(range);
  const headers={};if(range)headers.Range="bytes="+range.start+"-"+(range.end??"");
  const req=require("node:http").get(fixture.server.url+"/video.mp4",{headers,signal},resolve);req.on("error",reject);
 })});
 const issue=preview.issue;preview.issue=(...args)=>{issued=issue(...args);return issued;};
 const owner=createMediaAnalysis(services.mediaDetector,{preview,manager:services.manager,loadPoster:async value=>{assert.equal(value,"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg");return poster;}});
 const read=createReadModel(services.manager),key=randomBytes(32),name="downbound-test-"+randomBytes(16).toString("hex"),protection={dotnet,dll:vault,binding:randomUUID()};
 const helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let renderer,ready,events=[];parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event){events.push(msg);return;}let reply;try{const req=parseRequest(msg),result=req.op.startsWith("media.")?owner.handle(req):read(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));
 try{
 await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
 const provider=createProvider(protection),sealed=await provider.encryptStringAsync(key.toString("base64url"));
 await fs.writeFile(path.join(clientRoot,"connection.sealed"),sealed,{flag:"wx"});await fs.writeFile(path.join(clientRoot,"connection.json"),JSON.stringify({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid,fixtureUrl:url,protection}),{flag:"wx"});
 renderer=require("./fixtures/isolated-renderer-launch.cjs").launchRenderer("media-preview-renderer-client.cjs",clientRoot,helper);
 await waitFor(()=>renderer.exited||helper.exitCode!==null||helper.exitCode!==null,43000,"renderer exit");
 await renderer.verify();
 const report=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));
 assert.equal(report.metadata.width,320);assert.equal(report.metadata.height,180);assert.ok(report.advanced>.35);assert.ok(Math.abs(report.seeked-2.1)<.1);assert.ok(Math.abs(report.stepped-(2.1+1/15))<.025);assert.equal(queued,0);assert.equal(extractions,1);assert.ok(upstreamRequests>0);assert.ok(issued);
 const revoked=await fetch("http://127.0.0.1:"+issued.port+"/preview",{headers:{Authorization:"Bearer "+issued.token}});assert.equal(revoked.status,404);
 await owner.close();helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
 t.diagnostic(JSON.stringify({...report,upstreamRequests,requestedRanges,queued,revoked:true,testProcessRssBeforeMiB:Math.round(rssBefore/1048576*100)/100,testProcessRssAfterMiB:Math.round(process.memoryUsage().rss/1048576*100)/100}));
 }catch(e){try{t.diagnostic(await fs.readFile(path.join(clientRoot,"client-1.json.error"),"utf8"));}catch{}throw e;}finally{await renderer?.close();await owner.close();await preview.close();key.fill(0);if(helper.exitCode===null)helper.kill();await stopped.catch(()=>{});await services.close();}
});

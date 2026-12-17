"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {temporary,waitFor,checksum}=require("./helpers"),{createServices}=require("../src/main/services"),{createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrentAdmission}=require("../src/main/supervisor/desktop-torrent-admission"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL,vault=process.env.QA_VAULT_DLL;const {createProvider}=require("./fixtures/dpapi-provider.cjs"),{randomUUID}=require("node:crypto");
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("approved RSS Settings queues one new real torrent through native supervisor and preserves history after restart",{skip:process.platform!=="win32"||!exe||!dotnet||!dll||!vault,timeout:90000},async t=>{
 const root=await temporary(t,"db-rss-supervisor-"),seedDir=path.join(root,"seed"),dest=path.join(root,"approved");await fs.mkdir(seedDir);await fs.mkdir(dest);
 const data=randomBytes(2*1024*1024),file=path.join(seedDir,"fixture.bin");await fs.writeFile(file,data);
 const {default:WebTorrent}=await import("webtorrent"),seeder=new WebTorrent({dht:false,tracker:false,lsd:false,utp:false,natUpnp:false,natPmp:false});
 let renderer,services,owner,helper,session,stopped,key,server;
 const options={userDataPath:path.join(root,"owner"),downloadPath:dest,binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false};
 const h="0".repeat(39)+"1",item=(hash,title)=>"<item><title>"+title+"</title><link>magnet:?xt=urn:btih:"+hash+"</link></item>",xml=entries=>"<rss><channel>"+entries.join("")+"</channel></rss>";
 let body=xml([item(h,"Linux ISO baseline")]),requests=0;
 try{
 const seed=await new Promise((resolve,reject)=>{seeder.once("error",reject);seeder.seed(file,{announce:[],private:true},resolve);});
 server=require("node:http").createServer((req,res)=>{requests++;res.writeHead(200,{"content-type":"application/rss+xml","content-length":Buffer.byteLength(body)});res.end(body);});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 const {fetchFeed}=require("../src/main/engine/TorrentFeed");
 // Test-only request override maps the validated public feed URL to a local fixture.
 const fetchEntries=(url,opts)=>fetchFeed(url,{...opts,requestImpl:async(input,o)=>{assert.equal(input,"https://feeds.example.org/linux.xml");assert.equal(o.allowRedirect("https://other.example",input),false);return{response:await new Promise((resolve,reject)=>{const r=require("node:http").get("http://127.0.0.1:"+server.address().port,{signal:o.signal},resolve);r.on("error",reject);})};}});
 services=await createServices(options);services.torrentFeeds.fetchEntries=fetchEntries;
 const manager=services.manager;owner=require("../src/main/supervisor/rss-control").createRssControl(services.torrentFeeds);
 const clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);const protection={dotnet,dll:vault,binding:randomUUID()};const name="downbound-test-"+randomBytes(16).toString("hex");key=randomBytes(32);
 helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready,events=[];parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event){events.push(msg);return;}let reply;try{const req=parseRequest(msg),result=owner.handle(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
 const provider=createProvider(protection),sealed=await provider.encryptStringAsync(key.toString("base64url"));
 await fs.writeFile(path.join(clientRoot,"connection.sealed"),sealed,{flag:"wx"});await fs.writeFile(path.join(clientRoot,"connection.json"),JSON.stringify({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid,protection}),{flag:"wx"});
 renderer=require("./fixtures/isolated-renderer-launch.cjs").launchRenderer("rss-renderer-client.cjs",clientRoot,helper);
 await waitFor(async()=>fs.access(path.join(clientRoot,"client-1.json.baseline")).then(()=>true,()=>false)||renderer.exited||helper.exitCode!==null,25000,"UI baseline");
 assert.equal(manager.items.size,0);
 body=xml([item(h,"Linux ISO baseline"),item(seed.infoHash,"Linux ISO fixture"),item("0".repeat(39)+"2","Linux ISO beta")]);
 await fs.writeFile(path.join(clientRoot,"client-1.json.new"),"ready",{flag:"wx"});
 await waitFor(()=>renderer.exited||helper.exitCode!==null,45000,"UI exit");
 await renderer.verify();
 const report=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.ok(report.lost&&report.queries>0);assert.equal(report.previewCount,1);assert.equal(report.pollResult.queued,1);assert.equal(manager.items.size,1);
 const id=[...manager.items.keys()][0];await waitFor(()=>manager.running.has(id),25000,"torrent worker");
 const port=seeder.address()?.port||seeder.torrentPort,transferStart=performance.now();await waitFor(async()=>{const engine=manager.running.get(id);return engine?await engine.addPeer("127.0.0.1:"+port):false;},15000,"confirmed local peer admission");
 await waitFor(()=>["completed","failed"].includes(manager.requireItem(id).status),30000,"completed torrent");
 const job=manager.requireItem(id);assert.equal(job.status,"completed",job.error);const output=await fs.readFile(job.filePath);assert.equal(checksum(output),checksum(data));const transferMs=performance.now()-transferStart;
 await owner.close();owner=null;helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
 await services.close();services=null;
 services=await createServices(options);services.torrentFeeds.fetchEntries=fetchEntries;const list=services.torrentFeeds.getAll();assert.equal(list.length,1);assert.equal(list[0].enabled,false);assert.equal(services.manager.items.size,1);
 await services.torrentFeeds.setEnabled(report.feedId,true);await waitFor(()=>services.torrentFeeds.getAll()[0].result!==null,10000,"restart poll");
 assert.equal(services.torrentFeeds.getAll()[0].result.queued,0);assert.equal(services.manager.items.size,1);
 await services.torrentFeeds.remove(report.feedId);assert.equal(services.torrentFeeds.getAll().length,0);
 t.diagnostic(JSON.stringify({...report,bytes:output.length,sha256:checksum(output),transferMs,requests,restartDeduplicated:true,removed:true}));
 }catch(e){try{t.diagnostic(await fs.readFile(path.join(root,"client","client-1.json.error"),"utf8"));}catch{}throw e;
 }finally{await renderer?.close();await session?.close();await owner?.close();if(helper&&helper.exitCode===null)helper.kill();await stopped?.catch(()=>{});key?.fill(0);await services?.close();if(!seeder.destroyed)await new Promise(r=>seeder.destroy(r));if(server)await new Promise(r=>server.close(r));}
});
"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {temporary,waitFor,checksum}=require("./helpers"),{createServices}=require("../src/main/services"),{createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrentAdmission}=require("../src/main/supervisor/desktop-torrent-admission"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL,vault=process.env.QA_VAULT_DLL;const {createProvider}=require("./fixtures/dpapi-provider.cjs"),{randomUUID}=require("node:crypto");
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("approved Torrent dialog resolves a real magnet and queues selected files through native supervisor",{skip:process.platform!=="win32"||!exe||!dotnet||!dll||!vault,timeout:90000},async t=>{
 const root=await temporary(t,"db-admission-"),seedDir=path.join(root,"seed"),dest=path.join(root,"approved");await fs.mkdir(seedDir);await fs.mkdir(dest);
 const data=randomBytes(4*1024*1024),other=randomBytes(4*1024*1024);
 await fs.writeFile(path.join(seedDir,"chosen.bin"),data);await fs.writeFile(path.join(seedDir,"excluded.bin"),other);
  const {default:Server}=await import("bittorrent-tracker/server"),tracker=new Server({udp:false,ws:false,http:true,stats:false});
 await new Promise((r,j)=>{tracker.once("error",j);tracker.listen(0,"127.0.0.1",r);});
 const announce="http://127.0.0.1:"+tracker.http.address().port+"/announce";
 const {default:WebTorrent}=await import("webtorrent"),seeder=new WebTorrent({dht:false,tracker:true,lsd:false,utp:false,natUpnp:false,natPmp:false});
 let renderer,services,owner,helper,session,stopped,key;
 try{
 const seed=await new Promise((resolve,reject)=>{seeder.once("error",reject);seeder.seed(seedDir,{announce:[announce],private:true,pieceLength:16384},resolve);});
 const bytes=Buffer.from(seed.torrentFile);assert.ok(bytes.length>4096);
 const source="magnet:?xt=urn:btih:"+seed.infoHash+"&tr="+encodeURIComponent(announce);
 services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:dest,binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false});
 const manager=services.manager; const {createTorrentSourceResolver}=require("../src/main/supervisor/torrent-source"),{inspectTorrent}=require("../src/main/engine/TorrentMetadata");
 owner=createTorrentControl(manager,{enableAdmission:true,resolveSource:createTorrentSourceResolver({magnet:(source,opts)=>inspectTorrent(source,{...opts,timeoutMs:10000,clientFactory:WT=>new WT({dht:false,tracker:true,lsd:false,utp:false,natUpnp:false,natPmp:false})})})});
 const clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);const protection={dotnet,dll:vault,binding:randomUUID()};const name="downbound-test-"+randomBytes(16).toString("hex");key=randomBytes(32);
 helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready,events=[];parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event){events.push(msg);return;}let reply;try{const req=parseRequest(msg),result=owner.handle(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
 const provider=createProvider(protection),sealed=await provider.encryptStringAsync(key.toString("base64url"));
 await fs.writeFile(path.join(clientRoot,"connection.sealed"),sealed,{flag:"wx"});await fs.writeFile(path.join(clientRoot,"connection.json"),JSON.stringify({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid,source,dest,protection}),{flag:"wx"});
 renderer=require("./fixtures/isolated-renderer-launch.cjs").launchRenderer("torrent-source-renderer-client.cjs",clientRoot,helper);
 await waitFor(()=>renderer.exited||helper.exitCode!==null,45000,"UI exit");
 await renderer.verify();
 const report=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.ok(report.lost&&report.queries>0&&report.chunks===0);
 const id=report.id,row=manager.requireItem(id);assert.equal(manager.items.size,1);assert.equal(row.status,"paused");assert.deepEqual(row.selectedFiles,[report.chosen]);assert.equal(row.torrentPriorities[report.chosen],2);assert.equal(row.savePath,dest);assert.deepEqual(row.torrentTrackers,[announce]);
 assert.equal(await manager.resume(id),true);
 await waitFor(()=>manager.requireItem(id).status==="downloading"&&manager.running.has(id),25000,"selected torrent ready");
 const port=seeder.address()?.port||seeder.torrentPort,transferStart=performance.now();assert.equal(await manager.running.get(id).addPeer("127.0.0.1:"+port),true);
 await waitFor(()=>["completed","failed"].includes(manager.requireItem(id).status),30000,"selected torrent completed");
 const item=manager.requireItem(id);assert.equal(item.status,"completed",item.error);const output=await fs.readFile(item.filePath);assert.equal(checksum(output),checksum(data));assert.equal(output.length,data.length);
 assert.equal(path.dirname(item.filePath),dest);assert.ok(!(await fs.readdir(dest)).includes("excluded.bin"));
 const transferMs=performance.now()-transferStart;
 await owner.close();helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
 t.diagnostic(JSON.stringify({...report,metadataBytes:bytes.length,selectedBytes:output.length,sha256:checksum(output),transferMs}));
 }catch(e){try{t.diagnostic(await fs.readFile(path.join(root,"client","client-1.json.error"),"utf8"));}catch{}throw e;
 }finally{await renderer?.close();await session?.close();await owner?.close();if(helper&&helper.exitCode===null)helper.kill();await stopped?.catch(()=>{});key?.fill(0);await services?.close();if(!seeder.destroyed)await new Promise(r=>seeder.destroy(r));await new Promise(r=>tracker.close(r));}
});
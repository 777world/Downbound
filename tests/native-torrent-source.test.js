"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {temporary,waitFor,checksum}=require("./helpers"),{createServices}=require("../src/main/services"),{createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrentAdmission}=require("../src/main/supervisor/desktop-torrent-admission"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("authenticated native supervisor resolves remote and magnet metadata and transfers selected data",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:90000},async t=>{
 const root=await temporary(t,"db-admission-"),seedDir=path.join(root,"seed"),dest=path.join(root,"approved");await fs.mkdir(seedDir);await fs.mkdir(dest);
 const data=randomBytes(4*1024*1024),other=randomBytes(4*1024*1024);
 await fs.writeFile(path.join(seedDir,"chosen.bin"),data);await fs.writeFile(path.join(seedDir,"excluded.bin"),other);
  const {default:Server}=await import("bittorrent-tracker/server"),tracker=new Server({udp:false,ws:false,http:true,stats:false});
 await new Promise((r,j)=>{tracker.once("error",j);tracker.listen(0,"127.0.0.1",r);});
 const announce="http://127.0.0.1:"+tracker.http.address().port+"/announce";
 const {default:WebTorrent}=await import("webtorrent"),seeder=new WebTorrent({dht:false,tracker:true,lsd:false,utp:false,natUpnp:false,natPmp:false});
 let server;
 let services,owner,helper,session,stopped,key;
 try{
 const seed=await new Promise((resolve,reject)=>{seeder.once("error",reject);seeder.seed(seedDir,{announce:[announce],private:true,pieceLength:16384},resolve);});
 const bytes=Buffer.from(seed.torrentFile);assert.ok(bytes.length>4096);
  server=require("node:http").createServer((req,res)=>{res.writeHead(200,{"content-length":bytes.length});res.end(bytes);});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 const remote="http://127.0.0.1:"+server.address().port+"/fixture.torrent",magnet="magnet:?xt=urn:btih:"+seed.infoHash+"&tr="+encodeURIComponent(announce);
 services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false});
 const manager=services.manager; const {createTorrentSourceResolver}=require("../src/main/supervisor/torrent-source"),{inspectTorrent}=require("../src/main/engine/TorrentMetadata");
 owner=createTorrentControl(manager,{enableAdmission:true,resolveSource:createTorrentSourceResolver({allowPrivateRemote:true,magnet:(source,opts)=>inspectTorrent(source,{...opts,timeoutMs:10000,clientFactory:WT=>new WT({dht:false,tracker:true,lsd:false,utp:false,natUpnp:false,natPmp:false})})})});
 const destinationId=owner.approveDestination(dest),name="downbound-test-"+randomBytes(16).toString("hex");key=randomBytes(32);
 helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
 let ready;parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event)return;let reply;try{const req=parseRequest(msg),result=owner.handle(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
 helper.stdin.write(frame(key));await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
 session=openSession({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid},key);await session.initialized;
 let lost=false,chunks=0,queries=0;const request=async(op,args)=>{const r=await session.request(op,args);if(op==="torrent.admission-chunk")chunks++;if(op==="torrent.admission-status")queries++;if(op==="torrent.admission-add"&&!lost){lost=true;throw Error("lost ack");}return r;};
 const {epoch}=await request("torrent.info",{}),desktop=createDesktopTorrentAdmission({request,epoch,readApprovedMetadata:async()=>{throw Error("Network source should not read local files");},resolveDestination:async p=>p===dest?destinationId:null});
 const rss=process.memoryUsage().rss,start=performance.now(),remoteInfo=await desktop.inspect({torrent:remote}),remoteInspectMs=performance.now()-start;
 assert.equal(remoteInfo.infoHash,seed.infoHash);assert.equal(remoteInfo.files.length,2);assert.equal(manager.items.size,0);assert.equal(chunks,0);
 const chosenRemote=remoteInfo.files.find(f=>f.name==="chosen.bin");
 const remoteId=await desktop.add({torrent:remote,infoHash:remoteInfo.infoHash,selectedFiles:[chosenRemote.index],startImmediately:false,prioritizeFirstLast:false,torrentOrder:"rarest",seedMinutes:0});
 assert.equal(manager.requireItem(remoteId).status,"paused");assert.deepEqual(manager.requireItem(remoteId).torrentTrackers,[announce]);assert.equal(await manager.cancel(remoteId),true);
 const magnetStart=performance.now(),info=await desktop.inspect({torrent:magnet}),inspectMs=performance.now()-magnetStart;
 assert.equal(info.infoHash,seed.infoHash);assert.deepEqual(info.files,remoteInfo.files);assert.equal(chunks,0);assert.doesNotMatch(JSON.stringify(info),/announce|127\.0\.0\.1|torrentFileBase64/);
 const chosen=info.files.find(f=>f.name==="chosen.bin");
 const addStart=performance.now(),id=await desktop.add({torrent:magnet,infoHash:info.infoHash,selectedFiles:[chosen.index],torrentPriorities:{[chosen.index]:2},savePath:dest,queueId:"default",startImmediately:false,prioritizeFirstLast:true,torrentOrder:"sequential",seedMinutes:0}),addMs=performance.now()-addStart;
 assert.ok(lost&&queries>0);assert.equal(manager.items.size,2);assert.deepEqual(manager.requireItem(id).torrentTrackers,[announce]);
 const row=manager.requireItem(id);assert.equal(row.status,"paused");assert.deepEqual(row.selectedFiles,[chosen.index]);assert.equal(row.torrentPriorities[chosen.index],2);assert.equal(row.savePath,dest);assert.equal(row.torrentOrder,"sequential");assert.equal(row.prioritizeFirstLast,true);
 assert.equal(await manager.resume(id),true);
 await waitFor(()=>manager.requireItem(id).status==="downloading"&&manager.running.has(id),25000,"selected torrent ready");
 const port=seeder.address()?.port||seeder.torrentPort,transferStart=performance.now();assert.equal(await manager.running.get(id).addPeer("127.0.0.1:"+port),true);
 await waitFor(()=>["completed","failed"].includes(manager.requireItem(id).status),30000,"selected torrent completed");
 const item=manager.requireItem(id);assert.equal(item.status,"completed",item.error);const output=await fs.readFile(item.filePath);assert.equal(checksum(output),checksum(data));assert.equal(output.length,data.length);
 assert.equal(path.dirname(item.filePath),dest);assert.ok(!(await fs.readdir(dest)).includes("excluded.bin"));
 const transferMs=performance.now()-transferStart;
 await desktop.close();await session.close();session=null;await owner.close();helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
 t.diagnostic(JSON.stringify({metadataBytes:bytes.length,chunks,remoteInspectMs,magnetInspectMs:inspectMs,addMs,transferMs,selectedBytes:output.length,excludedBytes:other.length,sha256:checksum(output),receiptQueries:queries,lostAckRecovered:lost,approvedDestination:true,testProcessRssBeforeMiB:rss/1048576,testProcessRssAfterMiB:process.memoryUsage().rss/1048576}));
 }finally{await session?.close();await owner?.close();if(helper&&helper.exitCode===null)helper.kill();await stopped?.catch(()=>{});key?.fill(0);await services?.close();if(!seeder.destroyed)await new Promise(r=>seeder.destroy(r));if(server)await new Promise(r=>server.close(r));await new Promise(r=>tracker.close(r));}
});
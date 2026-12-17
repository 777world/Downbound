"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {temporary,waitFor,checksum}=require("./helpers"),{createServices}=require("../src/main/services"),{createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrent}=require("../src/main/supervisor/desktop-torrent"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("native torrent supervisor observes verified pieces, pauses, resumes and finishes real local seeding",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:90000},async t=>{
 const root=await temporary(t,"db-torrent-supervisor-"),seedDir=path.join(root,"seed");await fs.mkdir(seedDir);
 const data=randomBytes(8*1024*1024),file=path.join(seedDir,"fixture.bin");await fs.writeFile(file,data);
 const {default:WebTorrent}=await import("webtorrent"),seeder=new WebTorrent({dht:false,tracker:false,lsd:false,utp:false,natUpnp:false,natPmp:false});
 let services,owner,helper,session,stopped,key;
 try{
  const seed=await new Promise((resolve,reject)=>{seeder.once("error",reject);seeder.seed(file,{announce:[],private:true},resolve);});
  const metadata=path.join(root,"fixture.torrent");await fs.writeFile(metadata,seed.torrentFile);
  services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false});
  const manager=services.manager;owner=createTorrentControl(manager);
  const id=await manager.addTorrent({torrent:metadata,seedMinutes:5});
  const cancelFile=path.join(seedDir,"cancel.bin");await fs.writeFile(cancelFile,randomBytes(65536));const cancelSeed=await new Promise((resolve,reject)=>{seeder.once("error",reject);seeder.seed(cancelFile,{announce:[],private:true},resolve);});const cancelMetadata=path.join(root,"cancel.torrent");await fs.writeFile(cancelMetadata,cancelSeed.torrentFile);const cancelId=await manager.addTorrent({torrent:cancelMetadata,startImmediately:false});
  const name="downbound-test-"+randomBytes(16).toString("hex");key=randomBytes(32);
  helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true});
  stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
  let ready;parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event)return;let reply;try{const req=parseRequest(msg),result=owner.handle(req);assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
  helper.stdin.write(frame(key));await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
  session=openSession({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid},key);await session.initialized;
  let lost=false,queries=0;
  const request=async(op,args)=>{const r=await session.request(op,args);if(op==="torrent.submit"&&args.action==="pause"&&!lost){lost=true;throw Error("lost ack");}if(op==="torrent.status")queries++;return r;};
  const {epoch}=await request("torrent.info",{}),desktop=createDesktopTorrent({request,epoch});
  await waitFor(()=>manager.requireItem(id).status==="downloading"&&manager.running.has(id),25000,"torrent ready");
  const initial=await desktop.pieces(id);assert.ok(initial&&initial.total>0);assert.equal(initial.verified,0);
  assert.equal(await desktop.pause(id),true);assert.equal((await desktop.get(id)).status,"paused");assert.ok(lost&&queries>0);
  assert.equal(await desktop.resume(id),true);
  assert.equal(await desktop.cancel(cancelId),true);assert.equal((await desktop.get(cancelId)).status,"cancelled");
  await waitFor(()=>manager.requireItem(id).status==="downloading"&&manager.running.has(id),20000,"resume ready");
  const port=seeder.address()?.port||seeder.torrentPort,start=performance.now(),rss=process.memoryUsage().rss;
  assert.equal(await manager.running.get(id).addPeer("127.0.0.1:"+port),true);
  await waitFor(()=>manager.requireItem(id).stage==="seeding"||manager.requireItem(id).status==="failed",30000,"local transfer seeding");
  const row=await desktop.get(id);assert.equal(row.stage,"seeding");assert.equal(row.downloadedSize,data.length);
  const map=await desktop.pieces(id);assert.ok(map);assert.equal(map.verified,map.total);
  const elapsedMs=performance.now()-start;
  assert.equal(await desktop.finishSeeding(id),true);await waitFor(()=>manager.requireItem(id).status==="completed",10000,"finish seeding");
  const output=await fs.readFile(manager.requireItem(id).filePath);assert.equal(checksum(output),checksum(data));
  assert.equal((await desktop.get(id)).status,"completed");
  await session.close();session=null;await owner.close();helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
  t.diagnostic(JSON.stringify({bytes:output.length,sha256:checksum(output),elapsedMs,throughputMiBps:8/(elapsedMs/1000),verifiedPieces:map.verified,totalPieces:map.total,receiptQueries:queries,lostAckRecovered:lost,cancelled:true,finishedSeeding:true,testProcessRssBeforeMiB:rss/1048576,testProcessRssAfterMiB:process.memoryUsage().rss/1048576}));
 }finally{await session?.close();await owner?.close();if(helper&&helper.exitCode===null)helper.kill();await stopped?.catch(()=>{});key?.fill(0);await services?.close();if(!seeder.destroyed)await new Promise(r=>seeder.destroy(r));}
});
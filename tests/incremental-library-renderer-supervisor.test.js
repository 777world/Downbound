"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {temporary,waitFor,checksum}=require("./helpers"),{createServices}=require("../src/main/services"),{createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrent}=require("../src/main/supervisor/desktop-torrent"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{openSession}=require("./fixtures/persistent-pipe-client.cjs");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL,vault=process.env.QA_VAULT_DLL;const {createProvider}=require("./fixtures/dpapi-provider.cjs"),{randomUUID}=require("node:crypto");
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(n+4);cb(m);}});}
test("approved Torrent UI receives incremental progress and unified controls through native supervisor",{skip:process.platform!=="win32"||!exe||!dotnet||!dll||!vault,timeout:90000},async t=>{
 const root=await temporary(t,"db-torrent-supervisor-"),seedDir=path.join(root,"seed");await fs.mkdir(seedDir);
 const data=randomBytes(8*1024*1024),file=path.join(seedDir,"fixture.bin");await fs.writeFile(file,data);
 const {default:WebTorrent}=await import("webtorrent"),seeder=new WebTorrent({dht:false,tracker:false,lsd:false,utp:false,natUpnp:false,natPmp:false});
 let renderer,services,owner,helper,session,stopped,key;
 try{
  const seed=await new Promise((resolve,reject)=>{seeder.once("error",reject);seeder.seed(file,{announce:[],private:true},resolve);});
  const metadata=path.join(root,"fixture.torrent");await fs.writeFile(metadata,seed.torrentFile);
  services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false});
  const manager=services.manager,torrent=createTorrentControl(manager),actions=require("../src/main/supervisor/transfer-actions").createTransferActions(manager),read=require("../src/main/supervisor/read-model").createReadModel(manager,{enableUnified:true,enableIncremental:true});
  owner={handle:req=>req.op.startsWith("actions.")?actions.handle(req):req.op.startsWith("torrent.")?torrent.handle(req):read(req),async close(){await actions.close();await torrent.close();read.close();}};
  const id=await manager.addTorrent({torrent:metadata,seedMinutes:5});
  const clientRoot=path.join(root,"client");await fs.mkdir(clientRoot);const protection={dotnet,dll:vault,binding:randomUUID()};
  const name="downbound-test-"+randomBytes(16).toString("hex");key=randomBytes(32);
  helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),clientRoot],{stdio:["pipe","pipe","pipe"],windowsHide:true});
  stopped=new Promise((r,j)=>{helper.once("error",j);helper.once("close",r);});stopped.catch(()=>{});helper.stdin.on("error",()=>{});helper.stderr.resume();
  let ready,events=[],resumeSeen=false;parse(helper.stdout,msg=>{if(msg.ready){ready=msg;return;}if(msg.event){events.push(msg);return;}let reply;try{const req=parseRequest(msg),result=owner.handle(req);if(req.op==="actions.submit"&&req.args.action==="resume")resumeSeen=true;assert.ok(validResult(req.op,result));reply={v:1,id:req.id,ok:true,result};}catch(e){reply={v:1,id:msg.id,ok:false,code:e.code||"UNAVAILABLE"};}helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));});
  helper.stdin.write(frame(key));await waitFor(()=>ready||helper.exitCode!==null,5000,"native ready");assert.equal(ready.pid,helper.pid);
  await waitFor(()=>manager.requireItem(id).status==="downloading"&&manager.running.has(id),25000,"torrent ready");
  const provider=createProvider(protection),sealed=await provider.encryptStringAsync(key.toString("base64url"));
  await fs.writeFile(path.join(clientRoot,"connection.sealed"),sealed,{flag:"wx"});await fs.writeFile(path.join(clientRoot,"connection.json"),JSON.stringify({dotnet,pipeDll:dll,pipeName:name,pipePid:helper.pid,transferId:id,protection}),{flag:"wx"});
  renderer=require("./fixtures/isolated-renderer-launch.cjs").launchRenderer("incremental-library-renderer-client.cjs",clientRoot,helper);
  await waitFor(()=>resumeSeen||renderer.exited||helper.exitCode!==null,25000,"UI resume");assert.ok(resumeSeen,JSON.stringify(events));
  await waitFor(()=>manager.requireItem(id).status==="downloading"&&manager.running.has(id),20000,"resume ready");
  const port=seeder.address()?.port||seeder.torrentPort,start=performance.now();
  await waitFor(async()=>{const engine=manager.running.get(id);return engine?await engine.addPeer("127.0.0.1:"+port):false;},15000,"peer admission");
  await waitFor(()=>renderer.exited||helper.exitCode!==null||helper.exitCode!==null,40000,"UI client exit");
  await renderer.verify();
  const report=JSON.parse(await fs.readFile(path.join(clientRoot,"client-1.json"),"utf8"));assert.equal(report.cells,128);assert.equal(report.verified,128);assert.ok(report.completed&&report.lost&&report.receiptQueries>0);assert.equal(report.full,1);assert.ok(report.deltas>=3&&report.changed>=3);
  const item=manager.requireItem(id);assert.equal(item.status,"completed");const output=await fs.readFile(item.filePath);assert.equal(checksum(output),checksum(data));
  await owner.close();helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);
  t.diagnostic(JSON.stringify({...report,bytes:output.length,sha256:checksum(output),resumeToUiFinishMs:performance.now()-start}));
 }catch(e){try{t.diagnostic(await fs.readFile(path.join(root,"client","client-1.json.error"),"utf8"));}catch{}throw e;
 }finally{await renderer?.close();await session?.close();await owner?.close();if(helper&&helper.exitCode===null)helper.kill();await stopped?.catch(()=>{});key?.fill(0);await services?.close();if(!seeder.destroyed)await new Promise(r=>seeder.destroy(r));}
});
"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),{createHash,randomBytes}=require("node:crypto");
const {createServices}=require("../src/main/services");
const {parseFeed}=require("../src/main/engine/TorrentFeed");
const {TorrentFeedService}=require("../src/main/engine/TorrentFeedService");
const {TransferWorker}=require("../src/main/engine/transfer-worker");
const root=path.resolve(__dirname,".."),sha=b=>createHash("sha256").update(b).digest("hex");
async function waitFor(fn,ms=20000){const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,100))}throw Error("Timed out waiting for test condition")}
test("RSS integrated with real manager: disabled, preview, automatic new entry, queue, complete exact torrent, deduplicate after restart",{timeout:60000},async()=>{
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-rss-real-"));let services,seeder;
 const options={userDataPath:path.join(folder,"profile"),downloadPath:path.join(folder,"out"),binPath:path.join(root,"bin"),extensionPath:path.join(root,"dist-extension"),port:0};
 try{
  const {default:WebTorrent}=await import("webtorrent");
  seeder=new WebTorrent({dht:false,tracker:false,lsd:false,utp:false,natUpnp:false,natPmp:false});
  const bytes=randomBytes(2*1024*1024),file=path.join(folder,"linux-fixture.bin");await fs.writeFile(file,bytes);
  const seed=await new Promise((resolve,reject)=>{seeder.once("error",reject);seeder.seed(file,{announce:[],private:true},resolve)});
  let entries=[],checks=0;
  const fetchEntries=async()=>{checks++;return entries};
  services=await createServices(options);
  services.torrentFeeds.fetchEntries=fetchEntries;
  const config=await services.torrentFeeds.add({url:"https://feeds.example.org/linux.xml",rule:{include:["linux"],exclude:["beta"],maxPerPoll:1}});
  assert.equal(config.enabled,false);assert.equal(checks,0);
  assert.deepEqual(await services.torrentFeeds.preview(config.id),[]);assert.equal(checks,1);
  await services.torrentFeeds.setEnabled(config.id,true);
  await waitFor(()=>services.torrentFeeds.getAll()[0].result?.baseline);
  entries=parseFeed('<rss><channel><item><title>Linux Fixture</title><link>magnet:?xt=urn:btih:'+seed.infoHash+'</link></item></channel></rss>');
  const result=await services.torrentFeeds.poll(config.id);assert.equal(result.queued,1);
  const job=services.manager.getAll().find(x=>x.kind==="torrent");assert.ok(job);
  assert.equal((await services.torrentFeeds.poll(config.id)).queued,0);
  const port=seeder.address()?.port||seeder.torrentPort;assert.ok(port);
  await waitFor(async()=>{const x=services.manager.running.get(job.id);if(!x)return false;return await x.addPeer("127.0.0.1:"+port).catch(()=>false)},15000);
  const done=await waitFor(()=>{const x=services.manager.requireItem(job.id);if(x.status==="failed")throw Error(x.error);return x.status==="completed"&&x},30000);
  assert.equal(sha(await fs.readFile(done.filePath)),sha(bytes));
  await services.torrentFeeds.setEnabled(config.id,false);await services.close();services=null;
  services=await createServices(options);services.torrentFeeds.fetchEntries=fetchEntries;
  assert.equal(services.torrentFeeds.getAll()[0].enabled,false);
  assert.equal(services.manager.getAll().filter(x=>x.kind==="torrent").length,1);
  await services.torrentFeeds.remove(config.id);assert.equal(services.torrentFeeds.getAll().length,0);
  console.log("Verified actual RSS-queued torrent bytes:",bytes.length);
 }finally{await services?.close();if(seeder&&!seeder.destroyed)await new Promise(r=>seeder.destroy(r));await fs.rm(folder,{recursive:true,force:true})}
});
test("Reddit selected quality travels over worker IPC; arbitrary options do not",()=>{
 const worker=new TransferWorker("http");worker.child={connected:true};let message;worker.send=x=>message=x;
 const transfer=worker.createTransfer({id:"fixture",redditQualityHeight:392,playbackSite:"reddit",untrustedExtra:true});
 worker.start(transfer);assert.equal(message.options.redditQualityHeight,392);assert.equal(message.options.playbackSite,"reddit");assert.equal(Object.hasOwn(message.options,"untrustedExtra"),false);
});
test("feed configuration rejects query credentials and no rules",()=>{const {configuration}=require("../src/main/engine/TorrentFeedService");assert.throws(()=>configuration({url:"https://example.org/rss?token=secret",rule:{include:["Linux"]}}),/query credentials/);assert.throws(()=>configuration({url:"https://example.org/rss",rule:{include:[]}}),/include term/)});

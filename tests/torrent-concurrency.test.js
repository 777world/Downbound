"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {randomBytes}=require("node:crypto");
const {temporary,waitFor,checksum}=require("./helpers");
const {createServices}=require("../src/main/services");
test("six real local torrent jobs complete through the shared transfer worker without corruption",{timeout:180000},async t=>{
 const root=await temporary(t),seedRoot=path.join(root,"seed");
 await fs.mkdir(seedRoot);
 const {default:WebTorrent}=await import("webtorrent");
 const seeder=new WebTorrent({dht:false,tracker:false,lsd:false,utp:false,natUpnp:false,natPmp:false});
 let services;
 try{
  services=await createServices({userDataPath:path.join(root,"profile"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0});
  await services.settings.set("maxConcurrentDownloads",6);
  const jobs=[];
  for(let i=0;i<6;i++){
   const bytes=randomBytes(8*1024*1024),name="stress-"+i+".bin",file=path.join(seedRoot,name);
   await fs.writeFile(file,bytes);
   const torrent=await new Promise((resolve,reject)=>{const onError=e=>reject(e);seeder.once("error",onError);seeder.seed(file,{announce:[],private:true},value=>{seeder.off("error",onError);resolve(value)})});
   const metadata=path.join(root,name+".torrent");
   await fs.writeFile(metadata,torrent.torrentFile);
   jobs.push({metadata,hash:checksum(bytes),bytes:bytes.length});
  }
  for(const job of jobs)job.id=await services.manager.addTorrent({torrent:job.metadata});
  const port=seeder.address()?.port||seeder.torrentPort;
  await waitFor(()=>jobs.every(j=>services.manager.requireItem(j.id).status==="downloading"&&services.manager.running.has(j.id)),45000,"six simultaneous torrent jobs");
  for(const job of jobs){const map=await services.manager.running.get(job.id).pieceMap();assert.ok(map&&map.total>0);assert.equal(map.verified,0);assert.equal(map.cells.reduce((n,c)=>n+c.total,0),map.total);}
  const start=performance.now();
  assert.ok(port>0);
  for(const job of jobs)assert.equal(await services.manager.running.get(job.id).addPeer("127.0.0.1:"+port),true);
  try{
   await waitFor(()=>jobs.every(j=>["completed","failed","cancelled"].includes(services.manager.requireItem(j.id).status)),120000,"six actual torrent transfers");
  }catch(error){
   const states=jobs.map(j=>{const x=services.manager.requireItem(j.id);return {status:x.status,bytes:x.downloadedSize,total:x.totalSize,peers:x.peers,seeds:x.seeds,speed:x.speed,error:x.error,phase:x.phase}});
   const seedStates=seeder.torrents.map(x=>({name:x.name,peers:x.numPeers,uploaded:x.uploaded,ready:x.ready}));
   throw new Error(error.message+"; jobs="+JSON.stringify(states)+"; seeder="+JSON.stringify(seedStates));
  }
  for(const job of jobs){
   const item=services.manager.requireItem(job.id);assert.equal(item.status,"completed",item.error);
   const output=await fs.readFile(item.filePath);assert.equal(output.length,job.bytes);assert.equal(checksum(output),job.hash);
  }
  const elapsedMs=Math.round(performance.now()-start);
  t.diagnostic(JSON.stringify({bytes:48*1024*1024,transfers:6,elapsedMs,met45SecondTarget:elapsedMs<=45000,throughputMiBps:48/(elapsedMs/1000)}));
 }finally{await services?.close();if(!seeder.destroyed)await new Promise(r=>seeder.destroy(r))}
});

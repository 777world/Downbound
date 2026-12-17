"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto"),http=require("node:http"),fs=require("node:fs/promises"),path=require("node:path");
const {sourceKind,createTorrentSourceResolver}=require("../src/main/supervisor/torrent-source"),{inspectTorrent}=require("../src/main/engine/TorrentMetadata"),{createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrentAdmission}=require("../src/main/supervisor/desktop-torrent-admission"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{temporary}=require("./helpers");
const url="https://example.test/file.torrent",hash="a".repeat(40),magnet="magnet:?xt=urn:btih:"+hash;
async function metadata(){
 const {default:bencode}=await import("bencode");return Buffer.from(bencode.encode({info:{name:"fixture.bin","piece length":16384,pieces:Buffer.alloc(20),length:16384}}));
}
test("source validation rejects paths, credential URLs and unexpected magnet hints",async()=>{
 for(const bad of ["C:\\private.torrent","file:///c:/private.torrent","https://a:b@example.test/file.torrent","http://example.test/file.torrent#secret","https://example.test/file","magnet:?xt=urn:btih:invalid",magnet+"&xt=urn:btih:"+hash])assert.equal(sourceKind(bad),null);
 assert.equal(sourceKind(url),"remote");assert.equal(sourceKind(magnet),"magnet");
 const resolve=createTorrentSourceResolver({magnet:async()=>{throw Error("Should not fetch");}});
 for(const extra of ["&xs=https://example.test/file.torrent","&x.pe=127.0.0.1:1","&tr=file:///private","&tr=https://a:b@example.test/announce"])await assert.rejects(resolve(magnet+extra),/Unsupported|Invalid/);
});
test("magnet hash mismatch is rejected and supplied tracker data is not replaced by peer data",async()=>{
 const bytes=await metadata(),p=await (await import("parse-torrent")).default(bytes),tracker="https://example.test/announce?token=fixture";
 const resolve=createTorrentSourceResolver({magnet:async(source,opts)=>{assert.ok(source.includes(p.infoHash));assert.deepEqual(opts.trackers,[tracker]);return{torrentFileBase64:bytes.toString("base64")};}});
 const result=await resolve("magnet:?xt=urn:btih:"+p.infoHash+"&tr="+encodeURIComponent(tracker));
 const decoded=await (await import("parse-torrent")).default(result);assert.equal(decoded.infoHash,p.infoHash);assert.deepEqual(decoded.announce,[tracker]);
 const mismatch=createTorrentSourceResolver({magnet:async()=>({torrentFileBase64:bytes.toString("base64")})});await assert.rejects(mismatch(magnet),/hash mismatch/);
});
test("remote metadata blocks private addresses by default, trusted local policy can retrieve real bytes",async t=>{
 const bytes=await metadata(),server=http.createServer((req,res)=>{res.writeHead(200,{"content-length":bytes.length});res.end(bytes);});await new Promise(r=>server.listen(0,"127.0.0.1",r));t.after(()=>new Promise(r=>server.close(r)));
 const local="http://127.0.0.1:"+server.address().port+"/file.torrent";
 await assert.rejects(createTorrentSourceResolver()(local),/Private torrent/);
 assert.deepEqual(await createTorrentSourceResolver({allowPrivateRemote:true})(local),bytes);
});
test("owner network jobs deduplicate, cancel in-flight acquisition and reject stale job identity",async()=>{
 let aborted=false,calls=0;
 const owner=createTorrentControl({items:new Map()},{enableAdmission:true,resolveSource:(_,{signal})=>new Promise((_,reject)=>{calls++;signal.addEventListener("abort",()=>{aborted=true;reject(Error("cancelled"));},{once:true});})});
 try{
 const {epoch}=owner.handle({op:"torrent.info",args:{}}),job={epoch,jobId:randomUUID()},args={...job,source:url};
 assert.equal(owner.handle({op:"torrent.admission-source",args}).state,"pending");await new Promise(setImmediate);
 assert.equal(owner.handle({op:"torrent.admission-source",args}).state,"pending");assert.equal(calls,1);
 assert.throws(()=>owner.handle({op:"torrent.admission-source",args:{...args,source:url+"?x=2"}}),{code:"INVALID_REQUEST"});
 assert.equal(owner.handle({op:"torrent.admission-release",args:job}).released,true);await new Promise(setImmediate);assert.equal(aborted,true);
 assert.throws(()=>owner.handle({op:"torrent.admission-seal",args:job}),{code:"NOT_FOUND"});
 }finally{await owner.close();}
});
test("actual magnet metadata exchange via loopback tracker preserves hash and tracker", {timeout:20000},async t=>{
 const root=await temporary(t,"db-magnet-source-"),file=path.join(root,"fixture.bin");await fs.writeFile(file,Buffer.alloc(1024*1024,42));
 const {default:Server}=await import("bittorrent-tracker/server"),tracker=new Server({udp:false,ws:false,http:true,stats:false});
 await new Promise((resolve,reject)=>{tracker.once("error",reject);tracker.listen(0,"127.0.0.1",resolve);});
 const announce="http://127.0.0.1:"+tracker.http.address().port+"/announce";
 const {default:WebTorrent}=await import("webtorrent"),seeder=new WebTorrent({dht:false,tracker:true,lsd:false,utp:false,natUpnp:false,natPmp:false});
 try{
 const seed=await new Promise((resolve,reject)=>{seeder.once("error",reject);seeder.seed(file,{announce:[announce],private:true},resolve);});
 const source="magnet:?xt=urn:btih:"+seed.infoHash+"&tr="+encodeURIComponent(announce);
 const resolve=createTorrentSourceResolver({magnet:(source,opts)=>inspectTorrent(source,{...opts,timeoutMs:10000,clientFactory:WT=>new WT({dht:false,tracker:true,lsd:false,utp:false,natUpnp:false,natPmp:false})})});
 const start=performance.now(),bytes=await resolve(source),ms=performance.now()-start;
 const p=await (await import("parse-torrent")).default(bytes);assert.equal(p.infoHash,seed.infoHash);assert.deepEqual(p.announce,[announce]);assert.equal(p.length,1024*1024);
 t.diagnostic(JSON.stringify({magnetMetadataMs:ms,metadataBytes:bytes.length,hashMatched:true,trackerPreserved:true}));
 }finally{if(!seeder.destroyed)await new Promise(r=>seeder.destroy(r));await new Promise(r=>tracker.close(r));}
});
"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {DownloadManager}=require("./DownloadManager");
const {LiveStreamDownloader}=require("./LiveStreamDownloader");
const {DownloadsRepo}=require("../database/downloads-repo");
const master="https://live.example.org/master.m3u8";
const variant="https://live.example.org/720.m3u8";
const audio="https://live.example.org/audio.m3u8";
async function managerFor(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-live-selection-"));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 return new DownloadManager({
  settings:{defaultDownloadPath:root,autoStartDownloads:false,organizeByType:false,destinationRules:{}},
  tempPath:path.join(root,"temp"),
  engineFactory:()=>{throw Error("A paused validation fixture must not start an engine");}
 });
}
test("DownloadManager accepts only bounded public same-origin live rendition bindings and hides signed URLs",async t=>{
 const manager=await managerFor(t);
 const id=await manager.add({
  url:master,kind:"media",media:{title:"Live test",type:"video",audioOnly:false},playbackUrl:master,playbackRequired:true,
  playbackSite:"universal",playbackSourceType:"hls",liveRecordingSeconds:300,
  requirePlaybackAudio:true,liveVariantUrl:variant,liveAudioUrl:audio,
  headers:{},startImmediately:false
 });
 const item=manager.requireItem(id);
 assert.equal(item.liveRecordingSeconds,300);
 assert.equal(item.liveVariantUrl,variant);
 assert.equal(item.liveAudioUrl,audio);
 const publicItem=manager.publicItem(item);
 assert.equal(publicItem.liveVariantUrl,undefined);
 assert.equal(publicItem.liveAudioUrl,undefined);
 assert.equal(publicItem.playbackUrl,undefined);
});
test("DownloadManager rejects unbounded, cross-origin, and incomplete live rendition bindings",async t=>{
 const manager=await managerFor(t);
 const base={url:master,kind:"media",media:{title:"Live test",type:"video",audioOnly:false},playbackUrl:master,playbackRequired:true,playbackSite:"universal",playbackSourceType:"hls",liveRecordingSeconds:300,requirePlaybackAudio:true,headers:{},startImmediately:false};
 await assert.rejects(()=>manager.add({...base,liveVariantUrl:variant,liveRecordingSeconds:undefined}),/bounded public HLS manifest/);
 await assert.rejects(()=>manager.add({...base,liveVariantUrl:"https://example.org/720.m3u8"}),/bounded public HLS manifest/);
 await assert.rejects(()=>manager.add({...base,liveAudioUrl:audio}),/bounded public HLS manifest/);
 await assert.rejects(()=>manager.add({...base,liveVariantUrl:variant,playbackSite:"twitch"}),/bounded live recording/);
});
test("download database metadata never persists expiring live rendition URLs",async t=>{
 const {Database}=require("../database/database");
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-live-metadata-"));
 const db=new Database(root);
 t.after(async()=>{db.close();await fs.rm(root,{recursive:true,force:true});});
 await db.initialize();
 const repo=new DownloadsRepo(db);
 const item={id:"job",url:master,filename:"live.mp4",savePath:"C:/Downloads",status:"queued",headers:{},liveVariantUrl:variant,liveAudioUrl:audio,liveRecordingSeconds:300};
 const row=repo.normalize(item,{});
 const metadata=JSON.parse(row.metadata);
 assert.equal(metadata.liveVariantUrl,undefined);
 assert.equal(metadata.liveAudioUrl,undefined);
 assert.equal(metadata.liveRecordingSeconds,300);
});
test("LiveStreamDownloader validates and pins a preferred variant to the public manifest origin",()=>{
 const base={url:master,playbackSite:"universal",playbackSourceType:"hls",liveRecordingSeconds:300,headers:{},savePath:"."};
 const engine=new LiveStreamDownloader({...base,liveVariantUrl:variant,liveAudioUrl:audio});
 assert.equal(engine.preferredVariantUrl,variant);
 assert.equal(engine.preferredAudioUrl,audio);
 assert.throws(()=>new LiveStreamDownloader({...base,liveVariantUrl:"https://example.org/720.m3u8"}),/public manifest origin/);
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),fsSync=require("node:fs"),path=require("node:path"),os=require("node:os");
const {Readable}=require("node:stream"),{execFileSync}=require("node:child_process"),{createHash}=require("node:crypto");
const {matchManifest}=require("../src/main/media/MseManifestMatcher");
const {PlaybackDownloadRouter}=require("../src/main/media/PlaybackDownloadRouter");
const {DownloadManager}=require("../src/main/engine/DownloadManager");
const {LiveStreamDownloader}=require("../src/main/engine/LiveStreamDownloader");
const root=path.resolve(__dirname,"..");
const binPath=path.join(root,"bin");
const tool=name=>path.join(binPath,name+(process.platform==="win32"?".exe":""));
const origin="https://live.example.org",manifestUrl=origin+"/index.m3u8";
const sha=file=>createHash("sha256").update(fsSync.readFileSync(file)).digest("hex");
function response(body,mime,url){
 const bytes=Buffer.isBuffer(body)?body:Buffer.from(body);
 const stream=Readable.from([bytes]);stream.statusCode=200;stream.headers={"content-type":mime,"content-length":String(bytes.length)};
 return {response:stream,url};
}
test("MSE-attributed live HLS selection records through DownloadManager and publishes verified A/V output",async t=>{
 assert.ok(fsSync.existsSync(tool("ffmpeg"))&&fsSync.existsSync(tool("ffprobe")));
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-mse-live-"));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 execFileSync(tool("ffmpeg"),[
  "-hide_banner","-loglevel","error","-y",
  "-f","lavfi","-i","testsrc2=size=160x96:rate=10",
  "-f","lavfi","-i","sine=frequency=440:sample_rate=48000",
  "-t","82","-c:v","libx264","-g","20","-sc_threshold","0","-c:a","aac",
  "-f","hls","-hls_time","2","-hls_list_size","0","-hls_segment_filename",path.join(dir,"s%d.ts"),
  path.join(dir,"fixture.m3u8")
 ],{windowsHide:true});
 const files=await fs.readdir(dir),segments=new Map();
 for(const name of files.filter(x=>/^s\d+\.ts$/.test(x)))segments.set("/"+name,await fs.readFile(path.join(dir,name)));
 assert.ok(segments.size>=35,"the fixture needs enough segments for a 60-second capture");
 let currentEnd=2;
 const request=async(url,options)=>{
  assert.equal(options.networkPolicy,"universal-public");
  assert.equal(options.sameOriginOnly,true);
  const pathname=new URL(url).pathname;
  if(pathname==="/index.m3u8"){
   const end=currentEnd;currentEnd=Math.min(currentEnd+1,segments.size-1);
   const body=["#EXTM3U","#EXT-X-VERSION:3","#EXT-X-TARGETDURATION:2","#EXT-X-MEDIA-SEQUENCE:0",
    ...Array.from({length:end+1},(_,i)=>"#EXTINF:2.0,\ns"+i+".ts"),""].join("\n");
   return response(body,"application/vnd.apple.mpegurl",url);
  }
  const bytes=segments.get(pathname);
  if(!bytes)throw Error("Unexpected fixture resource: "+pathname);
  return response(bytes,"video/mp2t",url);
 };
 const evidence={candidates:[{url:manifestUrl,type:"hls"}],tracks:[{kind:"video",urls:[origin+"/s1.ts",origin+"/s2.ts"],unattributed:0}]};
 const selection=await matchManifest("https://tango.me/authorized-test-stream",evidence,{
  liveRecordingSeconds:60,
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("VOD parser correctly rejects a live playlist");}}),
  makeLiveEngine:(candidate,seconds)=>new LiveStreamDownloader({url:candidate.url,playbackSite:"universal",playbackSourceType:"hls",liveRecordingSeconds:seconds,headers:{},savePath:dir,timeout:4500,binPath},{request,pollDelay:async()=>{}})
 });
 assert.equal(selection.liveRecordingSeconds,60);
 assert.equal(selection.url,manifestUrl);
 assert.equal(selection.liveVariantUrl,undefined);
 const manager=new DownloadManager({
  settings:{defaultDownloadPath:dir,maxConcurrentDownloads:1,requestTimeoutSeconds:20,maxConnectionsPerDownload:1,organizeByType:false,destinationRules:{}},
  tempPath:path.join(dir,"work"),
  engineFactory:(item,options)=>new LiveStreamDownloader({...options,binPath},{request,pollDelay:async()=>{}})
 });
 try{
  const id=await new PlaybackDownloadRouter().enqueue(selection,{startImmediately:true,savePath:dir,page:"https://tango.me/authorized-test-stream"},manager);
  const deadline=Date.now()+60000;
  while(Date.now()<deadline){
   const item=manager.requireItem(id);
   if(item.status==="failed")throw Error(item.error||"MSE live recording failed");
   if(item.status==="completed"){
    const output=item.filePath||path.join(item.savePath,item.filename);
    const probe=JSON.parse(execFileSync(tool("ffprobe"),["-v","error","-show_entries","format=duration:stream=codec_type,codec_name,start_time,duration","-of","json",output],{encoding:"utf8",windowsHide:true}));
    execFileSync(tool("ffmpeg"),["-v","error","-xerror","-i",output,"-f","null","-"],{windowsHide:true});
    assert.ok(Number(probe.format.duration)>=59&&Number(probe.format.duration)<=61);
    assert.deepEqual(new Set(probe.streams.map(x=>x.codec_type)),new Set(["video","audio"]));
    assert.equal(item.status,"completed");
    assert.ok(fsSync.statSync(output).size>10000);
    assert.equal(sha(output).length,64);
    return;
   }
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw Error("MSE live recording exceeded its 60-second test deadline");
 }finally{await manager.shutdown();}
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {publicMediaSite,redditVideoPost}=require("../src/extension/site-downloads");
const {MediaDetector}=require("../src/main/media/MediaDetector");
const {PublicMediaProvider}=require("../src/main/media/PublicMediaProvider");
const {PeerTubeProvider}=require("../src/main/media/PeerTubeProvider");
const {Readable}=require("node:stream");
const routes=[["https://vimeo.com/1235251718","vimeo"],["https://vimeo.com/103976317?ref=watch_history#t=4","vimeo"],["https://player.vimeo.com/video/103976317","vimeo"],["https://www.reddit.com/r/test/comments/abc123/title/","reddit"],["https://www.twitch.tv/streamer","twitch"],["https://www.twitch.tv/videos/123","twitch"],["https://clips.twitch.tv/ClipName","twitch"],["https://kick.com/streamer","kick"],["https://kick.com/video/123abc","kick"],["https://www.bigo.tv/en/room_123","bigo"],["https://www.bigo.tv/123456789","bigo"],["https://rumble.com/v123abc-example.html","rumble"],["https://rumble.com/embed/v123abc/","rumble"],["https://streamable.com/ab123","streamable"],["https://www.dailymotion.com/video/x123","dailymotion"],["https://artist.bandcamp.com/track/song","bandcamp"],["https://soundcloud.com/artist/song","soundcloud"]];
test("new platform routes are specific and fail closed for unrelated domains or account pages",()=>{for(const [url,site] of routes)assert.equal(publicMediaSite(url),site,url);for(const url of ["http://vimeo.com/123","https://vimeo.com.evil.example/123","https://vimeo.com/settings","https://www.reddit.com/r/test/","https://twitch.tv/directory","https://user@kick.com/name","https://kick.com:123/name","https://localhost/video/123","https://www.bigo.tv/login","https://www.bigo.tv/en","https://bigo.tv.evil.example/123","https://rumble.com/c/channel","https://streamable.com/pricing","https://tango.me/stream"])assert.equal(publicMediaSite(url),null,url)});
test("new provider routes use existing wrapper and real returned format IDs, not fabricated qualities",async()=>{const calls=[];const d=new MediaDetector({wrapper:{async getFormats(url){calls.push(url);return {title:"Fixture",extractor:publicMediaSite(url),formats:[{formatId:"720",height:720,group:"video",hasVideo:true,hasAudio:true,ext:"mp4",quality:"720p"}]}},async availability(){return{ytdlp:true,ffmpeg:true}}}});for(const [url] of routes){const result=await d.getFormats(url);assert.equal(result.formats[0].height,720);assert.equal(d.selection({analysisId:result.analysisId,formatId:"720"}).url,url);assert.throws(()=>d.selection({analysisId:result.analysisId,formatId:"bogus"}),/available/)}assert.equal(calls.length,routes.length)});
test("provider rejects wrong extractor and empty non-DRM format list",async()=>{for(const result of [{extractor:"Generic",formats:[{}]},{extractor:"Vimeo",formats:[]}]){const p=new PublicMediaProvider({getFormats:async()=>result,availability:async()=>({})});await assert.rejects(p.getFormats(routes[0][0]),/different source|non-DRM/)}});
test("Reddit selected player follows its actual card, rejects mismatched or foreign post",()=>{const page="https://www.reddit.com/r/test/",card={localName:"shreddit-post",getAttribute:k=>({permalink:"/r/test/comments/abc123/title/",id:"t3_abc123"}[k])};const video={parentElement:null,getRootNode:()=>({host:card})};assert.equal(redditVideoPost(video,page),"https://www.reddit.com/r/test/comments/abc123/title/");assert.equal(redditVideoPost(video,"https://www.reddit.com/r/test/comments/other/title/"),null);card.getAttribute=k=>({permalink:"/r/test/comments/abc123/title/",id:"t3_other"}[k]);assert.equal(redditVideoPost(video,page),null)});
test("PeerTube accepts explicitly offered same-host HLS-file downloads, not playlist or foreign resources",async()=>{const uuid="bf1f3fb5-b119-4f9f-9930-8e20e892b898",origin="https://video.example.com",url=origin+"/download/streaming-playlists/hls/"+uuid+"-720-fragmented.mp4",file={resolution:{id:720},fileDownloadUrl:url,size:123456,hasAudio:true,hasVideo:true};const data={uuid,name:"Fixture",downloadEnabled:true,privacy:{id:1},isLive:false,files:[],streamingPlaylists:[{files:[file,{...file,fileDownloadUrl:url.replace("video.example.com","other.example.com")},{...file,fileDownloadUrl:url.replace("-720-","-1080-")}]}]};const p=new PeerTubeProvider({requestImpl:async()=>({response:Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),{statusCode:200,headers:{}})})});const {result}=await p.getFormats(origin+"/w/"+uuid);assert.equal(result.formats.length,1);assert.equal(result.formats[0].transfer.url,url)});

test("public provider reports access refusal, unavailable live and protected media without mislabeling generic failures",async()=>{
 for(const [url,message,code] of [
  ["https://rumble.com/v123abc-example.html","ERROR: HTTP Error 403: Forbidden","PROVIDER_ACCESS_REQUIRED"],
  ["https://www.bigo.tv/123456789","ERROR: The channel is not currently live","PROVIDER_LIVE_UNAVAILABLE"],
  ["https://vimeo.com/123","ERROR: This format is DRM protected","PROVIDER_DRM_PROTECTED"],
  ["https://vimeo.com/123","HTTP Error 401: Unauthorized","PROVIDER_ACCESS_REQUIRED"]
 ]){
  const original=new Error(message);
  const p=new PublicMediaProvider({getFormats:async()=>{throw original},availability:async()=>({})});
  await assert.rejects(p.getFormats(url),e=>e.code===code&&e.cause===original);
  const controller=new AbortController();controller.abort();
  await assert.rejects(p.getFormats(url,{signal:controller.signal}),e=>e===original);
 }
 const original=new Error("Unexpected parser exception");
 const p=new PublicMediaProvider({getFormats:async()=>{throw original},availability:async()=>({})});
 await assert.rejects(p.getFormats("https://rumble.com/v123abc-example.html"),e=>e===original);
});
test("Vimeo verifies offered formats before analysis, without changing live or social extractor policy",async()=>{
 const {YtDlpWrapper}=require("../src/main/media/YtDlpWrapper");
 const wrapper=new YtDlpWrapper();
 let args;
 wrapper.run=async a=>{args=a;return JSON.stringify({formats:[]})};
 await wrapper.getInfo("https://vimeo.com/123456");
 assert.ok(args.includes("--check-all-formats"));
 assert.ok(args.includes("--skip-download"));
 assert.ok(!args.includes("--allow-unplayable-formats"));
 assert.equal(args.at(-1),"https://player.vimeo.com/video/123456");
 for(const url of ["https://www.bigo.tv/123456789","https://rumble.com/v123abc-example.html","https://www.tiktok.com/@creator/video/1234567890123456789"]){
  await wrapper.getInfo(url);assert.ok(!args.includes("--check-all-formats"));
 }
});

test("Vimeo VOD can use four fragment workers without changing live recording or exact quality selection",async t=>{
 const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
 const {YtDlpWrapper}=require("../src/main/media/YtDlpWrapper");
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"db-vimeo-args-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const wrapper=new YtDlpWrapper({binPath:dir});wrapper.availability=async()=>({ffmpeg:true,ytdlp:true});
 let args;wrapper.run=async a=>{args=a;return ""};
 const base={url:"https://vimeo.com/123456",formatId:"hls-360",mergeAudio:true,outputTemplate:path.join(dir,"video.%(ext)s")};
 await wrapper.download(base);assert.equal(args[args.indexOf("--concurrent-fragments")+1],"4");assert.equal(args[args.indexOf("-f")+1],"hls-360+bestaudio");assert.ok(args.includes("--abort-on-unavailable-fragments"));
 await wrapper.download({...base,live:true});assert.ok(!args.includes("--concurrent-fragments"));
 await wrapper.download({...base,url:"https://rumble.com/v123abc-example.html"});assert.ok(!args.includes("--concurrent-fragments"));
});

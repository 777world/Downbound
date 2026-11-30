"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const fs=require("node:fs/promises"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {temporary}=require("../../../tests/helpers");
const {redditManifestIdentity,classifyLink}=require("../../shared/link-intake.mjs");
const {validatePublicUrl}=require("../engine/public-transfer-policy");
const {RedditManifestProvider}=require("./RedditManifestProvider");
const {MediaDetector}=require("./MediaDetector");
const {PlaybackDownloadRouter}=require("./PlaybackDownloadRouter");
const {AdaptivePlaybackDownloader}=require("../engine/AdaptivePlaybackDownloader");
const url="https://v.redd.it/fixture123/DASHPlaylist.mpd",policy="reddit-public:fixture123";
const base="https://v.redd.it/fixture123/";
const dash=(video="DASH_360.mp4",audio="DASH_audio.mp4")=>'<MPD type="static" mediaPresentationDuration="PT1S"><Period><AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="v" width="160" height="96"><BaseURL>'+video+'</BaseURL></Representation></AdaptationSet><AdaptationSet contentType="audio" mimeType="audio/mp4"><Representation id="a"><BaseURL>'+audio+'</BaseURL></Representation></AdaptationSet></Period></MPD>';
function reply(body,url,status=200){const buf=Buffer.from(body),response=Readable.from([buf]);Object.assign(response,{statusCode:status,headers:{"content-length":String(buf.length)}});return{response,url}}
test("Reddit manifest intake accepts only explicit public CDN manifest URLs and pins the media ID",()=>{
 assert.equal(classifyLink(url).kind,"media");
 assert.equal(redditManifestIdentity(url).policy,policy);
 assert.equal(redditManifestIdentity(base+"HLSPlaylist.m3u8").sourceType,"hls");
 for(const bad of [url.replace("https:","http:"),url.replace("v.redd.it","v.redd.it.evil.example"),url.replace("v.redd.it","user@v.redd.it"),url.replace("v.redd.it","v.redd.it:8443"),base+"DASH_360.mp4",url+"#x","https://www.reddit.com/r/test/comments/abc/"])assert.equal(redditManifestIdentity(bad),null);
 assert.equal(validatePublicUrl(base+"DASH_audio.mp4",policy),base+"DASH_audio.mp4");
 for(const bad of [base.replace("fixture123","other123")+"DASH_audio.mp4","https://localhost/fixture123/a.mp4","https://evil.example/fixture123/a.mp4",base+"%2Fother/a.mp4"])assert.throws(()=>validatePublicUrl(bad,policy));
});
test("Reddit rejects protected, live, cross-ID and oversized manifests before queueing",async()=>{
 for(const [body,pattern] of [[dash("../other123/DASH_360.mp4"),/outside/],[dash("https://evil.example/video.mp4"),/outside/],[dash().replace("<AdaptationSet","<ContentProtection/><AdaptationSet"),/Protected/],[dash().replace('type="static"','type="dynamic"'),/Live DASH/]]){
  const provider=new RedditManifestProvider({requestImpl:async()=>reply(body,url)});
  await assert.rejects(provider.getFormats(url),pattern);
 }
 const provider=new RedditManifestProvider({requestImpl:async()=>reply(Buffer.alloc(4*1024*1024+1),url)});
 await assert.rejects(provider.getFormats(url),/size limit/);
});
test("Reddit explicit DASH analyzes and transfers real paired video/audio bytes through native assembly",async t=>{
 const folder=await temporary(t),binPath=path.resolve("bin"),suffix=process.platform==="win32"?".exe":"";
 const ffmpeg=path.join(binPath,"ffmpeg"+suffix),ffprobe=path.join(binPath,"ffprobe"+suffix);
 const video=path.join(folder,"video.mp4"),audio=path.join(folder,"audio.mp4");
 execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","testsrc2=size=160x96:rate=15","-t","1","-c:v","libx264",video]);
 execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440","-t","1","-c:a","aac",audio]);
 const routes=new Map([[url,Buffer.from(dash())],[base+"DASH_360.mp4",await fs.readFile(video)],[base+"DASH_audio.mp4",await fs.readFile(audio)]]);
 const seen=[];
 const requestImpl=async(raw,opts)=>{assert.equal(opts.networkPolicy,policy);assert.equal(opts.sameOriginOnly,true);assert.equal(validatePublicUrl(raw,policy),raw);assert.ok(!opts.headers.Cookie);seen.push(raw);return reply(routes.get(raw)||"",raw,routes.has(raw)?200:404)};
 const detector=new MediaDetector({wrapper:{},binPath});
 detector.providers.byId.get("reddit").request=requestImpl;
 const analysis=await detector.getFormats(url);
 assert.equal(analysis.extractor,"Reddit");assert.equal(analysis.formats[0].height,96);assert.equal(analysis.formats[0].hasAudio,true);assert.equal(JSON.stringify(analysis.formats).includes(base),false);
 const selection=detector.selection({analysisId:analysis.analysisId,formatId:"reddit-native-original"});
 let input;
 await new PlaybackDownloadRouter().enqueue(selection.playback,{savePath:folder},{addDownload:async data=>{input=data;return "job"}});
 const engine=new AdaptivePlaybackDownloader({...input,url:input.playbackUrl,binPath,tempPath:path.join(folder,"work"),connections:64},{request:requestImpl});
 assert.equal(engine.connections,2);
 assert.throws(()=>new AdaptivePlaybackDownloader({...input,url:input.playbackUrl,headers:{Cookie:"not-public"},binPath}),/unsupported request header/);
 let failure;engine.on("error",(_,err)=>failure=err);await engine.start();if(failure)throw failure;
 assert.equal(engine.status,"completed");
 const output=path.join(folder,engine.filename);
 const info=JSON.parse(execFileSync(ffprobe,["-v","error","-show_entries","stream=codec_type","-of","json",output],{encoding:"utf8"}));
 assert.deepEqual(info.streams.map(s=>s.codec_type).sort(),["audio","video"]);
 assert.deepEqual(new Set(seen),new Set(routes.keys()));
});
test("Reddit public HLS accepts scoped original VOD and refuses an external variant",async()=>{
 const hls=base+"HLSPlaylist.m3u8";
 const provider=new RedditManifestProvider({requestImpl:async()=>reply("#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nsegment.ts\n#EXT-X-ENDLIST\n",hls)});
 const {result}=await provider.getFormats(hls);assert.equal(result.duration,2);assert.equal(result.formats[0].protocol,"hls");
 provider.request=async()=>reply("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360\nhttps://evil.example/playlist.m3u8\n",hls);
 await assert.rejects(provider.getFormats(hls),/outside/);
});

test("opt-in Reddit SegmentBase complete files support current and legacy MP4 paths without broadening other providers",()=>{
 const {parseDashMpd}=require("../engine/adaptive-manifest");
 for(const [video,audio] of [["DASH_720.mp4","DASH_audio.mp4"],["DASH_720","audio"]]){
  const body=dash(video,audio).replaceAll("</BaseURL>","</BaseURL><SegmentBase indexRange=\"915-1078\"><Initialization range=\"0-914\"/></SegmentBase>");
  assert.throws(()=>parseDashMpd(body,url),/unsupported segment/);
  const parsed=parseDashMpd(body,url,{allowFullSegmentBase:true});
  assert.equal(parsed.video.fullFile,true);
  assert.equal(parsed.video.segments[0].url,base+video);
  assert.equal(parsed.video.segments[0].range,null);
  assert.equal(parsed.audio.segments[0].url,base+audio);
  assert.throws(()=>parseDashMpd(body.replace('range="0-914"','sourceURL="different.mp4" range="0-914"'),url,{allowFullSegmentBase:true}),/unsupported segment/);
  assert.throws(()=>parseDashMpd(body.replace('indexRange="915-1078"','indexRange="invalid"'),url,{allowFullSegmentBase:true}),/invalid byte range/);
 }
});

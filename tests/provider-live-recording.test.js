"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {MediaDetector}=require("../src/main/media/MediaDetector"),{YtDlpWrapper}=require("../src/main/media/YtDlpWrapper"),{MediaEngine}=require("../src/main/media/MediaEngine");
const {publicMediaSite}=require("../src/extension/site-downloads");
const urls=["https://www.twitch.tv/streamer","https://kick.com/streamer","https://www.bigo.tv/12345"];
const combined={formatId:"160p",group:"video",hasVideo:true,hasAudio:true,height:160,ext:"mp4",protocol:"m3u8_native",mergeAudio:false};
test("public live provider marks only combined HLS formats and requires explicit bounded selection",async t=>{
 const detector=new MediaDetector({wrapper:{async getFormats(url){return{title:"Live",extractor:publicMediaSite(url),live:true,duration:null,formats:[combined,{...combined,formatId:"audio",group:"audio",hasVideo:false},{...combined,formatId:"video",hasAudio:false,mergeAudio:true},{...combined,formatId:"unsupported",protocol:"rtmp"}]}},availability:async()=>({ytdlp:true,ffmpeg:true})}});
 t.after(()=>detector.captures.close());
 for(const url of urls){const r=await detector.getFormats(url);assert.deepEqual(r.formats.map(f=>f.formatId),["160p"]);assert.equal(r.formats[0].liveRecording,true);assert.equal(r.formats[0].providerLiveRecording,true);
 for(const duration of [undefined,0,20,61,3601,"60"])assert.throws(()=>detector.selection({analysisId:r.analysisId,formatId:"160p",liveRecordingSeconds:duration}),/recording duration/);
 const selected=detector.selection({analysisId:r.analysisId,formatId:"160p",liveRecordingSeconds:60});assert.equal(selected.media.recordingSeconds,60);assert.equal(selected.media.live,true);assert.equal(selected.url,url);assert.equal(selected.playback,undefined);
 assert.throws(()=>detector.selection({analysisId:r.analysisId,formatId:"160p",liveRecordingSeconds:60,segment:{start:0,end:10}}),/recording duration/);
 }
});
test("provider recording uses bounded external downloader and cannot apply to VOD, foreign URLs, or unsupported choices",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"db-recording-args-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const wrapper=new YtDlpWrapper({binPath:dir});wrapper.availability=async()=>({ffmpeg:true,ytdlp:true});
 let call;wrapper.run=async(args,options)=>{call={args,options};return ""};
 const input={url:urls[0],formatId:"160p",formatHeight:160,live:true,recordingSeconds:60,mergeAudio:false,audioOnly:false,outputTemplate:path.join(dir,"recording.%(ext)s")};
 await wrapper.download(input);const {args,options}=call;const after=flag=>args[args.indexOf(flag)+1];assert.equal(after("--downloader"),"ffmpeg");assert.equal(after("--downloader-args"),"ffmpeg_o:-t 60");assert.equal(after("--match-filter"),"is_live");assert.ok(args.includes("--no-continue"));assert.ok(!args.includes("--continue"));assert.ok(!args.includes("--check-formats"));assert.equal(options.timeoutMs,150000);assert.equal(after("-f"),"160p");
 for(const invalid of [{recordingSeconds:20},{url:"https://example.com/video"},{live:false},{mergeAudio:true},{audioOnly:true},{segment:{start:0,end:5}},{audioFormatId:"audio"}])await assert.rejects(wrapper.download({...input,...invalid}),/Invalid bounded provider recording/);
 wrapper.availability=async()=>({ffmpeg:false,ytdlp:true});await assert.rejects(wrapper.download(input),/FFmpeg is required/);
});
test("provider recording publication verifies both streams and rejects over-duration output",async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"db-recording-publish-"));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
 for(const [n,verified,status] of [[1,{duration:60.02,hasVideo:true,hasAudio:true},"completed"],[2,{duration:63,hasVideo:true,hasAudio:true},"failed"],[3,{duration:60,hasVideo:true,hasAudio:false},"failed"]]){
 const savePath=path.join(root,"save"+n),tempPath=path.join(root,"temp"+n);let input,checks;
 const wrapper={binPath:root,async download(options){input=options;const file=options.outputTemplate.replace("%(ext)s","mp4");await fs.writeFile(file,"fixture output");options.onFile(file)}};
 const engine=new MediaEngine({id:"record"+n,url:urls[0],savePath,tempPath,timeout:30000,media:{type:"video",title:"Recording",formatId:"160p",live:true,recordingSeconds:60,mergeAudio:false,audioOnly:false}},wrapper,{validateOutput:async(file,options)=>{checks=options;return verified}});
 engine.on("error",()=>{});await engine.start();assert.equal(engine.status,status);assert.equal(input.recordingSeconds,60);assert.equal(checks.requireVideoAudio,true);if(status==="completed")assert.ok((await fs.stat(path.join(savePath,engine.filename))).size>0);else assert.deepEqual(await fs.readdir(savePath),[]);
 }
});

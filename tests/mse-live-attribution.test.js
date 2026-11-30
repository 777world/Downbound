"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {matchManifest,normalizeEvidence,trackMatches}=require("../src/main/media/MseManifestMatcher");
const {chooseVariant}=require("../src/main/engine/LiveStreamDownloader");
const origin="https://live.example.org";
const master=origin+"/master.m3u8";
const video=origin+"/720.m3u8";
const variant=video;
const audio=origin+"/audio.m3u8";
const videoSegments=[origin+"/v101.ts",origin+"/v102.ts",origin+"/v103.ts"];
const audioSegments=[origin+"/a201.ts",origin+"/a202.ts",origin+"/a203.ts"];
const variant2=origin+"/360.m3u8";
const video2Segments=[origin+"/low101.ts",origin+"/low102.ts",origin+"/low103.ts"];
const hash=value=>createHash("sha256").update(value).digest("hex");
const media=urls=>({kind:"media",ended:false,segments:urls.map(url=>({url}))});
const masterSnapshot={kind:"master",options:[{url:variant,audioUrl:audio,height:720},{url:variant2,audioUrl:origin+"/low-audio.m3u8",height:360}]};
const evidence={
 candidates:[{url:master,type:"hls"}],
 tracks:[
  {kind:"video",urls:videoSegments,unattributed:0},
  {kind:"audio",urls:audioSegments,unattributed:0}
 ]
};
function makeLiveEngine(){
 return {
  controller:new AbortController(),
  async readSnapshot(url){
   if(url===master)return masterSnapshot;
   if(url===video)return media(videoSegments);
   if(url===audio)return media(audioSegments);
   if(url===variant2)return media(video2Segments);
   if(url===origin+"/low-audio.m3u8")return media([origin+"/la1.ts",origin+"/la2.ts",origin+"/la3.ts"]);
   throw Error("Unexpected fixture URL");
  }
 };
}
test("MSE evidence normalizes only complete, public, attributable HLS/DASH player tracks",()=>{
 const normalized=normalizeEvidence(evidence);
 assert.equal(normalized.candidates[0].url,master);
 assert.equal(normalized.tracks.length,2);
 assert.throws(()=>normalizeEvidence({...evidence,tracks:[{kind:"video",urls:[videoSegments[0]],unattributed:1}]}),/provenance/);
 assert.throws(()=>normalizeEvidence({...evidence,tracks:[{kind:"video",urls:["https://127.0.0.1/private.m3u8"],unattributed:0}]}));
});
test("MSE live-HLS matcher selects the exact active rendition and its matching audio group",async()=>{
 const selected=await matchManifest("https://tango.me/Quiet_storm",evidence,{
  liveRecordingSeconds:300,
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("Live playlist is not VOD");}}),
  makeLiveEngine
 });
 assert.equal(selected.url,master);
 assert.equal(selected.postUrl,master);
 assert.equal(selected.site,"universal");
 assert.equal(selected.sourceType,"hls");
 assert.equal(selected.liveRecordingSeconds,300);
 assert.equal(selected.liveVariantUrl,video);
 assert.equal(selected.liveAudioUrl,audio);
 assert.equal(selected.requirePlaybackAudio,true);
 assert.equal(selected.expectedPlanHash,undefined);
});
test("MSE live-HLS matcher rejects a mismatched rendition instead of silently choosing the first quality",async()=>{
 const bad={...evidence,tracks:[
  {kind:"video",urls:video2Segments,unattributed:0},
  {kind:"audio",urls:audioSegments,unattributed:0}
 ]};
 await assert.rejects(()=>matchManifest("https://tango.me/Quiet_storm",bad,{
  liveRecordingSeconds:60,
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("live");}}),
  makeLiveEngine
 }),/No unique, complete public live HLS rendition/);
});
test("MSE live-HLS matcher rejects ambiguous matching master renditions",async()=>{
 const both={...evidence,tracks:[
  {kind:"video",urls:[...videoSegments,...video2Segments],unattributed:0},
  {kind:"audio",urls:[...audioSegments,origin+"/la1.ts",origin+"/la2.ts",origin+"/la3.ts"],unattributed:0}
 ]};
 await assert.rejects(()=>matchManifest("https://tango.me/Quiet_storm",both,{
  liveRecordingSeconds:60,
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("live");}}),
  makeLiveEngine
 }),/No unique, complete public live HLS rendition/);
});
test("MSE live-HLS matcher supports a single multiplexed video track only when its exact segments match",async()=>{
 const single={candidates:[{url:video,type:"hls"}],tracks:[{kind:"video",urls:videoSegments,unattributed:0}]};
 const selected=await matchManifest("https://tango.me/Quiet_storm",single,{
  liveRecordingSeconds:900,
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("live");}}),
  makeLiveEngine:()=>({controller:new AbortController(),async readSnapshot(url){assert.equal(url,video);return media(videoSegments);}})
 });
 assert.equal(selected.liveRecordingSeconds,900);
 assert.equal(selected.url,video);
 assert.equal(selected.liveVariantUrl,undefined);
 assert.equal(selected.liveAudioUrl,undefined);
});
test("MSE live-HLS matcher refuses ended playlists and requires a separate audio track when master declares one",async()=>{
 const ended=()=>({controller:new AbortController(),async readSnapshot(url){if(url===master)return masterSnapshot;if(url===video)return {...media(videoSegments),ended:true};if(url===audio)return media(audioSegments);throw Error("unknown");}});
 await assert.rejects(()=>matchManifest("https://tango.me/Quiet_storm",evidence,{
  liveRecordingSeconds:60,
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("live");}}),
  makeLiveEngine:ended
 }),/No unique, complete public live HLS rendition/);
 const noAudioEvidence={...evidence,tracks:[evidence.tracks[0]]};
 await assert.rejects(()=>matchManifest("https://tango.me/Quiet_storm",noAudioEvidence,{
  liveRecordingSeconds:60,
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("live");}}),
  makeLiveEngine
 }),/No unique, complete public live HLS rendition/);
});
test("MSE live-HLS matcher requires an explicit bounded duration and never routes DASH to the live HLS engine",async()=>{
 await assert.rejects(()=>matchManifest("https://tango.me/Quiet_storm",evidence,{
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("live");}}),
  makeLiveEngine
 }),/No unique complete public manifest/);
 const dash={...evidence,candidates:[{url:master,type:"dash"}]};
 await assert.rejects(()=>matchManifest("https://tango.me/Quiet_storm",dash,{
  liveRecordingSeconds:300,
  makeEngine:()=>({controller:new AbortController(),async resolvePlan(){throw Error("live");}}),
  makeLiveEngine
 }),/No unique, complete public live HLS rendition/);
});
test("live recorder chooses only the exact browser-attributed rendition/audio pair",()=>{
 const options=[{url:video,audioUrl:audio},{url:variant2,audioUrl:origin+"/low-audio.m3u8"}];
 assert.equal(chooseVariant(options,[],variant2,origin+"/low-audio.m3u8"),options[1]);
 assert.equal(chooseVariant(options,[],variant2,audio),null);
 const saved=[{variant:hash(variant2)},{variant:hash(origin+"/low-audio.m3u8")}];
 assert.equal(chooseVariant(options,saved,video,audio),options[1]);
});
test("live recorder rejects cross-origin preferred rendition and audio URLs",()=>{
 const base={url:master,playbackSite:"universal",playbackSourceType:"hls",liveRecordingSeconds:300,headers:{},savePath:"."};
 assert.throws(()=>new (require("../src/main/engine/LiveStreamDownloader").LiveStreamDownloader)({...base,liveVariantUrl:"https://example.org/720.m3u8"}),/public manifest origin/);
 assert.throws(()=>new (require("../src/main/engine/LiveStreamDownloader").LiveStreamDownloader)({...base,liveAudioUrl:audio}),/public manifest origin/);
});

"use strict";
const {createHash}=require("node:crypto");
const {AdaptivePlaybackDownloader}=require("../engine/AdaptivePlaybackDownloader");
const {LiveStreamDownloader}=require("../engine/LiveStreamDownloader");
const {validatePublicUrl}=require("../engine/public-transfer-policy");
const {UniversalMediaProvider}=require("./UniversalMediaProvider");
const POLICY="universal-public";
const LIVE_DURATIONS=[60,300,900,1800,3600];
function normalizeEvidence(raw){
 if(!raw||!Array.isArray(raw.candidates)||!Array.isArray(raw.tracks)||raw.candidates.length<1||raw.candidates.length>4||raw.tracks.length<1||raw.tracks.length>2)throw Error("Invalid or incomplete player evidence.");
 const valid=url=>{if(typeof url!=="string"||url.length>4096)throw Error("Invalid player resource.");return validatePublicUrl(url,POLICY)};
 const candidates=raw.candidates.map(c=>{if(!c||!["hls","dash"].includes(c.type))throw Error("Invalid manifest type.");return {url:valid(c.url),type:c.type}});
 if(new Set(candidates.map(c=>c.url)).size!==candidates.length)throw Error("Duplicate manifest candidates.");
 const tracks=raw.tracks.map(t=>{if(!t||!["video","audio"].includes(t.kind)||!Array.isArray(t.urls)||t.urls.length<1||t.urls.length>32||t.unattributed!==0)throw Error("Incomplete track provenance.");return {kind:t.kind,urls:[...new Set(t.urls.map(valid))],unattributed:0}});
 if(!tracks.some(t=>t.kind==="video")||new Set(tracks.map(t=>t.kind)).size!==tracks.length)throw Error("Ambiguous track provenance.");
 return {candidates,tracks};
}
function planMatches(plan,tracks){
 if(!plan?.resources?.length||plan.resources.some(r=>r.range))return false;
 if(Boolean(plan.separateAudio)!==tracks.some(t=>t.kind==="audio"))return false;
 return tracks.every(t=>{const entries=plan.resources.filter(r=>r.track===t.kind),urls=new Set(entries.map(r=>r.url));return t.urls.every(u=>urls.has(u))&&t.urls.some(u=>entries.some(r=>!r.init&&r.url===u))&&!t.urls.some(u=>plan.resources.some(r=>r.track!==t.kind&&r.url===u));});
}
function trackMatches(snapshot,track){
 if(!snapshot||snapshot.kind!=="media"||snapshot.ended||!Array.isArray(snapshot.segments)||snapshot.segments.length<2)return false;
 const available=new Set(snapshot.segments.map(s=>s.url));
 const matches=track.urls.filter(url=>available.has(url)).length;
 return matches>=Math.min(2,snapshot.segments.length);
}
function liveTracksMatch(snapshots,tracks){
 const video=tracks.find(t=>t.kind==="video"),audio=tracks.find(t=>t.kind==="audio");
 if(!video)return false;
 if(snapshots.length===1)return !audio&&trackMatches(snapshots[0],video);
 if(snapshots.length===2&&audio)return trackMatches(snapshots[0],video)&&trackMatches(snapshots[1],audio);
 return false;
}
async function matchLiveCandidate(page,candidate,tracks,{liveRecordingSeconds,makeLiveEngine,signal}){
 if(candidate.type!=="hls")return null;
 const engine=makeLiveEngine(candidate,liveRecordingSeconds);
 const abort=()=>engine.controller?.abort(signal.reason);
 if(signal.aborted)return null;
 signal.addEventListener("abort",abort,{once:true});
 try{
  const first=await engine.readSnapshot(candidate.url);
  if(first.kind==="media"){
   if(!liveTracksMatch([first],tracks))return null;
   return {url:candidate.url,postUrl:candidate.url,site:"universal",sourceType:"hls",filename:"Website-live.mp4",headers:{},liveRecordingSeconds,requirePlaybackAudio:true};
  }
  if(first.kind!=="master"||!first.options?.length)return null;
  const matches=[];
  for(const option of first.options){
   if(signal.aborted)break;
   const separate=Boolean(option.audioUrl);
   if((tracks.length===2)!==separate)continue;
   const snapshots=await Promise.all([
    engine.readSnapshot(option.url),
    ...(option.audioUrl?[engine.readSnapshot(option.audioUrl)]:[])
   ]);
   if(snapshots.some(s=>s.kind!=="media"||s.ended))continue;
   if(!liveTracksMatch(snapshots,tracks))continue;
   matches.push(option);
  }
  if(matches.length!==1)return null;
  const chosen=matches[0];
  return {url:candidate.url,postUrl:candidate.url,site:"universal",sourceType:"hls",filename:"Website-live.mp4",headers:{},liveRecordingSeconds,liveVariantUrl:chosen.url,...(chosen.audioUrl?{liveAudioUrl:chosen.audioUrl}:{}),requirePlaybackAudio:true};
 }catch{return null}
 finally{signal.removeEventListener("abort",abort);engine.controller?.abort();}
}
async function matchManifest(page,raw,{makeEngine=(c)=>new AdaptivePlaybackDownloader({url:c.url,playbackSourceType:c.type,playbackSite:"universal",headers:{},savePath:".",timeout:4500}),makeLiveEngine=(c,seconds)=>new LiveStreamDownloader({url:c.url,playbackSourceType:"hls",playbackSite:"universal",headers:{},savePath:".",timeout:4500,liveRecordingSeconds:seconds}),signal,liveRecordingSeconds}={}){
 if(!new UniversalMediaProvider().supports(page))throw Error("Use the native provider for this page.");
 const {candidates,tracks}=normalizeEvidence(raw);
 const deadline=AbortSignal.timeout(9000),combined=signal?AbortSignal.any([signal,deadline]):deadline;
 const results=await Promise.all(candidates.map(async c=>{
  const e=makeEngine(c),abort=()=>e.controller.abort(combined.reason);
  if(combined.aborted)return null;
  combined.addEventListener("abort",abort,{once:true});
  try{const plan=await e.resolvePlan();if(!plan.resources.every(r=>e.isAllowedResource("universal",r.url))||!planMatches(plan,tracks))return null;
   return {url:c.url,postUrl:c.url,site:"universal",sourceType:c.type,filename:"Website-video.mp4",headers:{},expectedPlanHash:createHash("sha256").update(JSON.stringify(plan.identity)).digest("hex"),requirePlaybackAudio:plan.separateAudio===true};
  }catch{return null}finally{combined.removeEventListener("abort",abort)}
 }));
 combined.throwIfAborted();
 const matches=results.filter(Boolean);
 if(matches.length===1)return matches[0];
 if(matches.length>1)throw Error("No unique public manifest: more than one manifest matched this player's tracks.");
 if(liveRecordingSeconds===undefined)throw Error("No unique complete public manifest matched this player's tracks. Try the native provider or an explicit media link.");
 if(!LIVE_DURATIONS.includes(liveRecordingSeconds))throw Error("Choose a supported live recording duration.");
 const liveResults=await Promise.all(candidates.filter(c=>c.type==="hls").map(c=>matchLiveCandidate(page,c,tracks,{liveRecordingSeconds,makeLiveEngine,signal:combined})));
 combined.throwIfAborted();
 const liveMatches=liveResults.filter(Boolean);
 if(liveMatches.length!==1)throw Error("No unique, complete public live HLS rendition matched this player's active audio/video tracks. Check that the stream is unencrypted and still playing, then scan again.");
 return liveMatches[0];
}
module.exports={normalizeEvidence,planMatches,matchManifest,trackMatches,liveTracksMatch,matchLiveCandidate};

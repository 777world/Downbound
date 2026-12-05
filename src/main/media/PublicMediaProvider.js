"use strict";
const {providerManifest}=require("./MediaProviderRegistry");
const {publicMediaSite,extractorMediaSite,extractorKeyFor}=require("../../extension/site-downloads");
const PLATFORMS=["vimeo","reddit","twitch","kick","bigo","rumble","streamable","dailymotion","bandcamp","soundcloud"];
function explainProviderFailure(site,error){
 const message=String(error?.message||"");
 let code,detail;
 if (/DRM protected|DRM-protected|protected by DRM/i.test(message)){
  code="PROVIDER_DRM_PROTECTED";detail="The provider rejected this media as DRM-protected. Choose a permitted, unprotected video.";
 }else if(site==="bigo"&&/not currently live|user is offline/i.test(message)){
  code="PROVIDER_LIVE_UNAVAILABLE";detail="BIGO did not return an available live stream. The channel may be offline or unavailable to this session. Confirm normal playback on BIGO before retrying.";
 }else if((["rumble","bigo","vimeo"].includes(site)||!PLATFORMS.includes(site))&&/HTTP(?: Error)?\s*(?:401|403)\b|Cloudflare|login required|sign in to|age[- ]restricted|confirm your age|log in to/i.test(message)){
  code="PROVIDER_ACCESS_REQUIRED";detail="The provider refused access or requires its own verification. Open the original page in your browser and check whether the media is available to you.";
 }else if(!PLATFORMS.includes(site)&&/HTTP(?: Error)?\s*(?:404|410)\b|video (?:is )?unavailable|has been (?:removed|deleted|disabled)|private video|does not exist/i.test(message)){
  code="PROVIDER_MEDIA_UNAVAILABLE";detail="The provider reports that this media is unavailable, removed or private. Check the original page.";
 }else if(!PLATFORMS.includes(site)&&/unsupported url|unable to extract|no video formats found/i.test(message)){
  code="PROVIDER_EXTRACTION_FAILED";detail="The site's media extractor could not read this page.";
 }else return error;
 return Object.assign(new Error(detail,{cause:error}),{code});
}
class PublicMediaProvider {
 constructor(wrapper){
  this.wrapper=wrapper;
  this.manifest=providerManifest({id:"public-media",version:"1.0.0",platforms:PLATFORMS,capabilities:["format-analysis","public-vod","live-input","clips","audio"],minimumCoreVersion:require("../../../package.json").version,permissions:["yt-dlp.subprocess","application.temp.write"]});
  this.id=this.manifest.id;
 }
 // Dedicated platforms first; additional extractor sites only on an explicit
 // host and media-route match. Unknown URLs are never handed to yt-dlp.
 site(url){const site=publicMediaSite(url);return PLATFORMS.includes(site)?site:extractorMediaSite(url);}
 supports(url){return !!this.site(url);}
 // Only additional extractor sites may continue to the generic analyzer.
 allowsFallback(url){return !!extractorMediaSite(url);}
 async initialize(){}
 async shutdown(){}
 async getFormats(url,request={}){
  const site=this.site(url);
  if(!site)throw Error("Unsupported public media URL.");
  let result,tools;
  try {
   [result,tools]=await Promise.all([this.wrapper.getFormats(url,request),this.wrapper.availability()]);
  } catch(error) {
   if(request.signal?.aborted||error?.name==="AbortError"||error?.code==="ABORT_ERR")throw error;
   throw explainProviderFailure(site,error);
  }
  const extractor=String(result.extractor||"").toLowerCase();
  if(!extractor.startsWith(extractorKeyFor(site)))throw Error("The media provider returned a different source. Open the original media page.");
  if(!result.formats?.length)throw Error("No supported, non-DRM media formats were returned.");
  // Keep the generic public-HLS recorder's same-origin policy intact.
  // Provider-scoped live recordings use the already trusted public extractor
  // and an explicitly bounded FFmpeg output instead.
  if(result.live&&["twitch","kick","bigo"].includes(site)){
   const formats=result.formats.filter(f=>f.group==="video"&&f.hasVideo===true&&f.hasAudio===true&&!f.mergeAudio&&/^m3u8/.test(f.protocol||""));
   if(!formats.length)throw Error("No combined public HLS recording format is available for this live channel.");
   return {result:{...result,formats:formats.map(f=>({...f,liveRecording:true,providerLiveRecording:true,available:!!tools.ffmpeg,requiresFfmpeg:true}))},tools};
  }
  return {result,tools};
 }
}
module.exports={PublicMediaProvider};

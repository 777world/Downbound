"use strict";
const {providerManifest}=require("./MediaProviderRegistry");
const {publicMediaSite}=require("../../extension/site-downloads");
const PLATFORMS=["vimeo","reddit","twitch","kick","bigo","rumble","streamable","dailymotion","bandcamp","soundcloud"];
class PublicMediaProvider {
 constructor(wrapper){
  this.wrapper=wrapper;
  this.manifest=providerManifest({id:"public-media",version:"1.0.0",platforms:PLATFORMS,capabilities:["format-analysis","public-vod","live-input","clips","audio"],minimumCoreVersion:require("../../../package.json").version,permissions:["yt-dlp.subprocess","application.temp.write"]});
  this.id=this.manifest.id;
 }
 supports(url){return PLATFORMS.includes(publicMediaSite(url));}
 async initialize(){}
 async shutdown(){}
 async getFormats(url,request={}){
  const site=publicMediaSite(url);
  if(!site)throw Error("Unsupported public media URL.");
  const [result,tools]=await Promise.all([this.wrapper.getFormats(url,request),this.wrapper.availability()]);
  const extractor=String(result.extractor||"").toLowerCase();
  if(!extractor.startsWith(site))throw Error("The media provider returned a different source. Open the original media page.");
  if(!result.formats?.length)throw Error("No supported, non-DRM media formats were returned.");
  return {result,tools};
 }
}
module.exports={PublicMediaProvider};

"use strict";
const {providerManifest}=require("./MediaProviderRegistry");
const {request}=require("../engine/http");
const {validatePublicUrl}=require("../engine/public-transfer-policy");
const {parseHlsPlaylist,parseDashMpd,MAX_MANIFEST_BYTES}=require("../engine/adaptive-manifest");
const {redditManifestIdentity}=require("../../shared/link-intake.mjs");
const fs=require("node:fs/promises");
const path=require("node:path");

class RedditManifestProvider {
  constructor({requestImpl=request,binPath="",timeoutMs=12000}={}){
    this.request=requestImpl;this.binPath=binPath;this.timeoutMs=timeoutMs;
    this.manifest=providerManifest({id:"reddit",version:"1.0.0",platforms:["reddit"],capabilities:["explicit-public-manifest","format-analysis","native-adaptive-playback"],minimumCoreVersion:require("../../../package.json").version,permissions:["network:https://v.redd.it/same-media-id"]});
    this.id=this.manifest.id;
  }
  supports(url){return Boolean(redditManifestIdentity(url));}
  async initialize(){}
  async shutdown(){}
  async getFormats(raw,{signal}={}){
    const identity=redditManifestIdentity(raw);
    if(!identity)throw Error("Choose a public Reddit DASH or HLS manifest from the browser media picker.");
    const deadline=AbortSignal.timeout(this.timeoutMs),combined=signal?AbortSignal.any([signal,deadline]):deadline;
    combined.throwIfAborted();
    const {response,url}=await this.request(identity.url,{networkPolicy:identity.policy,sameOriginOnly:true,headers:{Accept:"application/dash+xml, application/vnd.apple.mpegurl, */*"},timeout:this.timeoutMs,signal:combined});
    let body;
    try{
      if(response.statusCode!==200)throw Error("Reddit media request failed (HTTP "+response.statusCode+").");
      validatePublicUrl(url,identity.policy);
      if(Number(response.headers["content-length"])>MAX_MANIFEST_BYTES)throw Error("Reddit manifest exceeds the size limit.");
      const chunks=[];let bytes=0;
      for await(const chunk of response){combined.throwIfAborted();bytes+=chunk.length;if(bytes>MAX_MANIFEST_BYTES)throw Error("Reddit manifest exceeds the size limit.");chunks.push(Buffer.from(chunk));}
      body=Buffer.concat(chunks).toString("utf8");
    }finally{response.destroy();}
    let duration=null,choices=[];
    if(identity.sourceType==="dash"){
      const parsed=parseDashMpd(body,url,{allowFullSegmentBase:true});
      if(!parsed.video)throw Error("Reddit manifest contains no supported video.");
      duration=parsed.duration||null;
      for(const video of parsed.videos){
        const resources=[];
        for(const track of [video,parsed.audio].filter(Boolean)){
          if(track.initialization)resources.push(track.initialization.url||track.initialization);
          resources.push(...track.segments.map(segment=>segment.url||segment));
        }
        choices.push({height:video.height||null,width:video.width||null,hasAudio:Boolean(parsed.audio),resources});
      }
    }else{
      const parsed=parseHlsPlaylist(body,url);
      if(parsed.kind==="hls-master"){
        choices=parsed.options.map(({variant,audioUrl})=>({height:variant.height||null,width:variant.width||null,hasAudio:audioUrl?true:null,resources:[variant.url,...(audioUrl?[audioUrl]:[])]}));
      }else{
        duration=parsed.segments.reduce((sum,segment)=>sum+(Number(segment.duration)||0),0)||null;
        choices=[{height:null,width:null,hasAudio:null,resources:[...parsed.segments.map(segment=>segment.url),...(parsed.map?[parsed.map.url]:[])]}];
      }
    }
    for(const choice of choices){
      if(!choice.resources.length)throw Error("Reddit manifest has no supported media resources.");
      for(const resource of choice.resources)validatePublicUrl(resource,identity.policy);
    }
    const ffmpeg=await fs.access(path.join(this.binPath,process.platform==="win32"?"ffmpeg.exe":"ffmpeg")).then(()=>true,()=>false);
    const title="Reddit video "+identity.id,seen=new Set();
    const formats=choices.filter(choice=>!seen.has(choice.height)&&seen.add(choice.height)).slice(0,16).map((choice,index)=>{
      const {height,width,hasAudio}=choice;
      return {formatId:index===0?"reddit-native-original":"reddit-native-"+height,group:"video",ext:"mp4",quality:height?height+"p":"Original stream",width,height,hasVideo:true,hasAudio,audioUnknown:hasAudio===null,mergeAudio:hasAudio!==false,requiresFfmpeg:true,available:ffmpeg,filesize:0,approximateSize:true,protocol:identity.sourceType,transfer:{type:"reddit-public-adaptive",url:identity.url,filename:title+(height?"-"+height+"p":"")+".mp4",mimeType:"video/mp4",sourceType:identity.sourceType,height}};
    });
    if(!formats.length)throw Error("Reddit manifest has no supported video qualities.");
    return {result:{title,description:"Public Reddit video manifest",extractor:"Reddit",duration,live:false,tags:[],thumbnail:null,thumbnails:[],subtitles:[],directDownloadOnly:true,formats},tools:{ytdlp:false,ffmpeg}};
  }
}
module.exports={RedditManifestProvider};

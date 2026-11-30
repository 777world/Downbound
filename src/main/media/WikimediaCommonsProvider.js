"use strict";
const {providerManifest}=require("./MediaProviderRegistry");
const {request}=require("../engine/http");
const {validatePublicUrl}=require("../engine/public-transfer-policy");
const {commonsFileTitle}=require("../../shared/link-intake.mjs");
const POLICY="commons-public";
const TYPES=Object.freeze({"video/webm":"webm","video/ogg":"ogv","video/mp4":"mp4","audio/ogg":"ogg","audio/opus":"opus","audio/mpeg":"mp3","audio/flac":"flac","audio/wav":"wav","audio/x-wav":"wav","audio/webm":"webm","audio/mp4":"m4a"});
const MAX_BYTES=1024*1024;
const plain=(v,max)=>typeof v==="string"?v.replace(/<[^>]*>/g," ").replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,max):"";
function originalUrl(value,title){
  const url=new URL(value);
  if(url.hostname!=="upload.wikimedia.org"||url.hash)throw Error("Invalid Commons media source.");
  const match=/^\/wikipedia\/commons\/([0-9a-f])\/([0-9a-f]{2})\/([^/]+)$/.exec(url.pathname);
  if(!match||match[2][0]!==match[1]||decodeURIComponent(match[3]).replaceAll("_"," ")!==title.slice(5).replaceAll("_"," "))
    throw Error("Commons media source does not match the requested file.");
  // The API appends analytics parameters. The original file path is sufficient.
  url.search="";
  return validatePublicUrl(url.href,POLICY);
}
class WikimediaCommonsProvider {
  constructor({requestImpl=request,timeoutMs=12000}={}){
    this.request=requestImpl;this.timeoutMs=timeoutMs;
    this.manifest=providerManifest({id:"wikimedia-commons",version:"1.0.0",platforms:["wikimedia-commons"],capabilities:["metadata","format-analysis","direct-http"],minimumCoreVersion:require("../../../package.json").version,permissions:["network:https://commons.wikimedia.org/w/api.php","network:https://upload.wikimedia.org/wikipedia/commons"]});
    this.id=this.manifest.id;
  }
  supports(url){return Boolean(commonsFileTitle(url));}
  async initialize(){}
  async shutdown(){}
  async getFormats(raw,{signal}={}){
    const title=commonsFileTitle(raw);
    if(!title)throw Error("Choose a Wikimedia Commons audio or video file page.");
    const api=new URL("https://commons.wikimedia.org/w/api.php");
    api.search=new URLSearchParams({action:"query",format:"json",formatversion:"2",prop:"imageinfo",iiprop:"url|mime|size|mediatype|extmetadata",iiextmetadatafilter:"LicenseShortName|LicenseUrl|Artist|Credit",titles:title}).toString();
    const deadline=AbortSignal.timeout(this.timeoutMs),combined=signal?AbortSignal.any([signal,deadline]):deadline;
    const {response}=await this.request(api.href,{networkPolicy:POLICY,sameOriginOnly:true,headers:{Accept:"application/json"},timeout:this.timeoutMs,signal:combined});
    let data;
    try{
      if(response.statusCode!==200)throw Error("Commons metadata request failed (HTTP "+response.statusCode+").");
      if(Number(response.headers["content-length"])>MAX_BYTES)throw Error("Commons metadata exceeds the size limit.");
      const chunks=[];let size=0;
      for await(const chunk of response){combined.throwIfAborted();size+=chunk.length;if(size>MAX_BYTES)throw Error("Commons metadata exceeds the size limit.");chunks.push(Buffer.from(chunk));}
      data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }finally{response.destroy();}
    const pages=data?.query?.pages,page=pages?.[0],info=page?.imageinfo?.[0];
    if(!Array.isArray(pages)||pages.length!==1||page.ns!==6||page.missing||page.imagerepository!=="local"||
       page.title?.replaceAll("_"," ")!==title.replaceAll("_"," ")||!info||!Object.hasOwn(TYPES,info.mime)||
       !["AUDIO","VIDEO"].includes(info.mediatype)||!Number.isSafeInteger(info.size)||info.size<=0)
      throw Error("This Commons file is unavailable or not a supported original audio/video file.");
    const license=plain(info.extmetadata?.LicenseShortName?.value,100);
    const licenseUrl=plain(info.extmetadata?.LicenseUrl?.value,512);
    const artist=plain(info.extmetadata?.Artist?.value,500),credit=plain(info.extmetadata?.Credit?.value,500);
    if(!license)throw Error("Commons did not supply license metadata for this file.");
    const url=originalUrl(info.url,page.title),group=info.mediatype==="AUDIO"?"audio":"video",ext=TYPES[info.mime];
    if(!info.mime.startsWith(group+"/"))throw Error("Commons file media type is inconsistent.");
    const height=Number.isInteger(info.height)&&info.height>0&&info.height<=8192?info.height:null;
    const filename=page.title.slice(5);
    if(filename.length>240||!/^[^/\\\x00-\x1f\x7f]+$/.test(filename))throw Error("Invalid Commons filename.");
    const description=[artist&&"Artist: "+artist,credit&&"Credit: "+credit,"License: "+license,licenseUrl&&"License URL: "+licenseUrl,"Source: "+raw].filter(Boolean).join("\n");
    return {result:{title:filename,description,tags:[license],extractor:"Wikimedia Commons",duration:Number.isFinite(info.duration)&&info.duration>0?info.duration:null,live:false,thumbnail:null,thumbnails:[],subtitles:[],directDownloadOnly:true,formats:[{formatId:"commons-original",group,ext,quality:height?height+"p":"Original",height,filesize:info.size,hasVideo:group==="video",hasAudio:group==="audio",audioUnknown:group==="video",mergeAudio:false,approximateSize:false,protocol:"https",transfer:{url,filename,mimeType:info.mime,networkPolicy:POLICY}}]},tools:{ytdlp:false,ffmpeg:false}};
  }
}
module.exports={WikimediaCommonsProvider,originalUrl};

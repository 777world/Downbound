"use strict";
const { providerManifest } = require("./MediaProviderRegistry");
const { request } = require("../engine/http");
const { validatePublicUrl, peerTubeHost } = require("../engine/public-transfer-policy");
const { sanitizeFilename } = require("../engine/utils");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT = /^[1-9A-HJ-NP-Za-km-z]{20,24}$/;
const MAX_BYTES = 3 * 1024 * 1024;
const TYPES = Object.freeze({mp4:"video/mp4",webm:"video/webm",m4v:"video/mp4",ogv:"video/ogg",mkv:"video/x-matroska"});

function peerTubeIdentity(raw) {
  try {
    const url = new URL(raw);
    if (!peerTubeHost(url.hostname)) return null;
    const policy = "peertube-public:" + url.hostname;
    validatePublicUrl(raw, policy);
    const match = /^\/(?:w|videos\/watch|videos\/embed)\/([^/]+)\/?$/.exec(url.pathname);
    if (!match || (!UUID.test(match[1]) && !SHORT.test(match[1]))) return null;
    return {origin:url.origin, id:match[1], policy};
  } catch { return null; }
}

function text(value, max) {
  return typeof value === "string" ? value.replace(/<[^>]*>/g," ").trim().slice(0,max) : "";
}

function format(file, data, identity, index) {
  if (!file || file.hasVideo === false) return null;
  const height = file.resolution?.id;
  if (!Number.isInteger(height) || height < 1 || height > 8192) return null;
  try {
    const url = new URL(validatePublicUrl(file.fileDownloadUrl, identity.policy));
    if (url.origin !== identity.origin || url.search || url.hash) return null;
    const match = /^\/download\/(?:web-videos|videos|streaming-playlists\/hls)\/([a-f0-9-]+)-(\d+)(?:-fragmented)?\.([a-z0-9]+)$/i.exec(url.pathname);
    if (!match || match[1].toLowerCase() !== data.uuid.toLowerCase() || Number(match[2]) !== height) return null;
    const ext = match[3].toLowerCase();
    if (!Object.hasOwn(TYPES, ext)) return null;
    const title = sanitizeFilename(text(data.name,180) || data.uuid);
    return {
      formatId: "peertube-"+index, group:"video", ext, quality:height+"p",
      height, filesize:Number.isSafeInteger(file.size)&&file.size>0?file.size:null,
      hasVideo:true, hasAudio:file.hasAudio===true, audioUnknown:typeof file.hasAudio!=="boolean",
      mergeAudio:false, approximateSize:false, protocol:"https",
      transfer:{url:url.href,filename:title+"-"+height+"p."+ext,mimeType:TYPES[ext],networkPolicy:identity.policy}
    };
  } catch { return null; }
}

class PeerTubeProvider {
  constructor({ requestImpl=request, timeoutMs=12000 }={}) {
    this.request=requestImpl;
    this.timeoutMs=timeoutMs;
    this.manifest=providerManifest({id:"peertube",version:"1.0.0",platforms:["peertube"],
      capabilities:["metadata","format-analysis","direct-http"],minimumCoreVersion:require("../../../package.json").version,
      permissions:["network:public-https-same-instance"]});
    this.id=this.manifest.id;
  }
  supports(url) { return Boolean(peerTubeIdentity(url)); }
  async initialize() {}
  async shutdown() {}
  async getFormats(raw,{signal}={}) {
    const identity=peerTubeIdentity(raw);
    if(!identity) throw new Error("Choose a public PeerTube video page.");
    const deadline=AbortSignal.timeout(this.timeoutMs);
    const combined=signal?AbortSignal.any([signal,deadline]):deadline;
    const {response}=await this.request(identity.origin+"/api/v1/videos/"+encodeURIComponent(identity.id),{
      networkPolicy:identity.policy,headers:{Accept:"application/json"},sameOriginOnly:true,timeout:this.timeoutMs,signal:combined
    });
    let data;
    try {
      if(response.statusCode!==200) throw new Error("PeerTube metadata request failed (HTTP "+response.statusCode+").");
      if(Number(response.headers["content-length"])>MAX_BYTES) throw new Error("PeerTube metadata exceeds the size limit.");
      const chunks=[];let size=0;
      for await(const chunk of response){
        combined.throwIfAborted(); size+=chunk.length;
        if(size>MAX_BYTES) throw new Error("PeerTube metadata exceeds the size limit.");
        chunks.push(Buffer.from(chunk));
      }
      data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } finally {response.destroy();}
    if(!data || !UUID.test(data.uuid||"") ||
       (UUID.test(identity.id)?data.uuid.toLowerCase()!==identity.id.toLowerCase():data.shortUUID!==identity.id))
      throw new Error("The instance returned metadata for a different video.");
    if(data.downloadEnabled!==true || data.privacy?.id!==1 || data.isLive!==false || (!Array.isArray(data.files) && !Array.isArray(data.streamingPlaylists)))
      throw new Error("This PeerTube video does not allow public original-file downloads.");
    const files=[...(Array.isArray(data.files)?data.files:[]),...(Array.isArray(data.streamingPlaylists)?data.streamingPlaylists.slice(0,20).flatMap(playlist=>Array.isArray(playlist.files)?playlist.files.slice(0,200):[]):[])];
    const seen=new Set();
    const formats=files.slice(0,400).map((file,index)=>format(file,data,identity,index)).filter(value=>value&&!seen.has(value.transfer.url)&&seen.add(value.transfer.url))
      .sort((a,b)=>b.height-a.height);
    if(!formats.length) throw new Error("This instance has no supported same-host downloadable video files.");
    return {result:{
      title:text(data.name,240)||data.uuid,description:text(data.description,12000),
      tags:Array.isArray(data.tags)?data.tags.slice(0,100).map(value=>text(value,160)).filter(Boolean):[],
      extractor:"PeerTube",duration:Number.isFinite(data.duration)&&data.duration>0?data.duration:null,
      live:false,thumbnail:null,thumbnails:[],subtitles:[],formats,directDownloadOnly:true
    },tools:{ytdlp:false,ffmpeg:false}};
  }
}
module.exports={PeerTubeProvider,peerTubeIdentity};

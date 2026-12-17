"use strict";
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const uuid=x=>typeof x==="string"&&UUID.test(x);
const exact=(x,keys)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const MAX_FORMATS=256,PAGE_SIZE=16;
const {MAX_BYTES,CHUNK}=require("./media-poster");
const idText=x=>typeof x==="string"&&/^[A-Za-z0-9_.-]{1,80}$/.test(x);
const num=x=>x===null||(typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER);
const title=x=>typeof x==="string"&&x.length>0&&x.length<=160&&!/[\x00-\x1f\x7f]|https?:\/\/|[?&](?:token|sig|key)=/i.test(x);
const errors=new Set(["MEDIA_ANALYSIS_FAILED","MEDIA_NETWORK_FAILURE","MEDIA_PROVIDER_UNAVAILABLE","MEDIA_NOT_FOUND","MEDIA_DRM_PROTECTED","PROVIDER_DRM_PROTECTED","PROVIDER_ACCESS_REQUIRED","PROVIDER_MEDIA_UNAVAILABLE","PROVIDER_EXTRACTION_FAILED","MEDIA_EXTRACTION_FAILED"]);
function publicWatch(value){
 if(typeof value!=="string"||value.length>200)return null;
 try{const u=new URL(value);if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash)return null;
 let id;if(["www.youtube.com","youtube.com","m.youtube.com"].includes(u.hostname)&&u.pathname==="/watch"&&[...u.searchParams.keys()].length===1)id=u.searchParams.get("v");else if(u.hostname==="youtu.be"&&!u.search)id=u.pathname.slice(1);
 return /^[A-Za-z0-9_-]{11}$/.test(id||"")?"https://www.youtube.com/watch?v="+id:null;
 }catch{return null;}
}
function validExport(segment,options){return exact(segment,["start","end"])&&[segment.start,segment.end].every(n=>typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=8640000)&&segment.end-segment.start>=0.001&&exact(options,["mode","container","quality","audio","subtitles"])&&["fast","precise"].includes(options.mode)&&["mkv","mp4"].includes(options.container)&&["high","balanced","small"].includes(options.quality)&&["all","none"].includes(options.audio)&&typeof options.subtitles==="boolean";}
const MAX_CLIPS=20,MAX_SUBTITLES=256;
const languageId=x=>typeof x==="string"&&/^(manual|automatic):[A-Za-z0-9_.-]{1,64}$/.test(x);
const subtitleFormat=x=>["srt","vtt","txt"].includes(x);
const validSubtitle=x=>exact(x,["languageId","format","allowWithoutCaptions"])&&languageId(x.languageId)&&subtitleFormat(x.format)&&typeof x.allowWithoutCaptions==="boolean";
function validTrack(x){return exact(x,["id","language","name","automatic","formats"])&&languageId(x.id)&&typeof x.language==="string"&&x.id===(x.automatic?"automatic:":"manual:")+x.language&&title(x.name)&&typeof x.automatic==="boolean"&&Array.isArray(x.formats)&&x.formats.length>=1&&x.formats.length<=16&&x.formats.every(f=>typeof f==="string"&&/^[a-z0-9]{1,12}$/.test(f))&&new Set(x.formats).size===x.formats.length;}
function validSegments(segments,options){
 return Array.isArray(segments)&&segments.length>=1&&segments.length<=MAX_CLIPS&&segments.every(s=>validExport(s,options))&&new Set(segments.map(s=>JSON.stringify([s.start,s.end]))).size===segments.length;
}
const transferStates=new Set(["queued","pending","connecting","downloading","processing","paused","retrying","completed","failed","cancelled"]);
const stages=new Set(["analyzing","video","audio","media","segment","preparing","merging","remuxing","finalizing","saving","trimming","subtitles","verifying","completed"]);
function validRequest(op,a){
 const q=require("./queue-selection");if(["media.download","media.batch","media.subtitle-download"].includes(op)&&a&&Object.hasOwn(a,"queueId")&&!q.validQueueOption(a))return false;
 if(["media.preview-ticket","media.preview-revoke"].includes(op))return exact(a,["epoch","jobId"])&&uuid(a.epoch)&&uuid(a.jobId);
 if(op==="media.subtitles")return exact(a,["epoch","jobId","offset"])&&uuid(a.epoch)&&uuid(a.jobId)&&Number.isSafeInteger(a.offset)&&a.offset>=0&&a.offset<=MAX_SUBTITLES;
 if(op==="media.subtitle-download")return exact(a,["epoch","jobId","commandId","languageId","format",...q.queueKeys(a)])&&uuid(a.epoch)&&uuid(a.jobId)&&uuid(a.commandId)&&languageId(a.languageId)&&subtitleFormat(a.format);
 if(op==="media.batch")return exact(a,["epoch","jobId","commandId","formatId","audioFormatId","segments","exportOptions",...(a&&Object.hasOwn(a,"subtitle")?["subtitle"]:[]),...q.queueKeys(a)])&&(!Object.hasOwn(a,"subtitle")||(validSubtitle(a.subtitle)&&a.subtitle.format!=="txt"))&&uuid(a.epoch)&&uuid(a.jobId)&&uuid(a.commandId)&&idText(a.formatId)&&(a.audioFormatId===null||idText(a.audioFormatId))&&validSegments(a.segments,a.exportOptions);
 if(op==="media.batch-status")return exact(a,["epoch","jobId","commandId"])&&uuid(a.epoch)&&uuid(a.jobId)&&uuid(a.commandId);
 const keys=op==="media.begin"?["epoch","jobId","url"]:["media.formats","media.poster"].includes(op)?["epoch","jobId","offset"]:op==="media.download"?["epoch","jobId","commandId","formatId","audioFormatId",...(a&&Object.hasOwn(a,"segment")?["segment","exportOptions"]:[]),...(a&&Object.hasOwn(a,"subtitle")?["subtitle"]:[]),...q.queueKeys(a)]:["media.download-status","media.progress"].includes(op)?["epoch","jobId","commandId"]:["epoch","jobId"];
 if(op==="media.info")return exact(a,[]);
 if(!["media.begin","media.status","media.cancel","media.formats","media.release","media.poster","media.download","media.download-status","media.progress"].includes(op)||!exact(a,keys)||!uuid(a.epoch)||!uuid(a.jobId))return false;
 if(op==="media.poster")return Number.isSafeInteger(a.offset)&&a.offset>=0&&a.offset<=MAX_BYTES;
 if(["media.download","media.download-status","media.progress"].includes(op))return uuid(a.commandId)&&(op!=="media.download"||(idText(a.formatId)&&(a.audioFormatId===null||idText(a.audioFormatId))&&(!Object.hasOwn(a,"segment")||validExport(a.segment,a.exportOptions))&&(!Object.hasOwn(a,"subtitle")||(validSubtitle(a.subtitle)&&(!Object.hasOwn(a,"segment")||a.subtitle.format!=="txt")))));
 return op==="media.begin"?!!publicWatch(a.url):op==="media.formats"?Number.isSafeInteger(a.offset)&&a.offset>=0&&a.offset<=MAX_FORMATS:true;
}
function validFormat(f){
 return exact(f,["formatId","group","ext","width","height","fps","filesize","bitrate","hasVideo","hasAudio","mergeAudio","available"])&&idText(f.formatId)&&["video","audio"].includes(f.group)&&typeof f.ext==="string"&&/^[a-z0-9]{1,12}$/.test(f.ext)&&["width","height","fps","filesize","bitrate"].every(k=>num(f[k]))&&["hasVideo","hasAudio","mergeAudio","available"].every(k=>typeof f[k]==="boolean");
}
function validResult(op,r){
 if(op==="media.preview-ticket")return exact(r,["epoch","jobId","ticket","formatId"])&&uuid(r.epoch)&&uuid(r.jobId)&&(r.ticket===null?r.formatId===null:exact(r.ticket,["port","token"])&&Number.isInteger(r.ticket.port)&&r.ticket.port>=1&&r.ticket.port<=65535&&typeof r.ticket.token==="string"&&/^[a-f0-9]{64}$/.test(r.ticket.token)&&idText(r.formatId));
 if(op==="media.preview-revoke")return exact(r,["epoch","jobId","revoked"])&&uuid(r.epoch)&&uuid(r.jobId)&&r.revoked===true;
 if(op==="media.subtitles")return exact(r,["epoch","jobId","offset","next","total","tracks"])&&uuid(r.epoch)&&uuid(r.jobId)&&[r.offset,r.next,r.total].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_SUBTITLES)&&r.offset<=r.next&&r.next<=r.total&&Array.isArray(r.tracks)&&r.tracks.length<=PAGE_SIZE&&r.next===r.offset+r.tracks.length&&(r.next>r.offset||r.next===r.total)&&r.tracks.every(validTrack);
 if(["media.batch","media.batch-status"].includes(op))return exact(r,["epoch","jobId","commandId","state","results"])&&[r.epoch,r.jobId,r.commandId].every(uuid)&&["pending","settled"].includes(r.state)&&(r.state==="pending"?r.results===null:Array.isArray(r.results)&&r.results.length>=1&&r.results.length<=MAX_CLIPS&&r.results.every((x,i)=>exact(x,["index","state","id","receiptId"])&&x.index===i&&["applied","uncertain","not-attempted"].includes(x.state)&&(x.state==="applied"?uuid(x.id)&&uuid(x.receiptId):x.id===null&&x.receiptId===null))&&new Set(r.results.filter(x=>x.state==="applied").map(x=>x.receiptId)).size===r.results.filter(x=>x.state==="applied").length);
 if(op==="media.progress")return exact(r,["epoch","jobId","commandId","id","status","filename","createdAt","category","downloadedSize","totalSize","speed","stage","stageProgress","approximateSize"])&&[r.epoch,r.jobId,r.commandId,r.id].every(uuid)&&transferStates.has(r.status)&&typeof r.filename==="string"&&r.filename.length>0&&r.filename.length<=255&&!/[\\/\x00-\x1f\x7f]/.test(r.filename)&&typeof r.createdAt==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(r.createdAt)&&Number.isFinite(Date.parse(r.createdAt))&&["Video","Audio","Documents"].includes(r.category)&&[r.downloadedSize,r.totalSize,r.speed].every(n=>n!==null&&num(n))&&(r.stage===null||stages.has(r.stage))&&(r.stageProgress===null||(num(r.stageProgress)&&r.stageProgress<=100))&&typeof r.approximateSize==="boolean";
 if(op==="media.info")return exact(r,["epoch"])&&uuid(r.epoch);
 if(op==="media.poster")return exact(r,["epoch","jobId","offset","next","total","data"])&&uuid(r.epoch)&&uuid(r.jobId)&&[r.offset,r.next,r.total].every(x=>Number.isSafeInteger(x)&&x>=0&&x<=MAX_BYTES)&&r.offset<=r.next&&r.next<=r.total&&typeof r.data==="string"&&r.data.length<=Math.ceil(CHUNK/3)*4&&/^[A-Za-z0-9+/]*={0,2}$/.test(r.data)&&Buffer.from(r.data,"base64").toString("base64")===r.data&&Buffer.from(r.data,"base64").length===r.next-r.offset&&(r.next>r.offset||r.next===r.total);
 if(["media.download","media.download-status","media.subtitle-download"].includes(op))return exact(r,["epoch","jobId","commandId","state","id",...(r&&Object.hasOwn(r,"companion")?["companion"]:[])])&&(!Object.hasOwn(r,"companion")||(r.state==="applied"&&exact(r.companion,["state","id","receiptId"])&&["applied","uncertain"].includes(r.companion.state)&&(r.companion.state==="applied"?uuid(r.companion.id)&&uuid(r.companion.receiptId):r.companion.id===null&&r.companion.receiptId===null)))&&uuid(r.epoch)&&uuid(r.jobId)&&uuid(r.commandId)&&["pending","applied","rejected","uncertain"].includes(r.state)&&(r.state==="applied"?uuid(r.id):r.id===null);
 if(op==="media.release")return exact(r,["epoch","jobId","released"])&&uuid(r.epoch)&&uuid(r.jobId)&&r.released===true;
 if(op==="media.formats")return exact(r,["epoch","jobId","offset","next","total","formats"])&&uuid(r.epoch)&&uuid(r.jobId)&&[r.offset,r.next,r.total].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_FORMATS)&&r.offset<=r.next&&r.next<=r.total&&Array.isArray(r.formats)&&r.formats.length<=PAGE_SIZE&&r.next===r.offset+r.formats.length&&(r.next>r.offset||r.next===r.total)&&r.formats.every(validFormat);
 if(!["media.begin","media.status","media.cancel"].includes(op)||!exact(r,["epoch","jobId","state","metadata","error"])||!uuid(r.epoch)||!uuid(r.jobId))return false;
 if(r.state==="failed")return r.metadata===null&&errors.has(r.error);
 if(["pending","cancelling","cancelled"].includes(r.state))return r.metadata===null&&r.error===null;
 const m=r.metadata;
 return r.state==="ready"&&r.error===null&&exact(m,["title","duration","formatCount","thumbnailCount","tools"])&&title(m.title)&&num(m.duration)&&[m.formatCount,m.thumbnailCount].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_FORMATS)&&m.formatCount>0&&exact(m.tools,["ytdlp","ffmpeg"])&&Object.values(m.tools).every(x=>typeof x==="boolean");
}
function matches(op,result,args){return op==="media.info"||(result.epoch===args.epoch&&result.jobId===args.jobId&&(!["media.formats","media.poster","media.subtitles"].includes(op)||result.offset===args.offset)&&(!["media.download","media.download-status","media.progress","media.batch","media.batch-status","media.subtitle-download"].includes(op)||result.commandId===args.commandId));}
module.exports={publicWatch,validRequest,validResult,matches,validFormat,validExport,validSegments,validTrack,MAX_SUBTITLES,title,num,MAX_FORMATS,PAGE_SIZE,errors};

"use strict";
const {randomUUID}=require("node:crypto");
const {jpegSize}=require("./media-poster");
const {MEDIA_FAILURE_MESSAGES}=require("../media/media-failure");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function createDesktopMedia({request,epoch,wait=sleep,now=Date.now,preview=null}){
 const ids=new Map(),transfers=new Map();let tail=Promise.resolve(),previewGeneration=0,lastPreview=null;
 function send(op,args){const next=tail.then(()=>request(op,args));tail=next.then(()=>undefined,()=>undefined);return next;}
 const fail=code=>({ok:false,error:{code,message:MEDIA_FAILURE_MESSAGES[code]||"Media analysis could not be confirmed.",retryable:code==="MEDIA_NETWORK_FAILURE"}});
 async function revokePreview(entry){
  if(!preview||!entry)return;
  preview.revoke(entry.previewUrl);entry.previewUrl=null;
  if(lastPreview===entry)lastPreview=null;
  try{await send("media.preview-revoke",entry.args);}catch{}
 }
 async function analyze(url,requestId){
  if(typeof requestId!=="string"||ids.has(requestId)||ids.size>=32)return fail("MEDIA_ANALYSIS_FAILED");
  const args={epoch,jobId:randomUUID()},entry={args,cancelled:false,ready:false};ids.set(requestId,entry);const generation=++previewGeneration;if(preview&&lastPreview)await revokePreview(lastPreview);
  try{
   let r=await send("media.begin",{...args,url}),deadline=now()+35000;
   while(["pending","cancelling"].includes(r.state)){if(entry.cancelled)await send("media.cancel",args);if(now()>=deadline)throw Error("Analysis timeout");await wait(100);r=await send("media.status",args);}
   if(entry.cancelled||r.state==="cancelled")return fail("MEDIA_ANALYSIS_CANCELLED");
   if(r.state!=="ready")return fail(r.error||"MEDIA_ANALYSIS_FAILED");
   const formats=[],seen=new Set();
   for(let offset=0;offset<r.metadata.formatCount;){
    const p=await send("media.formats",{...args,offset});if(p.total!==r.metadata.formatCount||p.next<=offset)throw Error("Invalid formats");
    for(const f of p.formats){if(seen.has(f.formatId))throw Error("Duplicate format");seen.add(f.formatId);formats.push({...f,quality:f.group==="video"?(f.height?f.height+"p":"Original"):(f.bitrate?Math.round(f.bitrate)+" kbps":"Audio"),resolution:f.width&&f.height?f.width+" × "+f.height:null,previewUrl:null});}offset=p.next;
   }
   const subtitles=[],trackIds=new Set();let trackOffset=0,trackTotal=null;
   do{const p=await send("media.subtitles",{...args,offset:trackOffset});if(trackTotal!==null&&trackTotal!==p.total)throw Error("Invalid subtitle list");trackTotal=p.total;for(const t of p.tracks){if(trackIds.has(t.id))throw Error("Duplicate subtitle");trackIds.add(t.id);subtitles.push(t);}trackOffset=p.next;}while(trackOffset<trackTotal);
   entry.tracks=trackIds;
   const chunks=[];let offset=0,total=null;
   do{const p=await send("media.poster",{...args,offset});if(total!==null&&total!==p.total)throw Error("Invalid poster");total=p.total;chunks.push(Buffer.from(p.data,"base64"));offset=p.next;}while(offset<total);
   const bytes=Buffer.concat(chunks),size=jpegSize(bytes),thumbnail=size?"data:image/jpeg;base64,"+bytes.toString("base64"):null;
   if(entry.cancelled)return fail("MEDIA_ANALYSIS_CANCELLED");
   if(preview&&generation===previewGeneration){
    try{
     const r=await send("media.preview-ticket",args);
     if(r.ticket&&seen.has(r.formatId)&&!entry.cancelled&&generation===previewGeneration){
      const url=preview.publish(r.ticket);
      if(url){entry.previewUrl=url;lastPreview=entry;for(const f of formats)if(f.formatId===r.formatId)f.previewUrl=url;}
     }
    }catch{}
    if(entry.cancelled||generation!==previewGeneration||!entry.previewUrl)await revokePreview(entry);
   }
   if(entry.cancelled)return fail("MEDIA_ANALYSIS_CANCELLED");entry.ready=true;entry.formats=seen;
   return {ok:true,value:{analysisId:args.jobId,title:r.metadata.title,duration:r.metadata.duration,tools:r.metadata.tools,extractor:"YouTube",live:false,thumbnail,thumbnails:thumbnail?[{id:"poster",url:thumbnail,ext:"jpg",label:"Preview",...size}]:[],formats,subtitles,tags:[],description:"",directDownloadOnly:false}};
  }catch{return fail("MEDIA_ANALYSIS_FAILED");}
 }
 async function cancel(requestId){const entry=ids.get(requestId);if(!entry)return false;entry.cancelled=true;if(preview)await revokePreview(entry);if(!entry.ready){try{await send("media.cancel",entry.args);}catch{}}return true;}
 async function download(options){
  const allowed=new Set(["analysisId","formatId","audioFormatId","queueId","segment","exportOptions","subtitle"]);
  if(!options||Object.keys(options).some(k=>!allowed.has(k))||(options.queueId!==undefined&&!require("./queue-selection").validQueueId(options.queueId)))throw Error("Unsupported experimental media options.");
  const entry=[...ids.values()].find(e=>e.args.jobId===options.analysisId&&e.ready&&!e.cancelled);
  if(!entry||!entry.formats.has(options.formatId)||(options.audioFormatId&&!entry.formats.has(options.audioFormatId)))throw Error("Analyze media again.");
  const args={...entry.args,...require("./queue-selection").queueOption(options.queueId),commandId:randomUUID(),formatId:options.formatId,audioFormatId:options.audioFormatId||null,...(Object.hasOwn(options,"segment")?{segment:options.segment,exportOptions:options.exportOptions}:{}),...(Object.hasOwn(options,"subtitle")?{subtitle:options.subtitle}:{})};
  if(Object.hasOwn(options,"exportOptions")!==Object.hasOwn(options,"segment")||!require("./media-wire").validRequest("media.download",args))throw Error("Invalid export selection.");
  let r;const deadline=now()+12000;
  try{r=await send("media.download",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))throw Error("Media selection unavailable.");}
  while(!r||r.state==="pending"){if(now()>=deadline)throw Error("Media download could not be confirmed.");try{r=await send("media.download-status",{...entry.args,commandId:args.commandId});}catch(e){if(e.code==="NOT_FOUND")throw Error("Media download could not be confirmed.");}if(!r||r.state==="pending")await wait(100);}
  if(r.state!=="applied")throw Error("Media download could not be confirmed.");
  transfers.set(r.id,{...entry.args,commandId:args.commandId});if(r.companion?.state==="applied")transfers.set(r.companion.id,{...entry.args,commandId:r.companion.receiptId});if(r.companion?.state==="uncertain")return{id:r.id,subtitleQueued:false};return r.id;
 }
 async function downloadSubtitle(options){
  const allowed=new Set(["analysisId","languageId","format","queueId"]);
  if(!options||Object.keys(options).some(k=>!allowed.has(k))||(options.queueId!==undefined&&!require("./queue-selection").validQueueId(options.queueId)))throw Error("Unsupported subtitle options.");
  const entry=[...ids.values()].find(e=>e.args.jobId===options.analysisId&&e.ready&&!e.cancelled);
  if(!entry||!entry.tracks.has(options.languageId))throw Error("Analyze media again.");
  const args={...entry.args,...require("./queue-selection").queueOption(options.queueId),commandId:randomUUID(),languageId:options.languageId,format:options.format};
  if(!require("./media-wire").validRequest("media.subtitle-download",args))throw Error("Invalid subtitle selection.");
  let r;const deadline=now()+12000;
  try{r=await send("media.subtitle-download",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))throw Error("Subtitle selection unavailable.");}
  while(!r||r.state==="pending"){if(now()>=deadline)throw Error("Subtitle queue outcome uncertain. Check Downloads before retrying.");try{r=await send("media.download-status",{...entry.args,commandId:args.commandId});}catch(e){if(e.code==="NOT_FOUND")throw Error("Subtitle queue outcome uncertain. Check Downloads before retrying.");}if(!r||r.state==="pending")await wait(100);}
  if(r.state!=="applied")throw Error("Subtitle queue outcome uncertain. Check Downloads before retrying.");
  transfers.set(r.id,{...entry.args,commandId:args.commandId});return r.id;
 }
 async function downloadClips(options){
  const allowed=new Set(["analysisId","formatId","audioFormatId","queueId","segments","exportOptions","subtitle"]);
  if(!options||Object.keys(options).some(k=>!allowed.has(k))||(options.queueId!==undefined&&!require("./queue-selection").validQueueId(options.queueId)))throw Error("Unsupported media batch options.");
  const entry=[...ids.values()].find(e=>e.args.jobId===options.analysisId&&e.ready&&!e.cancelled);
  if(!entry||!entry.formats.has(options.formatId)||(options.audioFormatId&&!entry.formats.has(options.audioFormatId)))throw Error("Analyze media again.");
  const args={...entry.args,...require("./queue-selection").queueOption(options.queueId),commandId:randomUUID(),formatId:options.formatId,audioFormatId:options.audioFormatId||null,segments:options.segments,exportOptions:options.exportOptions,...(Object.hasOwn(options,"subtitle")?{subtitle:options.subtitle}:{})};
  if(!require("./media-wire").validRequest("media.batch",args))throw Error("Invalid clip selection.");
  let receipt;const deadline=now()+20000;
  const status={...entry.args,commandId:args.commandId};
  try{receipt=await send("media.batch",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))throw Error("Clip selection unavailable.");}
  while(!receipt||receipt.state==="pending"){
   if(now()>=deadline)throw Error("Batch outcome uncertain. Check Downloads before retrying.");
   try{receipt=await send("media.batch-status",status);}catch(e){if(e.code==="NOT_FOUND")throw Error("Batch outcome uncertain. Check Downloads before retrying.");}
   if(!receipt||receipt.state==="pending")await wait(100);
  }
  if(receipt.results.length!==args.segments.length)throw Error("Invalid batch receipt.");
  return receipt.results.map(r=>{
   if(r.state==="applied"){transfers.set(r.id,{...entry.args,commandId:r.receiptId});return {index:r.index,ok:true,id:r.id};}
   return {index:r.index,ok:false,error:r.state==="uncertain"?"Queue outcome uncertain. Check Downloads before retrying.":"Not queued after an uncertain outcome."};
  });
 }
 async function progress(id){const args=transfers.get(id);if(!args)throw Error("Unknown media transfer.");const row=await send("media.progress",args);if(row.id!==id)throw Error("Media transfer identity mismatch.");const {epoch,jobId,commandId,...display}=row;return {...display,kind:"media"};}
 return {analyze,cancel,download,downloadClips,downloadSubtitle,progress};
}
module.exports={createDesktopMedia};

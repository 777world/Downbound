"use strict";
const {randomUUID,createHash}=require("node:crypto");
const {SupervisorError}=require("./protocol"),wire=require("./media-wire");
const {safeMediaFailureCode}=require("../media/media-failure");
const {fetchPoster,jpegSize,CHUNK}=require("./media-poster");
const MAX_JOBS=32;
function projectTracks(info){
 const rows=[],seen=new Set();
 for(const t of Array.isArray(info.subtitles)?info.subtitles:[]){
  if(rows.length>=wire.MAX_SUBTITLES)break;
  if(!t)continue;
  const row={id:t.id,language:t.language,name:t.name,automatic:t.automatic,formats:Array.isArray(t.formats)?[...new Set(t.formats)].slice(0,16):[]};
  if(wire.validTrack(row)&&!seen.has(row.id)){rows.push(row);seen.add(row.id);}
 }
 return rows;
}
function project(info){
 if(info.live||info.directDownloadOnly||!Array.isArray(info.formats)||info.formats.length>wire.MAX_FORMATS)throw new SupervisorError("UNAVAILABLE");
 const formats=[],ids=new Set();
 for(const f of info.formats){
  if(!f||f.transfer||f.requiresDirectAnalysis||f.providerLiveRecording)continue;
  const row={formatId:f.formatId,group:f.group,ext:f.ext,width:wire.num(f.width)?f.width:null,height:wire.num(f.height)?f.height:null,fps:wire.num(f.fps)?f.fps:null,filesize:wire.num(f.filesize)?f.filesize:null,bitrate:wire.num(f.bitrate)?f.bitrate:null,hasVideo:f.hasVideo===true,hasAudio:f.hasAudio===true,mergeAudio:f.mergeAudio===true,available:f.available!==false};
  if(!wire.validFormat(row)||ids.has(row.formatId))continue;
  ids.add(row.formatId);formats.push(row);
 }
 if(!formats.length)throw new SupervisorError("UNAVAILABLE");
 return {formats,metadata:{title:wire.title(info.title)?info.title:"Media",duration:wire.num(info.duration)?info.duration:null,formatCount:formats.length,thumbnailCount:Math.min(wire.MAX_FORMATS,Array.isArray(info.thumbnails)?info.thumbnails.length:0),tools:{ytdlp:info.tools?.ytdlp===true,ffmpeg:info.tools?.ffmpeg===true}}};
}
// Experimental owner-only capability; neither desktop IPC nor remote HTTPS invokes it.
function createMediaAnalysis(detector,{deadlineMs=30000,loadPoster=fetchPoster,manager=null,preview=null}={}){
 const epoch=randomUUID(),jobs=new Map();let active=null,closing=false,downloadTask=null;
 const downloads=new Map(),batches=new Map();
 const fail=code=>{throw new SupervisorError(code);};
 const receipt=e=>({epoch,jobId:e.jobId,state:e.state,metadata:e.metadata,error:e.error});
 const subtitleKey=s=>s?[s.languageId,s.format,s.allowWithoutCaptions??null]:null;
 function caption(old,s){
  if(!old.tracks.some(t=>t.id===s.languageId))fail("INVALID_REQUEST");
  let selected;try{selected=detector.subtitleSelection({analysisId:old.analysisId,languageId:s.languageId,format:s.format});}catch{fail("INVALID_REQUEST");}
  if(!wire.publicWatch(selected?.url)||selected.media?.type!=="subtitle"||selected.media.subtitle?.format!==s.format)fail("INVALID_REQUEST");
  return selected;
 }
 function handle(request){
  const {op,args}=request;if(!wire.validRequest(op,args))fail("INVALID_REQUEST");
  if(op==="media.info")return{epoch};
  if(args.epoch!==epoch)fail("NOT_FOUND");
  const old=jobs.get(args.jobId);
  if(op==="media.begin"){
   const url=wire.publicWatch(args.url),fingerprint=createHash("sha256").update(url).digest("hex");
   if(old){if(old.fingerprint!==fingerprint||old.released)fail("INVALID_REQUEST");return receipt(old);}
   if(closing||active||jobs.size>=MAX_JOBS)fail("BUSY");
   const controller=new AbortController(),e={jobId:args.jobId,fingerprint,state:"pending",metadata:null,error:null,formats:null,controller,released:false};
   jobs.set(e.jobId,e);
   const timer=setTimeout(()=>{if(e.state==="pending"){e.state="cancelling";controller.abort();}},deadlineMs);timer.unref?.();
   const task=Promise.resolve().then(async()=>{
    try{
     controller.signal.throwIfAborted();
     const info=await detector.getFormats(url,{requestId:e.jobId,signal:controller.signal});
     controller.signal.throwIfAborted();
     const source=detector.analysis(info.analysisId);
     if(source.providerId!=="youtube"||source.captureId)throw new SupervisorError("UNAVAILABLE");
     const result=project(info);
     let poster=null;try{if(info.thumbnail)poster=await loadPoster(info.thumbnail,controller.signal);}catch{}
     controller.signal.throwIfAborted();
     e.poster=jpegSize(poster)?poster:null;e.analysisId=info.analysisId;e.formats=result.formats;e.tracks=projectTracks(info);e.metadata=result.metadata;e.state="ready";
    }catch(error){e.state=controller.signal.aborted?"cancelled":"failed";e.error=e.state==="failed"?safeMediaFailureCode(error):null;if(e.error&&!wire.errors.has(e.error))e.error="MEDIA_ANALYSIS_FAILED";}
    finally{clearTimeout(timer);e.controller=null;active=null;}
   });
   active={entry:e,task};return receipt(e);
  }
  if(["media.batch","media.batch-status"].includes(op)){
   if(!manager)fail("NOT_FOUND");
   const prior=batches.get(args.commandId),view=e=>({epoch,jobId:e.jobId,commandId:e.commandId,state:e.state,results:e.results});
   const fingerprint=op==="media.batch"?createHash("sha256").update(JSON.stringify([args.formatId,args.audioFormatId,args.segments.map(s=>[s.start,s.end]),args.exportOptions.mode,args.exportOptions.container,args.exportOptions.quality,args.exportOptions.audio,args.exportOptions.subtitles,subtitleKey(args.subtitle),args.queueId??"default"])).digest("hex"):null;
   if(prior){if(prior.jobId!==args.jobId||(op==="media.batch"&&prior.fingerprint!==fingerprint))fail("INVALID_REQUEST");return view(prior);}
   if(op==="media.batch-status")fail("NOT_FOUND");
   if(!require("./queue-selection").queueExists(manager,args.queueId))fail("INVALID_REQUEST");
   if(closing||downloadTask||batches.size>=32||downloads.size+args.segments.length>64)fail("BUSY");
   if(downloads.has(args.commandId))fail("INVALID_REQUEST");
   if(!old||old.released||old.state!=="ready")fail("NOT_FOUND");
   const format=old.formats.find(f=>f.formatId===args.formatId&&f.available&&f.group==="video");
   const audio=args.audioFormatId===null?null:old.formats.find(f=>f.formatId===args.audioFormatId&&f.group==="audio"&&f.available);
   if(!format||(args.audioFormatId!==null&&!audio)||(!format.mergeAudio&&audio)||!old.metadata.tools.ffmpeg||!old.metadata.duration)fail("INVALID_REQUEST");
   // Validate all selections before any queue admission. Never accept arbitrary paths.
   const companion=args.subtitle?caption(old,args.subtitle):null;
   const plans=args.segments.map(segment=>{
    if(segment.end>old.metadata.duration||(segment.start===0&&segment.end===old.metadata.duration))fail("INVALID_REQUEST");
    let selected;try{selected=detector.selection({analysisId:old.analysisId,formatId:format.formatId,audioFormatId:audio?.formatId,segment,exportOptions:args.exportOptions});}catch{fail("INVALID_REQUEST");}
    if(!selected.media?.segment||selected.playback||selected.directTransfer||!wire.publicWatch(selected.url)||selected.media.live)fail("INVALID_REQUEST");
    if(companion)selected.media.segmentSubtitle={...companion.media.subtitle,allowWithoutCaptions:args.subtitle.allowWithoutCaptions};
    const {posterUrl,...input}=selected;return {...input,...require("./queue-selection").queueOption(args.queueId)};
   });
   if(new Set(plans.map(p=>JSON.stringify([p.media.segment.start,p.media.segment.end]))).size!==plans.length)fail("INVALID_REQUEST");
   const entry={jobId:args.jobId,commandId:args.commandId,fingerprint,state:"pending",results:null};batches.set(entry.commandId,entry);
   downloadTask=Promise.resolve().then(async()=>{
    const results=[];let uncertain=false;
    try{
     for(let index=0;index<plans.length;index++){
      if(uncertain){results.push({index,state:"not-attempted",id:null,receiptId:null});continue;}
      try{
       const id=await manager.addMedia(plans[index]);
       if(typeof id!=="string"||!manager.items.has(id))throw Error("Unconfirmed enqueue");
       const receiptId=randomUUID();downloads.set(receiptId,{jobId:args.jobId,commandId:receiptId,state:"applied",id,fingerprint:null});
       results.push({index,state:"applied",id,receiptId});
      }catch{uncertain=true;results.push({index,state:"uncertain",id:null,receiptId:null});}
     }
     entry.results=results;entry.state="settled";
    }finally{downloadTask=null;}
   });
   return view(entry);
  }
  if(op==="media.progress"){
   const e=downloads.get(args.commandId),item=e?.state==="applied"&&e.jobId===args.jobId?manager?.items.get(e.id):null;
   if(!item||item.kind!=="media"||item.privateSession||item.sessionRequired||item.networkPolicy||item.playbackRequired)fail("NOT_FOUND");
   const n=x=>wire.num(x)&&x!==null?x:0;
   const row={epoch,jobId:e.jobId,commandId:e.commandId,id:e.id,status:item.status,filename:item.filename,createdAt:item.createdAt,category:item.media?.type==="subtitle"?"Documents":item.media?.audioOnly?"Audio":"Video",downloadedSize:n(item.downloadedSize),totalSize:n(item.totalSize),speed:n(item.speed),stage:item.stage||null,stageProgress:item.stageProgress??null,approximateSize:item.approximateSize===true};
   if(!wire.validResult(op,row))fail("UNAVAILABLE");return row;
  }
  if(["media.download","media.download-status","media.subtitle-download"].includes(op)){
   if(!manager)fail("NOT_FOUND");
   if(batches.has(args.commandId))fail("INVALID_REQUEST");const prior=downloads.get(args.commandId),view=e=>({epoch,jobId:e.jobId,commandId:e.commandId,state:e.state,id:e.id,...(e.companion?{companion:e.companion}:{})});
   const fingerprint=op==="media.download"?createHash("sha256").update(JSON.stringify([args.formatId,args.audioFormatId,args.segment?.start??null,args.segment?.end??null,args.exportOptions?.mode??null,args.exportOptions?.container??null,args.exportOptions?.quality??null,args.exportOptions?.audio??null,args.exportOptions?.subtitles??null,subtitleKey(args.subtitle),args.queueId??"default"])).digest("hex"):op==="media.subtitle-download"?createHash("sha256").update(JSON.stringify(["subtitle",args.languageId,args.format,args.queueId??"default"])).digest("hex"):null;
   if(prior){if(prior.jobId!==args.jobId||(op!=="media.download-status"&&prior.fingerprint!==fingerprint))fail("INVALID_REQUEST");return view(prior);}
   if(op==="media.download-status")fail("NOT_FOUND");
   if(!require("./queue-selection").queueExists(manager,args.queueId))fail("INVALID_REQUEST");
   if(closing||downloadTask||downloads.size+(args.subtitle&&!args.segment?2:1)>64)fail("BUSY");
   if(!old||old.released||old.state!=="ready")fail("NOT_FOUND");
   let selection,companion=null;
   if(op==="media.subtitle-download"){selection=caption(old,args);}
   else{
   const format=old.formats.find(f=>f.formatId===args.formatId&&f.available);
   const audio=args.audioFormatId===null?null:old.formats.find(f=>f.formatId===args.audioFormatId&&f.group==="audio"&&f.available);
   if(!format||(args.audioFormatId!==null&&!audio)||(!format.mergeAudio&&audio)||(format.mergeAudio&&!old.metadata.tools.ffmpeg))fail("INVALID_REQUEST");
   if(args.segment&&(!old.metadata.tools.ffmpeg||format.group!=="video"||!old.metadata.duration||args.segment.end>old.metadata.duration||(args.segment.start===0&&args.segment.end===old.metadata.duration)))fail("INVALID_REQUEST");
   try{selection=detector.selection({analysisId:old.analysisId,formatId:format.formatId,audioFormatId:audio?.formatId,...(args.segment?{segment:args.segment,exportOptions:args.exportOptions}:{})});}catch{fail("NOT_FOUND");}
   if(!selection.media||selection.playback||selection.directTransfer||!wire.publicWatch(selection.url)||selection.media.live)fail("INVALID_REQUEST");
   if(args.subtitle){
    if(format.group!=="video")fail("INVALID_REQUEST");
    const selected=caption(old,args.subtitle);
    if(args.segment){if(!selection.media.segment)fail("INVALID_REQUEST");selection.media.segmentSubtitle={...selected.media.subtitle,allowWithoutCaptions:args.subtitle.allowWithoutCaptions};}
    else companion=selected;
   }
   }
   // Do not publish source artwork URLs into the library; the owner retains them.
   const {posterUrl,...input}=selection;
   const entry={jobId:args.jobId,commandId:args.commandId,formatId:args.formatId,audioFormatId:args.audioFormatId,fingerprint,state:"pending",id:null};downloads.set(entry.commandId,entry);
   downloadTask=Promise.resolve().then(async()=>{try{const id=await manager.addMedia({...input,...require("./queue-selection").queueOption(args.queueId)});if(typeof id!=="string"||!manager.items.has(id))throw Error("Unconfirmed enqueue");entry.id=id;if(companion){try{const captionId=await manager.addMedia({...companion,...require("./queue-selection").queueOption(args.queueId)});if(typeof captionId!=="string"||!manager.items.has(captionId))throw Error("Unconfirmed subtitle");const receiptId=randomUUID();downloads.set(receiptId,{jobId:args.jobId,commandId:receiptId,state:"applied",id:captionId,fingerprint:null});entry.companion={state:"applied",id:captionId,receiptId};}catch{entry.companion={state:"uncertain",id:null,receiptId:null};}}entry.state="applied";}catch{entry.state="uncertain";}finally{downloadTask=null;}});
   return view(entry);
  }
  if(op==="media.preview-revoke"){preview?.revoke(args.jobId);return{epoch,jobId:args.jobId,revoked:true};}
  if(!old||old.released)fail("NOT_FOUND");
  if(op==="media.preview-ticket"){
   if(closing||old.state!=="ready")fail("NOT_FOUND");
   let ticket=null,formatId=null;
   if(preview){
    let source;try{source=detector.analysis(old.analysisId);}catch{fail("NOT_FOUND");}
    if(source.providerId!=="youtube"||source.captureId||source.live||source.directDownloadOnly)fail("INVALID_REQUEST");
    const formats=source.formats.filter(f=>old.formats.some(x=>x.formatId===f.formatId&&x.available)&&f.group==="video"&&f.hasVideo&&f.hasAudio).sort((a,b)=>(a.height||9999)-(b.height||9999));
    for(const f of formats){ticket=preview.issue(args.jobId,f);if(ticket){formatId=f.formatId;break;}}
   }
   return{epoch,jobId:args.jobId,ticket,formatId};
  }
  if(op==="media.status")return receipt(old);
  if(op==="media.cancel"){if(old.state==="pending"){old.state="cancelling";old.controller.abort();}return receipt(old);}
  if(op==="media.release"){if(["pending","cancelling"].includes(old.state))fail("BUSY");preview?.revoke(args.jobId);old.released=true;old.metadata=null;old.formats=null;old.tracks=null;old.poster=null;old.analysisId=null;return{epoch,jobId:old.jobId,released:true};}
  if(old.state!=="ready")fail("BUSY");
  if(op==="media.poster"){const total=old.poster?.length||0;if(args.offset>total)fail("INVALID_REQUEST");const next=Math.min(total,args.offset+CHUNK);return{epoch,jobId:old.jobId,offset:args.offset,next,total,data:old.poster?old.poster.subarray(args.offset,next).toString("base64"):""};}
  if(op==="media.subtitles"){if(args.offset>old.tracks.length)fail("INVALID_REQUEST");const tracks=old.tracks.slice(args.offset,args.offset+wire.PAGE_SIZE);return{epoch,jobId:old.jobId,offset:args.offset,next:args.offset+tracks.length,total:old.tracks.length,tracks};}
  if(args.offset>old.formats.length)fail("INVALID_REQUEST");
  const formats=old.formats.slice(args.offset,args.offset+wire.PAGE_SIZE);
  return{epoch,jobId:old.jobId,offset:args.offset,next:args.offset+formats.length,total:old.formats.length,formats};
 }
 return {handle,async close(){closing=true;if(active){active.entry.controller?.abort();await active.task;}await downloadTask;for(const jobId of jobs.keys())preview?.revoke(jobId);jobs.clear();downloads.clear();batches.clear();}};
}
module.exports={createMediaAnalysis,project,MAX_JOBS};

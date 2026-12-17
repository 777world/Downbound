"use strict";
const {randomUUID,createHash}=require("node:crypto"),w=require("./torrent-admission-wire");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// readApprovedMetadata and resolveDestination are trusted desktop callbacks, not renderer-controlled file access.
function createDesktopTorrentAdmission({request,epoch,readApprovedMetadata,resolveDestination,refresh=async()=>{},now=Date.now,wait=sleep}){
 let current=null,tail=Promise.resolve(),pending=null;
 const serial=fn=>{const task=tail.then(fn);tail=task.then(()=>undefined,()=>undefined);return task;};
 const send=(op,args)=>request(op,args);
 async function release(){if(current){const old=current;current=null;try{await send("torrent.admission-release",old.args);}catch{}}}
 async function inspect(input){return serial(async()=>{
  if(!input||Object.keys(input).length!==1||typeof input.torrent!=="string"||!input.torrent.trim()||input.torrent.length>8192)throw Error("Choose a torrent source.");
  await release();
  const sourceKind=require("./torrent-source").sourceKind(input.torrent);
  if(!sourceKind&&/^(?:magnet:|https?:)/i.test(input.torrent))throw Error("Unsupported torrent link.");
  const bytes=sourceKind?null:await readApprovedMetadata(input.torrent);
  if(!sourceKind&&(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>w.MAX_BYTES))throw Error("Torrent metadata is unavailable.");
  const args={epoch,jobId:randomUUID()},deadline=now()+120000;
  try{
   pending=args;
   let r;
   if(sourceKind){r=await send("torrent.admission-source",{...args,source:input.torrent});}
   else{
   const opened=await send("torrent.admission-open",{...args,size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});
   if(opened.next!==0)throw Error("Invalid upload offset.");
   for(let offset=0;offset<bytes.length;){
    if(now()>=deadline)throw Error("Torrent metadata upload timed out.");
    const data=bytes.subarray(offset,offset+w.CHUNK),r=await send("torrent.admission-chunk",{...args,offset,data:data.toString("base64")});
    if(r.next!==offset+data.length)throw Error("Invalid upload receipt.");offset=r.next;
   }
   r=await send("torrent.admission-seal",args);}
   while(r.state==="pending"){if(now()>=deadline)throw Error("Torrent inspection timed out.");await wait(80);r=await send("torrent.admission-seal",args);}
   if(r.state!=="ready")throw Error("Torrent metadata is invalid or unsupported.");
   const metadata=r.metadata,files=[];
   for(let offset=0;offset<metadata.total;){if(now()>=deadline)throw Error("Torrent inspection timed out.");const p=await send("torrent.admission-page",{...args,offset});if(p.total!==metadata.total||p.next<=offset||p.offset!==offset)throw Error("Invalid file catalog.");files.push(...p.files);offset=p.next;}
   if(files.reduce((n,f)=>n+f.length,0)!==metadata.length)throw Error("Inconsistent torrent size.");
   current={args,source:input.torrent,metadata,files};
   return {name:metadata.name,infoHash:metadata.infoHash,length:metadata.length,files,comment:"",trackers:[]};
  }catch(e){try{await send("torrent.admission-release",args);}catch{}throw e;}finally{pending=null;}
 });}
 async function add(input){return serial(async()=>{
  const e=current,allowed=new Set(["torrent","queueId","savePath","selectedFiles","torrentName","infoHash","torrentTrackers","torrentFileBase64","sourcePage","startImmediately","prioritizeFirstLast","torrentOrder","seedMinutes","torrentPriorities"]);
  if(!e||!input||Object.keys(input).some(k=>!allowed.has(k))||input.torrent!==e.source||input.infoHash!==e.metadata.infoHash||(input.queueId!==undefined&&!require("./queue-selection").validQueueId(input.queueId))||input.torrentFileBase64!==undefined||input.sourcePage!==undefined)throw Error("Review the torrent again or choose the default queue.");
  const destinationId=input.savePath===undefined?null:await resolveDestination?.(input.savePath);
  if(input.savePath!==undefined&&!destinationId)throw Error("Choose an approved destination.");
  const args={...e.args,commandId:randomUUID(),selection:w.encodeSelection(e.files.length,input.selectedFiles,input.torrentPriorities||{}),startImmediately:input.startImmediately,prioritizeFirstLast:input.prioritizeFirstLast,torrentOrder:input.torrentOrder,seedMinutes:input.seedMinutes,destinationId,...require("./queue-selection").queueOption(input.queueId)};
  if(!w.request("torrent.admission-add",args))throw Error("Invalid torrent preferences.");
  let r;const deadline=now()+20000,status={...e.args,commandId:args.commandId};
  try{r=await send("torrent.admission-add",args);}catch(error){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(error.code))throw Error("Torrent cannot be queued.");}
  current=null;
  while(!r||r.state==="pending"){if(now()>=deadline)throw Error("Torrent queue outcome uncertain. Check Downloads before retrying.");try{r=await send("torrent.admission-status",status);}catch(error){if(error.code==="NOT_FOUND")throw Error("Torrent queue outcome uncertain. Check Downloads before retrying.");}if(!r||r.state==="pending")await wait(100);}
  if(r.state!=="applied")throw Error("Torrent queue outcome uncertain. Check Downloads before retrying.");
  await refresh(r.id);return r.id;
 });}
 return {inspect,add,close:async()=>{if(pending){try{await send("torrent.admission-release",pending);}catch{}}return serial(release);}};
}
module.exports={createDesktopTorrentAdmission};
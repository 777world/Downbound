"use strict";
const {createHash,randomUUID}=require("node:crypto"),{SupervisorError}=require("./protocol"),w=require("./torrent-admission-wire");
const TTL=10*60*1000,MAX_JOBS=2,MAX_RECEIPTS=1024;
const sha=b=>createHash("sha256").update(b).digest("hex");
async function parseMetadata(bytes){
 const parse=(await import("parse-torrent")).default,p=await parse(bytes),info=p.info;
 const str=x=>ArrayBuffer.isView(x)?Buffer.from(x).toString("utf8"):null;
 if(!info||!w.component(p.name)||!/^[a-f0-9]{40}$/.test(p.infoHash)||!Number.isSafeInteger(p.length)||p.length<=0||!Number.isSafeInteger(p.pieceLength)||p.pieceLength<=0||(!ArrayBuffer.isView(info.pieces)||info.pieces.byteLength!==20*Math.ceil(p.length/p.pieceLength))||p.pieces.length!==Math.ceil(p.length/p.pieceLength)||p.pieces.length>250000||!Array.isArray(p.files)||!p.files.length||p.files.length>w.MAX_FILES)throw Error("Invalid torrent metadata");
 const raw=info.files||[info],seen=new Set(),dirs=new Set();
 if(raw.length!==p.files.length)throw Error("Invalid torrent paths");
 const files=raw.map((f,i)=>{
  const original=f["path.utf-8"]||f.path;
  const parts=info.files?(Array.isArray(original)&&original.length?[p.name,...original.map(str)]:[]):[p.name];
  if(!parts.length||!parts.every(w.component))throw Error("Unsafe torrent path");
  const path=parts.join("/"),key=path.normalize("NFC").toLowerCase(),row={index:i+1,path,name:parts.at(-1),length:f.length};
  if(!w.file(row)||seen.has(key)||dirs.has(key))throw Error("Conflicting torrent path");
  for(let j=1;j<parts.length;j++){const dir=parts.slice(0,j).join("/").normalize("NFC").toLowerCase();if(seen.has(dir))throw Error("Conflicting torrent path");dirs.add(dir);}
  seen.add(key);return row;
 });
 return {metadata:{name:p.name,infoHash:p.infoHash,length:p.length,total:files.length},files,trackers:p.announce||[]};
}
function createTorrentAdmission(manager,{epoch,now=Date.now,resolveSource=null}){
 const jobs=new Map(),receipts=new Map(),destinations=new Map();let closing=false,activeAdd=null;
 const fail=code=>{throw new SupervisorError(code);};
 const clear=e=>{clearTimeout(e.timer);e.controller?.abort();e.bytes?.fill(0);jobs.delete(e.jobId);};
 const sweep=()=>{for(const e of jobs.values())if(!e.task&&e.expires<=now())clear(e);for(const [id,d] of destinations)if(d.expires<=now())destinations.delete(id);};
 const seal=e=>({epoch,jobId:e.jobId,state:e.state,metadata:e.state==="ready"?e.parsed.metadata:null});
 const receipt=e=>({epoch,jobId:e.jobId,commandId:e.commandId,state:e.state,id:e.id});
 function handle({op,args}){
  if(!w.request(op,args))fail("INVALID_REQUEST");if(args.epoch!==epoch)fail("NOT_FOUND");sweep();
  const {jobId}=args,base={epoch,jobId},e=jobs.get(jobId);
  if(op==="torrent.admission-status"||op==="torrent.admission-add"){
   const prior=receipts.get(args.commandId);
   if(prior){if(prior.jobId!==jobId||(op==="torrent.admission-add"&&prior.fingerprint!==sha(JSON.stringify(args))))fail("INVALID_REQUEST");return receipt(prior);}
   if(op==="torrent.admission-status")fail("NOT_FOUND");
  }
  if(op==="torrent.admission-source"){
   if(e){if(e.released)fail("NOT_FOUND");if(e.sourceDigest!==sha(args.source))fail("INVALID_REQUEST");return seal(e);}
   if(!resolveSource)fail("NOT_FOUND");
   if(closing||jobs.size>=MAX_JOBS)fail("BUSY");
   const controller=new AbortController(),entry={jobId,sourceDigest:sha(args.source),state:"pending",expires:now()+TTL,controller};
   jobs.set(jobId,entry);
   entry.timer=setTimeout(()=>controller.abort(),110000);entry.timer.unref?.();
   entry.task=Promise.resolve().then(async()=>{
    try{
     const bytes=await resolveSource(args.source,{signal:controller.signal});
     controller.signal.throwIfAborted();
     if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>w.MAX_BYTES)throw Error("Invalid metadata");
     entry.bytes=bytes;entry.parsed=await parseMetadata(bytes);controller.signal.throwIfAborted();entry.state="ready";
    }catch{entry.state="rejected";entry.bytes?.fill(0);}
    finally{clearTimeout(entry.timer);entry.task=null;if(entry.released||entry.expires<=now())clear(entry);else{entry.timer=setTimeout(()=>{if(!entry.task)clear(entry);},Math.max(1,entry.expires-now()));entry.timer.unref?.();}}
   });
   return seal(entry);
  }
  if(op==="torrent.admission-open"){
   if(e){if(e.size!==args.size||e.digest!==args.sha256)fail("INVALID_REQUEST");return{...base,next:e.next};}
   if(closing||jobs.size>=MAX_JOBS)fail("BUSY");
   const entry={jobId,size:args.size,digest:args.sha256,bytes:Buffer.alloc(args.size),next:0,state:"uploading",expires:now()+TTL};entry.timer=setTimeout(()=>{if(!entry.task)clear(entry);},TTL);entry.timer.unref?.();jobs.set(jobId,entry);return{...base,next:0};
  }
  if(!e||e.released)fail("NOT_FOUND");
  if(op==="torrent.admission-release"){if(e.task){if(e.controller&&e.state==="pending"){e.released=true;e.controller.abort();return{...base,released:true};}fail("BUSY");}clear(e);return{...base,released:true};}
  if(op==="torrent.admission-chunk"){
   if(closing||e.state!=="uploading")fail("INVALID_REQUEST");
   const b=Buffer.from(args.data,"base64"),end=args.offset+b.length;
   if(end>e.size||args.offset>e.next||(args.offset<e.next&&(end>e.next||!e.bytes.subarray(args.offset,end).equals(b))))fail("INVALID_REQUEST");
   if(args.offset===e.next){b.copy(e.bytes,args.offset);e.next=end;}return{...base,next:e.next};
  }
  if(op==="torrent.admission-seal"){
   if(e.state==="uploading"){
    if(closing||e.next!==e.size||sha(e.bytes)!==e.digest)fail("INVALID_REQUEST");e.state="pending";
    e.task=Promise.resolve().then(async()=>{try{e.parsed=await parseMetadata(e.bytes);e.state="ready";}catch{e.state="rejected";e.bytes.fill(0);}finally{e.task=null;if(e.expires<=now())clear(e);}});
   }return seal(e);
  }
  if(e.state!=="ready")fail("INVALID_REQUEST");
  if(op==="torrent.admission-page"){
   const total=e.parsed.files.length;if(args.offset>total)fail("INVALID_REQUEST");const files=[];
   for(let i=args.offset;i<total&&files.length<w.PAGE;i++){const f=e.parsed.files[i],candidate={...base,offset:args.offset,next:i+1,total,files:[...files,f]};if(Buffer.byteLength(JSON.stringify(candidate))>7600)break;files.push(f);}
   return{...base,offset:args.offset,next:args.offset+files.length,total,files};
  }
  if(closing||activeAdd||e.task||receipts.size>=MAX_RECEIPTS)fail("BUSY");
  if(!require("./queue-selection").queueExists(manager,args.queueId))fail("INVALID_REQUEST");
  const selected=w.decodeSelection(e.parsed.files.length,args.selection);if(!selected)fail("INVALID_REQUEST");
  const dest=args.destinationId===null?null:destinations.get(args.destinationId);if(args.destinationId!==null&&!dest)fail("NOT_FOUND");
  const {metadata,trackers}=e.parsed;
  // The source identity is derived from checked metadata, never a supplied path.
  if([...manager.items.values()].some(i=>i.kind==="torrent"&&!["failed","cancelled"].includes(i.status)&&i.infoHash?.toLowerCase()===metadata.infoHash))fail("INVALID_REQUEST");
  const r={jobId,commandId:args.commandId,fingerprint:sha(JSON.stringify(args)),state:"pending",id:null};receipts.set(r.commandId,r);
  if(dest)destinations.delete(args.destinationId);
  activeAdd=e.task=Promise.resolve().then(async()=>{
   try{
    const id=await manager.addTorrent({torrent:"magnet:?xt=urn:btih:"+metadata.infoHash,torrentFileBase64:e.bytes.toString("base64"),torrentName:metadata.name,infoHash:metadata.infoHash,torrentTrackers:trackers,...selected,startImmediately:args.startImmediately,prioritizeFirstLast:args.prioritizeFirstLast,torrentOrder:args.torrentOrder,seedMinutes:args.seedMinutes,...require("./queue-selection").queueOption(args.queueId),...(dest?{savePath:dest.path}:{} )});
    if(!manager.items.has(id)||manager.items.get(id).kind!=="torrent")throw Error("Unconfirmed torrent");r.id=id;r.state="applied";
   }catch{r.state="uncertain";}finally{e.task=null;activeAdd=null;clear(e);}
  });
  return receipt(r);
 }
 return {handle,
  // Trusted owner-only callback after native destination approval. No wire path.
  approveDestination(path){if(closing||typeof path!=="string"||!require("node:path").isAbsolute(path))throw Error("Invalid approved destination");sweep();if(destinations.size>=8)fail("BUSY");const id=randomUUID();destinations.set(id,{path,expires:now()+TTL});return id;},
  async close(){closing=true;for(const e of jobs.values())if(e.state==="pending")e.controller?.abort();await Promise.all([...jobs.values()].map(e=>e.task));for(const e of jobs.values())clear(e);destinations.clear();}
 };
}
module.exports={createTorrentAdmission,parseMetadata};
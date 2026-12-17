"use strict";
const MAX_BYTES=16*1024*1024,CHUNK=4096,MAX_FILES=8192,PAGE=12;
const uuid=x=>typeof x==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const exact=(x,ks)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const int=(x,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const hash=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
const digest=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
function b64(x,max){return typeof x==="string"&&x.length<=Math.ceil(max/3)*4&&x.length>0&&Buffer.from(x,"base64").toString("base64")===x&&Buffer.from(x,"base64").length<=max;}
function component(x){return typeof x==="string"&&x.length>0&&x.length<=255&&!/[<>:"/\\|?*\x00-\x1f\x7f\uFFFD]/.test(x)&&!/[. ]$/.test(x)&&!/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(x)&&!/^\.downbound/i.test(x);}
function relative(x){return typeof x==="string"&&x.length<=512&&x.split("/").every(component);}
function file(x){return exact(x,["index","path","name","length"])&&int(x.index,MAX_FILES)&&x.index>0&&relative(x.path)&&component(x.name)&&x.path.split("/").at(-1)===x.name&&int(x.length);}
function request(op,a){
 if(op==="torrent.admission-source")return exact(a,["epoch","jobId","source"])&&uuid(a.epoch)&&uuid(a.jobId)&&!!require("./torrent-source").sourceKind(a.source);
 if(op==="torrent.admission-open")return exact(a,["epoch","jobId","size","sha256"])&&uuid(a.epoch)&&uuid(a.jobId)&&int(a.size,MAX_BYTES)&&a.size>0&&digest(a.sha256);
 if(op==="torrent.admission-chunk")return exact(a,["epoch","jobId","offset","data"])&&uuid(a.epoch)&&uuid(a.jobId)&&int(a.offset,MAX_BYTES)&&b64(a.data,CHUNK);
 if(["torrent.admission-seal","torrent.admission-release"].includes(op))return exact(a,["epoch","jobId"])&&uuid(a.epoch)&&uuid(a.jobId);
 if(op==="torrent.admission-page")return exact(a,["epoch","jobId","offset"])&&uuid(a.epoch)&&uuid(a.jobId)&&int(a.offset,MAX_FILES);
 if(op==="torrent.admission-add")return exact(a,["epoch","jobId","commandId","selection","startImmediately","prioritizeFirstLast","torrentOrder","seedMinutes","destinationId",...require("./queue-selection").queueKeys(a)])&&require("./queue-selection").validQueueOption(a)&&[a.epoch,a.jobId,a.commandId].every(uuid)&&b64(a.selection,MAX_FILES/4)&&typeof a.startImmediately==="boolean"&&typeof a.prioritizeFirstLast==="boolean"&&["rarest","sequential"].includes(a.torrentOrder)&&[0,5,15,60].includes(a.seedMinutes)&&(a.destinationId===null||uuid(a.destinationId));
 if(op==="torrent.admission-status")return exact(a,["epoch","jobId","commandId"])&&[a.epoch,a.jobId,a.commandId].every(uuid);
 return false;
}
function result(op,r){
 if(!r||!uuid(r.epoch)||!uuid(r.jobId))return false;
 if(["torrent.admission-open","torrent.admission-chunk"].includes(op))return exact(r,["epoch","jobId","next"])&&int(r.next,MAX_BYTES);
 if(op==="torrent.admission-release")return exact(r,["epoch","jobId","released"])&&r.released===true;
 if(["torrent.admission-seal","torrent.admission-source"].includes(op))return exact(r,["epoch","jobId","state","metadata"])&&["pending","ready","rejected"].includes(r.state)&&(r.state==="ready"?exact(r.metadata,["name","infoHash","length","total"])&&component(r.metadata.name)&&hash(r.metadata.infoHash)&&int(r.metadata.length)&&int(r.metadata.total,MAX_FILES)&&r.metadata.total>0:r.metadata===null);
 if(op==="torrent.admission-page")return exact(r,["epoch","jobId","offset","next","total","files"])&&[r.offset,r.next,r.total].every(n=>int(n,MAX_FILES))&&r.offset<=r.next&&r.next<=r.total&&Array.isArray(r.files)&&r.files.length<=PAGE&&r.next===r.offset+r.files.length&&(r.next>r.offset||r.next===r.total)&&r.files.every((f,i)=>file(f)&&f.index===r.offset+i+1);
 if(["torrent.admission-add","torrent.admission-status"].includes(op))return exact(r,["epoch","jobId","commandId","state","id"])&&uuid(r.commandId)&&["pending","applied","rejected","uncertain"].includes(r.state)&&(r.state==="applied"?uuid(r.id):r.id===null);
 return false;
}
function encodeSelection(total,indices,priorities={}){
 if(!int(total,MAX_FILES)||total===0||!Array.isArray(indices)||!indices.length||new Set(indices).size!==indices.length||indices.some(i=>!int(i,total)||i<1)||!priorities||Object.getPrototypeOf(priorities)!==Object.prototype||Object.entries(priorities).some(([i,p])=>!(/^[1-9]\d*$/.test(i)&&int(Number(i),total)&&[0,1,2].includes(p))))throw Error("Invalid file selection.");
 const b=Buffer.alloc(Math.ceil(total/4));for(const i of indices)b[(i-1)>>2]|=((priorities[i]??0)+1)<<(((i-1)%4)*2);return b.toString("base64");
}
function decodeSelection(total,value){
 if(!b64(value,MAX_FILES/4))return null;const b=Buffer.from(value,"base64");if(b.length!==Math.ceil(total/4))return null;
 const selectedFiles=[],torrentPriorities={};for(let i=0;i<b.length*4;i++){const n=(b[i>>2]>>((i%4)*2))&3;if(i>=total){if(n)return null;}else if(n){selectedFiles.push(i+1);if(n>1)torrentPriorities[i+1]=n-1;}}
 return selectedFiles.length?{selectedFiles,torrentPriorities}:null;
}
module.exports={request,result,component,relative,file,encodeSelection,decodeSelection,MAX_BYTES,CHUNK,MAX_FILES,PAGE};
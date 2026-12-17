"use strict";
const {createLibrary,readLibrary,MAX_ROWS,MAX_PAGE}=require("./library");
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const states=new Set(["queued","pending","connecting","downloading","processing","seeding","paused","retrying","completed","failed","cancelled"]);
const categories=new Set(["Video","Audio","Images","Documents","Archives","Applications","Torrents","Other"]);
const stages=new Set(["metadata","seeding","verifying","publishing","analyzing","video","audio","media","segment","preparing","merging","remuxing","finalizing","saving","trimming","subtitles","completed"]);
const num=n=>typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER;
const int=n=>num(n)&&Number.isSafeInteger(n);
const name=n=>typeof n==="string"&&n.length>0&&n.length<=255&&!/[\\/\x00-\x1f\x7f]|magnet:|https?:|[?&](?:token|sig|key)=/i.test(n);
const keys=["id","kind","category","filename","createdAt","status","downloadedSize","totalSize","speed","queueId","stage","stageProgress","approximateSize","uploadSpeed","peers","seeds","seedRemaining"];
function validRow(r){
 return exact(r,keys)&&uuid(r.id)&&["file","media","torrent"].includes(r.kind)&&categories.has(r.category)&&(r.kind==="torrent"?r.category==="Torrents":r.kind==="media"?["Audio","Video","Documents"].includes(r.category):r.category!=="Torrents")&&name(r.filename)&&typeof r.createdAt==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(r.createdAt)&&Number.isFinite(Date.parse(r.createdAt))&&states.has(r.status)&&[r.downloadedSize,r.totalSize,r.speed,r.uploadSpeed].every(num)&&[r.peers,r.seeds,r.seedRemaining].every(int)&&(r.queueId==="default"||uuid(r.queueId))&&(r.stage===null||stages.has(r.stage))&&(r.stageProgress===null||num(r.stageProgress)&&r.stageProgress<=100)&&typeof r.approximateSize==="boolean"&&(r.kind==="torrent"||[r.uploadSpeed,r.peers,r.seeds,r.seedRemaining].every(n=>n===0));
}
function project(item,manager){
 if(!item||!["file","media","torrent"].includes(item.kind)||item.privateSession||item.sessionRequired||item.sessionHeaders||item.networkPolicy||item.playbackRequired||item.playbackUrl||item.browserPayloadPath||item.returnedToBrowser||Object.keys(item.headers||{}).some(k=>/^(authorization|cookie|proxy-authorization)$/i.test(k)))return null;
 if(require("./browser-transfer-policy").isBrowser(item)&&!require("./browser-transfer-policy").eligibleBrowser(item,manager))return null;
 // Do not export MEGA share metadata or URL-credential transfers.
 if(item.kind==="file"||item.kind==="media"){
  try{const u=new URL(item.url);if(u.username||u.password||require("../engine/mega-links").isMegaShare(item.url))return null;}catch{if(item.url)return null;}
 }
 const n=x=>num(x)?x:0,t=item.kind==="torrent";
 const r={id:item.id,kind:item.kind,category:t?"Torrents":item.kind==="media"?item.media?.type==="subtitle"?"Documents":item.media?.audioOnly?"Audio":"Video":categories.has(item.category)&&item.category!=="Torrents"?item.category:"Other",filename:name(item.filename)?item.filename:"Transfer",createdAt:item.createdAt,status:item.status,downloadedSize:n(item.downloadedSize),totalSize:n(item.totalSize),speed:n(item.speed),queueId:uuid(item.queueId)?item.queueId:"default",stage:stages.has(item.stage)?item.stage:null,stageProgress:num(item.stageProgress)&&item.stageProgress<=100?item.stageProgress:null,approximateSize:item.approximateSize===true,uploadSpeed:t?n(item.uploadSpeed):0,peers:t?Math.floor(n(item.peers)):0,seeds:t?Math.floor(n(item.seeds)):0,seedRemaining:t?Math.floor(n(item.seedRemaining)):0};
 return validRow(r)?r:null;
}
const queueRow=r=>exact(r,["id","name"])&&(r.id==="default"||uuid(r.id))&&typeof r.name==="string"&&r.name.length>0&&Array.from(r.name).length<=64&&!/[\x00-\x1f\x7f-\x9f]|https?:|magnet:|[?&](?:token|sig|key)=/i.test(r.name);
function validRequest(op,a){
 if(op.startsWith("unified.queues-"))return validRequest(op.replace("unified.queues-","unified."),a)&&["unified.queues-open","unified.queues-page","unified.queues-close"].includes(op);
 if(op==="unified.open"||op==="unified.summary")return exact(a,[]);
 if(op==="unified.get")return exact(a,["id"])&&uuid(a.id);
 if(op==="unified.close")return exact(a,["token"])&&uuid(a.token);
 if(op==="unified.page")return exact(a,["token","offset"])&&uuid(a.token)&&int(a.offset)&&a.offset<=MAX_ROWS;
 return false;
}
function validResult(op,r){
 if(["unified.queues-open","unified.queues-close"].includes(op))return validResult(op.replace("unified.queues-","unified."),r)&&(op!=="unified.queues-open"||r.total<=100);
 if(op==="unified.queues-page")return exact(r,["token","total","offset","next","rows"])&&uuid(r.token)&&[r.total,r.offset,r.next].every(n=>int(n)&&n<=100)&&r.offset<=r.next&&r.next<=r.total&&Array.isArray(r.rows)&&r.rows.length<=MAX_PAGE&&r.next===r.offset+r.rows.length&&(r.next>r.offset||r.next===r.total)&&r.rows.every(queueRow);
 if(op==="unified.get")return validRow(r);
 if(op==="unified.open")return exact(r,["token","total"])&&uuid(r.token)&&int(r.total)&&r.total<=MAX_ROWS;
 if(op==="unified.close")return exact(r,["closed"])&&r.closed===true;
 if(op==="unified.page")return exact(r,["token","total","offset","next","rows"])&&uuid(r.token)&&[r.total,r.offset,r.next].every(n=>int(n)&&n<=MAX_ROWS)&&r.offset<=r.next&&r.next<=r.total&&Array.isArray(r.rows)&&r.rows.length<=MAX_PAGE&&r.next===r.offset+r.rows.length&&(r.next>r.offset||r.next===r.total)&&r.rows.every(validRow);
 if(op==="unified.summary")return exact(r,["total","file","media","torrent","active","paused","completed","failed"])&&Object.values(r).every(int)&&r.file+r.media+r.torrent===r.total&&r.active+r.paused+r.completed+r.failed<=r.total;
 return false;
}
function matches(op,r,a){return op==="unified.get"?r.id===a.id:["unified.page","unified.queues-page"].includes(op)?r.token===a.token&&r.offset===a.offset:true;}
function createUnifiedLibrary(manager,ErrorType,{listQueues=null}={}){
 const rows=()=>{const out=[];for(const item of manager.items.values()){const r=project(item,manager);if(r){out.push(r);if(out.length>MAX_ROWS)throw new ErrorType("UNAVAILABLE");}}return out;};
 const library=createLibrary({ErrorType,readRows:()=>rows().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id))});
 const queues=listQueues?createLibrary({ErrorType,readRows:()=>{
  const result=listQueues();if(!Array.isArray(result)||result.length>100)throw new ErrorType("UNAVAILABLE");
  const seen=new Set(),out=[];for(const q of result){const r={id:q.id,name:q.name};if(!queueRow(r)||seen.has(r.id))throw new ErrorType("UNAVAILABLE");seen.add(r.id);out.push(r);}return out;
 }}):null;
 return req=>{
  if(req.op.startsWith("unified.queues-")){if(!queues)throw new ErrorType("NOT_FOUND");if(!validRequest(req.op,req.args))throw new ErrorType("INVALID_REQUEST");return queues({...req,op:req.op.replace("unified.queues-","library.")});}
  if(!validRequest(req.op,req.args))throw new ErrorType("INVALID_REQUEST");
  if(req.op==="unified.get"){const r=project(manager.items.get(req.args.id),manager);if(!r)throw new ErrorType("NOT_FOUND");return r;}
  if(req.op==="unified.summary"){const r={total:0,file:0,media:0,torrent:0,active:0,paused:0,completed:0,failed:0};for(const row of rows()){r.total++;r[row.kind]++;if(["connecting","downloading","processing","seeding"].includes(row.status))r.active++;else if(["paused","completed","failed"].includes(row.status))r[row.status]++;}return r;}
  return library({...req,op:req.op.replace("unified.","library.")});
 };
}
async function readUnifiedLibrary(request){return readLibrary((op,args)=>request(op.replace("library.","unified."),args));}
async function readUnifiedQueues(request){return readLibrary((op,args)=>request(op.replace("library.","unified.queues-"),args));}
module.exports={readUnifiedQueues,validRequest,validResult,matches,validRow,project,createUnifiedLibrary,readUnifiedLibrary};
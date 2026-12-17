"use strict";
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(x,keys)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const states=new Set(["queued","pending","connecting","downloading","processing","seeding","paused","retrying","completed","failed","cancelled"]);
const actions=new Set(["pause","resume","cancel","finish-seeding"]);
const finite=n=>typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER;
const integer=n=>finite(n)&&Number.isSafeInteger(n);
function validMap(m){
 if(m===null)return true;
 if(!exact(m,["total","verified","cells"])||!integer(m.total)||m.total<1||m.total>250000||!integer(m.verified)||m.verified>m.total||!Array.isArray(m.cells)||m.cells.length!==Math.min(m.total,128))return false;
 let total=0,verified=0;
 for(const [i,c] of m.cells.entries()){
  const count=Math.floor((i+1)*m.total/m.cells.length)-Math.floor(i*m.total/m.cells.length);
  if(!exact(c,["total","verified"])||c.total!==count||!integer(c.verified)||c.verified>c.total)return false;
  total+=c.total;verified+=c.verified;
 }
 return total===m.total&&verified===m.verified;
}
function validRequest(op,a){
 if(op.startsWith("torrent.admission-"))return require("./torrent-admission-wire").request(op,a);
 if(op==="torrent.info")return exact(a,[]);
 if(op==="torrent.get")return exact(a,["epoch","id"])&&uuid(a.epoch)&&uuid(a.id);
 if(op==="torrent.pieces")return exact(a,["epoch","id","queryId"])&&[a.epoch,a.id,a.queryId].every(uuid);
 if(op==="torrent.submit")return exact(a,["epoch","id","commandId","action","expected"])&&[a.epoch,a.id,a.commandId].every(uuid)&&actions.has(a.action)&&states.has(a.expected);
 if(op==="torrent.status")return exact(a,["epoch","commandId"])&&uuid(a.epoch)&&uuid(a.commandId);
 return false;
}
function validResult(op,r){
 if(op.startsWith("torrent.admission-"))return require("./torrent-admission-wire").result(op,r);
 if(op==="torrent.info")return exact(r,["epoch"])&&uuid(r.epoch);
 if(op==="torrent.get")return exact(r,["epoch","id","kind","category","filename","createdAt","status","downloadedSize","totalSize","speed","uploadSpeed","peers","seeds","stage","seedRemaining"])&&uuid(r.epoch)&&uuid(r.id)&&r.kind==="torrent"&&r.category==="Torrents"&&typeof r.filename==="string"&&r.filename.length>0&&r.filename.length<=255&&!/[\\/\x00-\x1f\x7f]|magnet:|https?:|[?&](?:token|sig|key)=/i.test(r.filename)&&typeof r.createdAt==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(r.createdAt)&&Number.isFinite(Date.parse(r.createdAt))&&states.has(r.status)&&[r.downloadedSize,r.totalSize,r.speed,r.uploadSpeed].every(finite)&&[r.peers,r.seeds,r.seedRemaining].every(integer)&&(r.stage===null||["metadata","seeding","verifying","publishing"].includes(r.stage));
 if(op==="torrent.pieces")return exact(r,["epoch","id","queryId","state","map"])&&[r.epoch,r.id,r.queryId].every(uuid)&&["pending","ready"].includes(r.state)&&(r.state==="pending"?r.map===null:validMap(r.map));
 if(["torrent.submit","torrent.status"].includes(op))return exact(r,["epoch","id","commandId","action","state"])&&[r.epoch,r.id,r.commandId].every(uuid)&&actions.has(r.action)&&["pending","applied","rejected","uncertain"].includes(r.state);
 return false;
}
function matches(op,r,a){return op==="torrent.info"||r.epoch===a.epoch&&(!Object.hasOwn(a,"jobId")||r.jobId===a.jobId)&&(!Object.hasOwn(a,"offset")||op!=="torrent.admission-page"||r.offset===a.offset)&&(!Object.hasOwn(a,"id")||r.id===a.id)&&(!Object.hasOwn(a,"queryId")||r.queryId===a.queryId)&&(!Object.hasOwn(a,"commandId")||r.commandId===a.commandId)&&(!Object.hasOwn(a,"action")||r.action===a.action);}
module.exports={validRequest,validResult,matches,validMap};
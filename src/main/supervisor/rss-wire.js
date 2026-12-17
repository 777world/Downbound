"use strict";
const {feedUrl}=require("../engine/TorrentFeed");
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const int=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const safeText=(s,max)=>typeof s==="string"&&s.length>0&&s.length<=max&&!/[\x00-\x1f\x7f]|https?:|magnet:|[?&](?:token|sig|key)=/i.test(s);
const url=s=>{try{return typeof s==="string"&&Buffer.byteLength(s)<=2048&&!new URL(s).search&&feedUrl(s)===new URL(s).href;}catch{return false;}};
const terms=a=>Array.isArray(a)&&a.length<=20&&a.every(s=>safeText(s,100)&&s.trim().length>=2);
const rule=r=>exact(r,["include","exclude","maxPerPoll"])&&terms(r.include)&&r.include.length>0&&terms(r.exclude)&&int(r.maxPerPoll,10)&&r.maxPerPoll>0;
const config=c=>exact(c,["url","rule","intervalMinutes",...(c&&Object.hasOwn(c,"label")?["label"]:[])])&&url(c.url)&&rule(c.rule)&&int(c.intervalMinutes,1440)&&c.intervalMinutes>=5&&(!Object.hasOwn(c,"label")||safeText(c.label,80))&&Buffer.byteLength(JSON.stringify(c))<=5500;
const result=r=>exact(r,["at","baseline","queued","uncertain"])&&typeof r.at==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(r.at)&&Number.isFinite(Date.parse(r.at))&&typeof r.baseline==="boolean"&&int(r.queued,10)&&int(r.uncertain,10)&&r.queued+r.uncertain<=10;
const row=r=>exact(r,["id","url","label","rule","intervalMinutes","enabled","result","error"])&&uuid(r.id)&&config({url:r.url,label:r.label,rule:r.rule,intervalMinutes:r.intervalMinutes})&&typeof r.enabled==="boolean"&&(r.result===null||result(r.result))&&(r.error===null||r.error==="Feed check failed. Review the URL and connection.");
const preview=r=>exact(r,["title","matched","key"])&&safeText(r.title,300)&&typeof r.matched==="boolean"&&typeof r.key==="string"&&/^[0-9a-f]{40}$/.test(r.key);
const actions=["add","enable","remove","preview","poll"];
function validRequest(op,a){
 if(["rss.info","rss.open"].includes(op))return exact(a,[]);
 if(op==="rss.page")return exact(a,["token","offset"])&&uuid(a.token)&&int(a.offset,8);
 if(op==="rss.close")return exact(a,["token"])&&uuid(a.token);
 if(["rss.status","rss.preview-release"].includes(op))return exact(a,["epoch","commandId"])&&uuid(a.epoch)&&uuid(a.commandId);
 if(op==="rss.preview-page")return exact(a,["epoch","commandId","offset"])&&uuid(a.epoch)&&uuid(a.commandId)&&int(a.offset,100);
 if(op==="rss.submit"){
  const k=a?.action;
  return actions.includes(k)&&exact(a,["epoch","commandId","action",...(k==="add"?["config"]:["id",...(k==="enable"?["enabled"]:[])])])&&uuid(a.epoch)&&uuid(a.commandId)&&(k==="add"?config(a.config):uuid(a.id)&&(k!=="enable"||typeof a.enabled==="boolean"));
 }
 return false;
}
function validResult(op,r){
 if(op==="rss.info")return exact(r,["epoch"])&&uuid(r.epoch);
 if(op==="rss.open")return exact(r,["token","total"])&&uuid(r.token)&&int(r.total,8);
 if(op==="rss.close")return exact(r,["closed"])&&r.closed===true;
 if(op==="rss.page")return exact(r,["token","total","offset","next","rows"])&&uuid(r.token)&&[r.total,r.offset,r.next].every(n=>int(n,8))&&r.offset<=r.next&&r.next<=r.total&&Array.isArray(r.rows)&&r.next===r.offset+r.rows.length&&(r.next>r.offset||r.next===r.total)&&r.rows.every(row);
 if(op==="rss.preview-release")return exact(r,["epoch","commandId","released"])&&uuid(r.epoch)&&uuid(r.commandId)&&r.released===true;
 if(op==="rss.preview-page")return exact(r,["epoch","commandId","total","offset","next","rows"])&&uuid(r.epoch)&&uuid(r.commandId)&&[r.total,r.offset,r.next].every(n=>int(n,100))&&r.offset<=r.next&&r.next<=r.total&&Array.isArray(r.rows)&&r.rows.length<=12&&r.next===r.offset+r.rows.length&&(r.next>r.offset||r.next===r.total)&&r.rows.every(preview);
 if(["rss.submit","rss.status"].includes(op))return exact(r,["epoch","commandId","action","state","value"])&&uuid(r.epoch)&&uuid(r.commandId)&&actions.includes(r.action)&&["pending","applied","uncertain"].includes(r.state)&&(r.state!=="applied"?r.value===null:r.action==="preview"?int(r.value,100):r.action==="poll"?result(r.value):r.action==="remove"?r.value===true:uuid(r.value));
 return false;
}
function matches(op,r,a){return (!Object.hasOwn(a,"epoch")||r.epoch===a.epoch)&&(!Object.hasOwn(a,"commandId")||r.commandId===a.commandId)&&(!Object.hasOwn(a,"action")||r.action===a.action)&&(!Object.hasOwn(a,"offset")||r.offset===a.offset)&&(!Object.hasOwn(a,"token")||op==="rss.close"||r.token===a.token);}
module.exports={validRequest,validResult,matches,row,preview,safeText};
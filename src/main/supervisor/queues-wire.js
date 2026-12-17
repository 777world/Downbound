"use strict";
const {validQueueId}=require("./queue-selection"),{validateQueueSettings}=require("../database/download-queues-repo");
const uuid=x=>x!=="default"&&validQueueId(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const int=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const name=x=>typeof x==="string"&&x.trim().length>0&&Array.from(x).length<=64&&!/[\x00-\x1f\x7f-\x9f]|https?:|magnet:|[?&](?:token|sig|key)=/i.test(x);
const settingsKeys=["priority","maxConcurrentDownloads","speedLimit","scheduleEnabled","scheduleStartMinute","scheduleEndMinute","organizeByType","automaticProgression"];
const categories=["Video","Audio","Images","Documents","Archives","Applications","Torrents","Other"];
function settings(s,complete=false){
 if(!s||Object.getPrototypeOf(s)!==Object.prototype||!Object.keys(s).length||Object.keys(s).some(k=>!settingsKeys.includes(k))||complete&&Object.keys(s).length!==settingsKeys.length)return false;
 try{validateQueueSettings(s);return true;}catch{return false;}
}
function destination(d){return exact(d,["root","rules"])&&uuid(d.root)&&d.rules&&Object.getPrototypeOf(d.rules)===Object.prototype&&Object.keys(d.rules).length<=8&&Object.entries(d.rules).every(([k,v])=>categories.includes(k)&&uuid(v));}
const actions=["create","rename","update","delete","move","pause","resume","start-next"];
const date=x=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x));
const row=r=>exact(r,["id","name","paused","settings","createdAt","updatedAt"])&&validQueueId(r.id)&&name(r.name)&&typeof r.paused==="boolean"&&settings(r.settings,true)&&date(r.createdAt)&&date(r.updatedAt);
function validRequest(op,a){
 if(["queues.info","queues.open"].includes(op))return exact(a,[]);
 if(op==="queues.page")return exact(a,["token","offset"])&&uuid(a.token)&&int(a.offset,100);
 if(op==="queues.close")return exact(a,["token"])&&uuid(a.token);
 if(op==="queues.status")return exact(a,["epoch","commandId"])&&uuid(a.epoch)&&uuid(a.commandId);
 if(op!=="queues.submit"||!actions.includes(a?.action))return false;
 const k=a.action;
 if(!exact(a,["epoch","commandId","action",...(k==="create"?["name"]:["id",...(k==="rename"?["name"]:k==="update"?["settings",...(Object.hasOwn(a,"destination")?["destination"]:[])]:k==="move"?["downloadIds"]:[])])])||!uuid(a.epoch)||!uuid(a.commandId))return false;
 if(k==="create")return name(a.name);
 if(!validQueueId(a.id))return false;
 if(k==="rename")return name(a.name);
 if(k==="update")return settings(a.settings)&&(!Object.hasOwn(a,"destination")||destination(a.destination));
 if(k==="move")return Array.isArray(a.downloadIds)&&a.downloadIds.length>0&&a.downloadIds.length<=128&&new Set(a.downloadIds).size===a.downloadIds.length&&a.downloadIds.every(uuid);
 return k!=="delete"||a.id!=="default";
}
function validResult(op,r){
 if(op==="queues.info")return exact(r,["epoch"])&&uuid(r.epoch);
 if(op==="queues.open")return exact(r,["token","total"])&&uuid(r.token)&&int(r.total,100);
 if(op==="queues.close")return exact(r,["closed"])&&r.closed===true;
 if(op==="queues.page")return exact(r,["token","total","offset","next","rows"])&&uuid(r.token)&&[r.total,r.offset,r.next].every(n=>int(n,100))&&r.offset<=r.next&&r.next<=r.total&&Array.isArray(r.rows)&&r.next===r.offset+r.rows.length&&(r.next>r.offset||r.next===r.total)&&r.rows.every(row);
 if(!["queues.submit","queues.status"].includes(op)||!exact(r,["epoch","commandId","action","state","value"])||!uuid(r.epoch)||!uuid(r.commandId)||!actions.includes(r.action)||!["pending","applied","rejected","uncertain"].includes(r.state))return false;
 if(r.state!=="applied")return r.value===null;
 const v=r.value;
 if(["create","rename","update"].includes(r.action))return row(v);
 if(r.action==="delete")return exact(v,["deleted","moved"])&&typeof v.deleted==="boolean"&&int(v.moved,25000);
 if(r.action==="move")return int(v,128);
 if(r.action==="start-next")return typeof v==="boolean";
 const key=r.action==="pause"?"paused":"resumed";
 return exact(v,[key,"total","failed"])&&[v[key],v.total,v.failed].every(n=>int(n,25000))&&v[key]+v.failed===v.total;
}
function matches(op,r,a){return (!Object.hasOwn(a,"epoch")||r.epoch===a.epoch)&&(!Object.hasOwn(a,"commandId")||r.commandId===a.commandId)&&(!Object.hasOwn(a,"action")||r.action===a.action)&&(!Object.hasOwn(a,"offset")||r.offset===a.offset)&&(!Object.hasOwn(a,"token")||op==="queues.close"||r.token===a.token);}
module.exports={validRequest,validResult,matches,row,settingsKeys};
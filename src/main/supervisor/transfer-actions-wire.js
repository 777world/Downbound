"use strict";
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const actions=["pause","resume","retry","cancel","undo","finish-seeding","pause-many","resume-many"];
const states=["queued","connecting","downloading","processing","paused","retrying","failed","cancelled","completed","seeding"];
const int=(x,max)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const target=t=>exact(t,["id","expected"])&&uuid(t.id)&&states.includes(t.expected);
function validRequest(op,a){
 if(op==="actions.info")return exact(a,[]);
 if(op==="actions.status")return exact(a,["epoch","commandId"])&&uuid(a.epoch)&&uuid(a.commandId);
 if(op!=="actions.submit"||!actions.includes(a?.action))return false;
 const many=a.action.endsWith("-many");
 return exact(a,["epoch","commandId","action",...(many?["targets"]:["id","expected",...(a.action==="undo"?["undoToken"]:[])])])&&uuid(a.epoch)&&uuid(a.commandId)&&(many?Array.isArray(a.targets)&&a.targets.length>0&&a.targets.length<=64&&a.targets.every(target)&&new Set(a.targets.map(t=>t.id)).size===a.targets.length:uuid(a.id)&&states.includes(a.expected)&&(a.action!=="undo"||uuid(a.undoToken)));
}
function validResult(op,r){
 if(op==="actions.info")return exact(r,["epoch"])&&uuid(r.epoch);
 if(!["actions.submit","actions.status"].includes(op)||!r||!actions.includes(r.action))return false;
 const many=r.action.endsWith("-many");
 if(!exact(r,["epoch","commandId","action","state","value",...(many?[]:["id"])])||!uuid(r.epoch)||!uuid(r.commandId)||!["pending","applied","rejected","uncertain"].includes(r.state)||!many&&!uuid(r.id))return false;
 if(r.state!=="applied")return r.value===null;
 if(many)return exact(r.value,["count","total","failed"])&&[r.value.count,r.value.total,r.value.failed].every(n=>int(n,64))&&r.value.count+r.value.failed===r.value.total&&r.value.total>0;
 if(r.action==="pause")return exact(r.value,["paused","token"])&&r.value.paused===true&&(r.value.token===null||uuid(r.value.token));
 return r.value===true;
}
function matches(op,r,a){return(!Object.hasOwn(a,"epoch")||r.epoch===a.epoch)&&(!Object.hasOwn(a,"commandId")||r.commandId===a.commandId)&&(!Object.hasOwn(a,"action")||r.action===a.action)&&(!Object.hasOwn(a,"id")||r.id===a.id)&&(!Object.hasOwn(a,"targets")||r.state!=="applied"||r.value.total===a.targets.length);}
module.exports={validRequest,validResult,matches};
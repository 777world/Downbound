"use strict";
const {browsers}=require("../browser-integration/catalog");
const ids=browsers.map(b=>b.id),known=new Set(ids);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const integer=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
function projectStatus(bridge){
 const status=bridge.status(),counts=new Map();
 for(const s of status.sessions||[])if(known.has(s.browserId))counts.set(s.browserId,Math.min(1000,(counts.get(s.browserId)||0)+1));
 const sessions=ids.filter(id=>counts.has(id)).map(browserId=>({browserId,count:counts.get(browserId)}));
 return{running:status.running===true,enabled:status.enabled===true,protocol:2,clients:sessions.reduce((n,s)=>n+s.count,0),sessions,error:status.error?"Browser bridge unavailable.":null};
}
function validResult(r){return exact(r,["running","enabled","protocol","clients","sessions","error"])&&typeof r.running==="boolean"&&typeof r.enabled==="boolean"&&r.protocol===2&&integer(r.clients,9000)&&Array.isArray(r.sessions)&&r.sessions.length<=ids.length&&r.sessions.every(s=>exact(s,["browserId","count"])&&known.has(s.browserId)&&integer(s.count,1000)&&s.count>0)&&new Set(r.sessions.map(s=>s.browserId)).size===r.sessions.length&&r.clients===r.sessions.reduce((n,s)=>n+s.count,0)&&(r.error===null||r.error==="Browser bridge unavailable.");}
module.exports={projectStatus,validResult};
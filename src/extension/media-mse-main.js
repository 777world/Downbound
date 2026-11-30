(() => {
"use strict";
// Main-world metadata only. Never read credentials, keys, media payload copies,
// or modify source bytes. Observations are advisory until corroborated by the
// isolated extension and are not sufficient to authorize a download.
if(typeof MediaSource!=="function"||typeof SourceBuffer!=="function")return;
let enabled=false;
let bytes=new WeakMap(),sources=new WeakMap(),buffers=new WeakMap(); const blobs=new Map();
const MAX_BLOBS=60,MAX_TRACKS=12,MAX_URLS=32,MAX_URL=8192;
const clean=raw=>{try{if(typeof raw!=="string"||raw.length>MAX_URL)return null;const u=new URL(raw);if(!["http:","https:"].includes(u.protocol)||u.username||u.password)return null;u.hash="";return u.href}catch{return null}};
function wrap(obj,key,fn){
 const desc=Object.getOwnPropertyDescriptor(obj,key);
 if(!desc||typeof desc.value!=="function"||!desc.configurable)return;
 const original=desc.value;
 try{Object.defineProperty(obj,key,{...desc,value:function(...args){return fn.call(this,original,args)}})}catch{}
}
function state(ms){let s=sources.get(ms);if(!s){s={tracks:new Map()};sources.set(ms,s)}return s}
function remember(blob,ms){if(!enabled||typeof blob!=="string"||!blob.startsWith("blob:"))return;blobs.delete(blob);blobs.set(blob,new WeakRef(ms));while(blobs.size>MAX_BLOBS)blobs.delete(blobs.keys().next().value)}
if(typeof WeakRef!=="function")return;
wrap(URL,"createObjectURL",function(original,args){const result=Reflect.apply(original,this,args);try{if(enabled&&args[0] instanceof MediaSource)remember(result,args[0])}catch{}return result});
wrap(MediaSource.prototype,"addSourceBuffer",function(original,args){
 const buffer=Reflect.apply(original,this,args);
 try{if(enabled){const s=state(this);if(s.tracks.size<MAX_TRACKS){const t={mime:String(args[0]||"").slice(0,160),urls:new Set(),unattributed:0};s.tracks.set(buffer,t);buffers.set(buffer,t)}}}catch{}
 return buffer;
});
wrap(MediaSource.prototype,"removeSourceBuffer",function(original,args){const result=Reflect.apply(original,this,args);try{sources.get(this)?.tracks.delete(args[0]);buffers.delete(args[0])}catch{}return result});
wrap(SourceBuffer.prototype,"changeType",function(original,args){const result=Reflect.apply(original,this,args);try{const t=buffers.get(this);if(t){t.mime=String(args[0]||"").slice(0,160);t.urls.clear();t.unattributed=0}}catch{}return result});
if(typeof Response==="function")wrap(Response.prototype,"arrayBuffer",function(original,args){
 const result=Reflect.apply(original,this,args);
 if(enabled){try{const url=clean(this.url);if(url)Promise.prototype.then.call(result,value=>{if(enabled&&value instanceof ArrayBuffer)bytes.set(value,url)},()=>{})}catch{}}
 return result;
});
if(typeof XMLHttpRequest==="function"){
 const d=Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype,"response");
 if(d?.configurable&&typeof d.get==="function")try{Object.defineProperty(XMLHttpRequest.prototype,"response",{...d,get:function(){const value=Reflect.apply(d.get,this,[]);try{if(enabled&&value instanceof ArrayBuffer){const url=clean(this.responseURL);if(url)bytes.set(value,url)}}catch{}return value}})}catch{}
}
wrap(SourceBuffer.prototype,"appendBuffer",function(original,args){
 const result=Reflect.apply(original,this,args);
 try{if(enabled){const t=buffers.get(this),raw=args[0],b=ArrayBuffer.isView(raw)?raw.buffer:raw,url=bytes.get(b);if(t){if(url){t.urls.delete(url);t.urls.add(url);while(t.urls.size>MAX_URLS)t.urls.delete(t.urls.values().next().value)}else t.unattributed=Math.min(100000,t.unattributed+1)}}}catch{}
 return result;
});
window.addEventListener("message",e=>{
 if(e.source!==window||e.origin!==location.origin)return;
 const m=e.data;
 if(m?.type==="downbound:mse-enable"){enabled=m.enabled===true;if(!enabled){blobs.clear();bytes=new WeakMap();sources=new WeakMap();buffers=new WeakMap();}return}
 if(!enabled||m?.type!=="downbound:mse-snapshot"||typeof m.nonce!=="string"||m.nonce.length>64)return;
 const records=[];
 for(const [blob,ref] of blobs){
  const ms=ref.deref();if(!ms){blobs.delete(blob);continue}
  const s=sources.get(ms);if(!s)continue;
  records.push({blob,tracks:[...s.tracks.values()].map(t=>({mime:t.mime,urls:[...t.urls],unattributed:t.unattributed}))});
 }
 window.postMessage({type:"downbound:mse-snapshot-result",nonce:m.nonce,records},location.origin);
});
})();
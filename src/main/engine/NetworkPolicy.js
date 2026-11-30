"use strict";
const {Resolver}=require("node:dns").promises,net=require("node:net"),os=require("node:os");
const {isPublicAddress}=require("./remote-torrent");
const PRESETS=Object.freeze({cloudflare:["1.1.1.1","1.0.0.1"],google:["8.8.8.8","8.8.4.4"],quad9:["9.9.9.9","149.112.112.112"],adguard:["94.140.14.14","94.140.15.15"]});
function serverFamily(value){
 if(typeof value!=="string")return 0;
 const direct=require("node:net").isIP(value);if(direct)return direct;
 const m=/^(?:\[([^\]]+)\]|([0-9.]+)):([0-9]{1,5})$/.exec(value);
 if(!m||Number(m[3])<1||Number(m[3])>65535)return 0;
 const family=require("node:net").isIP(m[1]||m[2]);
 return m[1]?family===6?6:0:family===4?4:0;
}
function validateServers(servers){if(!Array.isArray(servers)||!servers.length||servers.length>4||servers.some(x=>!serverFamily(x)))throw Error("Choose one to four literal IPv4 or IPv6 DNS addresses, optionally with a port.");return [...new Set(servers)]}
class NetworkPolicy {
 constructor({servers,interfaceName=null,interfaceAddress=null,interfaces=os.networkInterfaces,publicOnly=false,resolver=null}={}){
  this.servers=validateServers(servers);this.interfaces=interfaces;this.interfaceName=interfaceName;this.interfaceAddress=interfaceAddress;this.publicOnly=publicOnly;
  if(Boolean(interfaceName)!==Boolean(interfaceAddress)||interfaceAddress&&!net.isIP(interfaceAddress))throw Error("Select an exact adapter address.");
  this.resolver=resolver||new Resolver({timeout:3000,tries:2});this.resolver.setServers(this.servers);
  if(interfaceAddress){
   this.assertAdapter();
   this.family=net.isIP(interfaceAddress);
   // An adapter address must be used for DNS too. No implicit system fallback.
   if(this.servers.some(s=>serverFamily(s)!==this.family))throw Error("DNS server and bound adapter address families must match.");
   if(this.family===4)this.resolver.setLocalAddress(interfaceAddress);
   else this.resolver.setLocalAddress(undefined,interfaceAddress);
  }
  this.pending=new Map();this.cache=new Map();this.closed=false;
 }
 assertAdapter(){
  if(this.interfaceName&&!this.interfaces()[this.interfaceName]?.some(a=>a.address===this.interfaceAddress&&!a.internal))throw Error("Selected network adapter is unavailable. Transfer blocked.");
 }
 async resolve(host,family=0){
  if(this.closed)throw Error("Network policy closed.");
  this.assertAdapter();
  if(this.family&&family&&this.family!==family)throw Error("Address family is not available on the selected adapter.");
  family=this.family||family;
  if(![0,4,6].includes(family))throw Error("Unsupported DNS address family.");
  if(typeof host!=="string"||host.length>253||!host||/[\s\0]/.test(host))throw Error("Invalid DNS hostname.");
  const key=host.toLowerCase()+":"+family,cached=this.cache.get(key);
  if(cached&&cached.expires>Date.now())return cached.addresses.map(x=>({...x}));
  if(this.pending.has(key))return (await this.pending.get(key)).map(x=>({...x}));
  if(this.pending.size>=64)throw Error("DNS request limit exceeded.");
  const task=(async()=>{
   let answers;
   if(net.isIP(host))answers=[{address:host,family:net.isIP(host),ttl:0}];
   else{
    if(!/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host))throw Error("Invalid DNS hostname.");
    const families=family?[family]:[4,6];
    const results=await Promise.allSettled(families.map(async f=>(await this.resolver["resolve"+f](host,{ttl:true})).map(a=>({...a,family:f}))));
    const serious=results.find(r=>r.status==="rejected"&&!["ENODATA","ENOTFOUND"].includes(r.reason?.code));
    if(serious)throw Error("Configured DNS resolver failed. No system DNS fallback.");
    answers=results.flatMap(r=>r.status==="fulfilled"?r.value:[]);
   }
   if(this.closed)throw Error("Network policy closed.");this.assertAdapter();
   if(!answers.length||answers.some(a=>net.isIP(a.address)!==a.family||family&&a.family!==family||this.publicOnly&&!isPublicAddress(a.address)))throw Error("Configured DNS did not return eligible addresses.");
   const addresses=answers.slice(0,32).map(({address,family})=>({address,family}));
   const ttl=Math.max(0,Math.min(300,...answers.map(a=>Number(a.ttl)||0)));
   if(ttl){if(this.cache.size>=512)this.cache.delete(this.cache.keys().next().value);this.cache.set(key,{addresses,expires:Date.now()+ttl*1000})}
   return addresses;
  })();
  this.pending.set(key,task);
  try{return (await task).map(x=>({...x}))}finally{this.pending.delete(key)}
 }
 lookup=(host,options,callback)=>{
  if(typeof options==="number")options={family:options};
  this.resolve(host,options?.family||0).then(a=>options?.all?callback(null,a):callback(null,a[0].address,a[0].family),callback);
 };
 // Fresh sockets avoid reusing connections opened under another policy.
 // This is a per-request binding primitive, not an application-wide kill switch.
 requestOptions(){if(this.closed)throw Error("Network policy closed.");this.assertAdapter();return{agent:false,lookup:this.lookup,...(this.interfaceAddress?{localAddress:this.interfaceAddress,family:this.family}:{})}}
 close(){this.closed=true;this.cache.clear();this.resolver.cancel?.()}
}
module.exports={NetworkPolicy,PRESETS,validateServers};

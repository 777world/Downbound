"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{randomUUID}=require("node:crypto"),net=require("node:net");
const {parseXml}=require("./adaptive-manifest");
const {classifyLink}=require("../../shared/link-intake.mjs");
const {request}=require("./http");
const {createPublicLookup,peerTubeHost}=require("./public-transfer-policy");
const LIMIT=1024*1024, MAX_ENTRIES=500, MAX_HISTORY=10000;
function feedUrl(raw){
 const u=new URL(raw);
 if(u.protocol!=="https:"||u.port||u.username||u.password||u.hash||!peerTubeHost(u.hostname)||net.isIP(u.hostname)||u.href.length>4096)throw Error("Use a public HTTPS feed URL without credentials.");
 return u.href;
}
function canonicalMagnet(raw){
 try{
  const u=new URL(String(raw).trim());
  if(u.protocol!=="magnet:"||u.href.length>8192||u.host||u.hash)return null;
  const link=classifyLink(u.href);
  if(!link||link.kind!=="torrent")return null;
  const values=u.searchParams.getAll("xt");
  if(values.length!==1)return null;
  const hash=/^urn:btih:([0-9a-f]{40}|[a-z2-7]{32})$/i.exec(values[0])?.[1];
  if(!hash)return null;
  let hex=hash.toLowerCase();
  if(hash.length===32){let bits=0,v=0,out=[];for(const c of hash.toUpperCase()){v=(v<<5)|"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c);bits+=5;if(bits>=8){bits-=8;out.push((v>>bits)&255)}}hex=Buffer.from(out).toString("hex")}
  // Never forward untrusted tracker, web seed, exact-source, credential or file hints.
  return {key:hex,magnet:"magnet:?xt=urn:btih:"+hex};
 }catch{return null}
}
function parseFeed(text){
 if(typeof text!=="string"||Buffer.byteLength(text)>LIMIT)throw Error("Feed exceeds its size limit.");
 if(/<!DOCTYPE|<!ENTITY/i.test(text))throw Error("Feed DTD and entity declarations are prohibited.");
 const root=parseXml(text);
 if(!root||!["rss","feed"].includes(root.name))throw Error("Unsupported RSS or Atom feed.");
 const channel=root.name==="rss"?root.children.find(x=>x.name==="channel"):root;
 if(!channel)throw Error("Feed channel missing.");
 const out=new Map();
 for(const entry of channel.children.filter(x=>x.name===(root.name==="rss"?"item":"entry")).slice(0,MAX_ENTRIES)){
  const title=String(entry.children.find(x=>x.name==="title")?.text||"").trim().replace(/[\u0000-\u001f\u007f]/g," ").slice(0,300);
  if(!title)continue;
  const candidates=entry.children.filter(x=>["link","enclosure","magnetURI","magnetUri"].includes(x.name)).flatMap(x=>[x.attrs?.url,x.attrs?.href,x.text]).filter(Boolean).map(canonicalMagnet).filter(Boolean);
  const distinct=new Map(candidates.map(x=>[x.key,x]));
  if(distinct.size!==1)continue;
  const item=distinct.values().next().value;
  if(!out.has(item.key))out.set(item.key,{...item,title});
 }
 return [...out.values()];
}
function normalizeRule(rule){
 const norm=value=>{if(!Array.isArray(value)||value.length>20||value.some(x=>typeof x!=="string"||x.trim().length<2||x.length>100))throw Error("Invalid feed rule terms.");return [...new Set(value.map(x=>x.trim().toLowerCase()))]};
 const include=norm(rule.include),exclude=norm(rule.exclude||[]);
 if(!include.length)throw Error("An automatic feed rule needs at least one include term.");
 const max=rule.maxPerPoll??3;if(!Number.isInteger(max)||max<1||max>10)throw Error("Invalid feed batch limit.");
 return {include,exclude,maxPerPoll:max};
}
function matchRule(entry,rule){const title=entry.title.toLowerCase();return rule.include.every(x=>title.includes(x))&&!rule.exclude.some(x=>title.includes(x))}
async function fetchFeed(url,{signal,requestImpl=request}={}){
 url=feedUrl(url);
 const deadline=AbortSignal.timeout(15000),combined=signal?AbortSignal.any([signal,deadline]):deadline;
 const {response}=await requestImpl(url,{headers:{Accept:"application/rss+xml, application/atom+xml, application/xml, text/xml"},timeout:15000,signal:combined,requestOptions:{agent:false,lookup:createPublicLookup()},allowRedirect:()=>false});
 try{
  if(response.statusCode!==200)throw Error("Feed HTTP "+response.statusCode);
  if(Number(response.headers?.["content-length"])>LIMIT)throw Error("Feed exceeds size limit.");
  const chunks=[];let length=0;
  for await(const data of response){combined.throwIfAborted();length+=data.length;if(length>LIMIT)throw Error("Feed exceeds size limit.");chunks.push(data)}
  return parseFeed(Buffer.concat(chunks,length).toString("utf8"));
 }finally{response.destroy()}
}
class TorrentFeed {
 constructor({url,rule,stateFile,enqueue,knownHashes=()=>[],fetchEntries=fetchFeed,enabled=false,intervalMs=15*60*1000}){
  this.url=feedUrl(url);this.rule=normalizeRule(rule);this.stateFile=stateFile;this.enqueue=enqueue;this.knownHashes=knownHashes;this.fetchEntries=fetchEntries;
  if(typeof enqueue!=="function"||!path.isAbsolute(stateFile))throw Error("Feed queue and absolute state path required.");
  if(!Number.isInteger(intervalMs)||intervalMs<5*60*1000)throw Error("Polling interval must be at least five minutes.");
  this.enabled=enabled===true;this.intervalMs=intervalMs;this.active=null;this.timer=null;this.controller=null;
 }
 async load(){
  try{const data=JSON.parse(await fs.readFile(this.stateFile,"utf8"));
   if(data.version!==1||data.url!==this.url||!Array.isArray(data.seen)||data.seen.length>MAX_HISTORY||data.seen.some(x=>!/^[0-9a-f]{40}$/.test(x)))throw Error("Invalid feed state; reset explicitly before continuing.");
   return new Set(data.seen);
  }catch(e){if(e.code==="ENOENT")return null;throw e}
 }
 async save(seen){
  if(seen.size>MAX_HISTORY)throw Error("Feed history limit reached; review before continuing.");
  await fs.mkdir(path.dirname(this.stateFile),{recursive:true});
  const tmp=this.stateFile+"."+randomUUID()+".tmp";let h;
  try{h=await fs.open(tmp,"wx");await h.writeFile(JSON.stringify({version:1,url:this.url,seen:[...seen]}));await h.sync();await h.close();h=null;await fs.rename(tmp,this.stateFile)}
  finally{await h?.close().catch(()=>{});await fs.rm(tmp,{force:true}).catch(()=>{})}
 }
 async preview(signal){const entries=await this.fetchEntries(this.url,{signal});return entries.map(x=>({...x,matched:matchRule(x,this.rule)}))}
 pollOnce(){
  if(!this.enabled)return Promise.resolve({disabled:true,queued:[]});
  if(this.active)return this.active;
  this.controller=new AbortController();
  this.active=this.run(this.controller.signal).finally(()=>{this.active=null;this.controller=null});
  return this.active;
 }
 async run(signal){
  const entries=await this.fetchEntries(this.url,{signal});signal.throwIfAborted();
  let seen=await this.load();
  // Baseline never downloads historical entries merely because a rule is enabled.
  if(!seen){seen=new Set(entries.map(x=>x.key));await this.save(seen);return {baseline:true,queued:[]}}
  const known=new Set(await this.knownHashes());
  const queued=[],uncertain=[];
  for(const item of entries){
   signal.throwIfAborted();if(seen.has(item.key))continue;
   if(!matchRule(item,this.rule)||known.has(item.key)){seen.add(item.key);continue}
   if(queued.length+uncertain.length>=this.rule.maxPerPoll)continue;
   // Durable intent before dispatch: uncertain acknowledgment cannot duplicate a job.
   seen.add(item.key);await this.save(seen);signal.throwIfAborted();
   try{const id=await this.enqueue({torrent:item.magnet});queued.push({key:item.key,id})}
   catch(e){uncertain.push({key:item.key,error:String(e.message).slice(0,200)})}
  }
  await this.save(seen);return {queued,uncertain};
 }
 start(onResult=()=>{},onError=()=>{}){
  if(!this.enabled||this.timer)return false;
  const tick=()=>{if(!this.enabled)return;void this.pollOnce().then(onResult,onError)};
  this.timer=setInterval(tick,this.intervalMs);this.timer.unref?.();tick();return true;
 }
 async stop(){this.enabled=false;clearInterval(this.timer);this.timer=null;this.controller?.abort();await this.active?.catch(()=>{})}
}
module.exports={TorrentFeed,parseFeed,canonicalMagnet,normalizeRule,matchRule,fetchFeed,feedUrl};

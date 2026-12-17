"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{randomUUID,createHash}=require("node:crypto");
const {TorrentFeed,feedUrl,normalizeRule,canonicalMagnet}=require("./TorrentFeed");
const MAX_FEEDS=8;
function configuration(raw){
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("Invalid RSS subscription.");
 const url=feedUrl(raw.url);
 if(new URL(url).search)throw Error("Use a public feed URL without query credentials.");
 const rule=normalizeRule(raw.rule);
 const label=String(raw.label||new URL(url).hostname).trim().slice(0,80);
 const intervalMinutes=raw.intervalMinutes??15;
 if(!Number.isInteger(intervalMinutes)||intervalMinutes<5||intervalMinutes>1440)throw Error("Feed interval must be between 5 and 1440 minutes.");
 return {url,label,rule,intervalMinutes};
}
class TorrentFeedService{
 constructor({storagePath,manager,fetchEntries,startTransfers=true}){
  this.storagePath=storagePath;this.manager=manager;this.fetchEntries=fetchEntries;this.startTransfers=startTransfers;this.entries=new Map();this.tail=Promise.resolve();this.closed=false;
 }
 serialize(task){const p=this.tail.then(()=>{if(this.closed)throw Error("RSS service closed.");if(this.initializationError)throw Error("Saved RSS configuration needs review; no changes were made.");return task()});this.tail=p.catch(()=>{});return p}
 getAll(){if(this.initializationError)throw Error("Saved RSS configuration needs review; no changes were made.");return [...this.entries.values()].map(({config,result,error})=>({...config,result:result||null,error:error||null}))}
 async save(configs){
  await fs.mkdir(this.storagePath,{recursive:true});
  const target=path.join(this.storagePath,"subscriptions.json"),tmp=target+"."+randomUUID()+".tmp";
  let h;
  try{h=await fs.open(tmp,"wx");await h.writeFile(JSON.stringify({version:1,subscriptions:configs}));await h.sync();await h.close();h=null;await fs.rename(tmp,target)}
  finally{await h?.close().catch(()=>{});await fs.rm(tmp,{force:true}).catch(()=>{})}
 }
 build(config){
  const entry={config,result:null,error:null};
  entry.feed=new TorrentFeed({url:config.url,rule:config.rule,stateFile:path.join(this.storagePath,createHash("sha256").update(config.url).digest("hex")+".json"),intervalMs:config.intervalMinutes*60000,enabled:config.enabled&&this.startTransfers,fetchEntries:this.fetchEntries,knownHashes:()=>this.manager.getAll().filter(x=>x.kind==="torrent").map(x=>canonicalMagnet(x.url)?.key||String(x.infoHash||"").toLowerCase()).filter(x=>/^[0-9a-f]{40}$/.test(x)),enqueue:input=>this.manager.addTorrent({...input,startImmediately:true})});
  return entry;
 }
 activate(entry){entry.feed.start(result=>{entry.result={at:new Date().toISOString(),baseline:!!result.baseline,queued:result.queued?.length||0,uncertain:result.uncertain?.length||0};entry.error=null},()=>{entry.error="Feed check failed. Review the URL and connection."})}
 async initialize(){
  try{await this.restore();}catch(error){this.initializationError=true;await Promise.all([...this.entries.values()].map(x=>x.feed.stop()));this.entries.clear();throw error;}
 }
 async restore(){
  let raw;
  try{raw=JSON.parse(await fs.readFile(path.join(this.storagePath,"subscriptions.json"),"utf8"))}catch(e){if(e.code==="ENOENT")return;throw e}
  if(raw.version!==1||!Array.isArray(raw.subscriptions)||raw.subscriptions.length>MAX_FEEDS)throw Error("Invalid saved RSS subscriptions.");
  const urls=new Set();
  for(const saved of raw.subscriptions){
   if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(saved.id)||typeof saved.enabled!=="boolean"||this.entries.has(saved.id))throw Error("Invalid saved RSS subscription.");
   const config={...configuration(saved),id:saved.id,enabled:saved.enabled};
   if(urls.has(config.url))throw Error("Duplicate saved RSS feed.");urls.add(config.url);
   this.entries.set(config.id,this.build(config));
  }
  for(const entry of this.entries.values())this.activate(entry);
 }
 add(raw){return this.serialize(async()=>{
  if(this.entries.size>=MAX_FEEDS)throw Error("Maximum eight RSS subscriptions.");
  const config={...configuration(raw),id:randomUUID(),enabled:false};
  if([...this.entries.values()].some(x=>x.config.url===config.url))throw Error("This feed is already subscribed.");
  const entry=this.build(config);await this.save([...this.entries.values()].map(x=>x.config).concat(config));this.entries.set(config.id,entry);return config;
 })}
 setEnabled(id,enabled){return this.serialize(async()=>{
  const entry=this.entries.get(id);if(!entry||typeof enabled!=="boolean")throw Error("Invalid RSS subscription.");
  if(entry.config.enabled===enabled)return entry.config;
  const config={...entry.config,enabled};const next=this.build(config);
  await entry.feed.stop();
  try{await this.save([...this.entries.values()].map(x=>x.config.id===id?config:x.config))}
  catch(e){const old=this.build(entry.config);this.entries.set(id,old);this.activate(old);throw e}
  this.entries.set(id,next);this.activate(next);return config;
 })}
 remove(id){return this.serialize(async()=>{
  const entry=this.entries.get(id);if(!entry)throw Error("RSS subscription not found.");
  await entry.feed.stop();try{await this.save([...this.entries.values()].filter(x=>x.config.id!==id).map(x=>x.config))}
  catch(e){const old=this.build(entry.config);this.entries.set(id,old);this.activate(old);throw e}
  this.entries.delete(id);return {removed:true};
 })}
 preview(id){return this.serialize(async()=>{
  const entry=this.entries.get(id);if(!entry)throw Error("RSS subscription not found.");
  return (await entry.feed.preview(AbortSignal.timeout(15000))).slice(0,100).map(x=>({title:x.title,matched:x.matched,key:x.key}));
 })}
 poll(id){return this.serialize(async()=>{
  const entry=this.entries.get(id);if(!entry)throw Error("RSS subscription not found.");
  const result=await entry.feed.pollOnce();entry.result={at:new Date().toISOString(),baseline:!!result.baseline,queued:result.queued?.length||0,uncertain:result.uncertain?.length||0};entry.error=null;return entry.result;
 })}
 async close(){this.closed=true;await this.tail;await Promise.all([...this.entries.values()].map(x=>x.feed.stop()))}
}
module.exports={TorrentFeedService,configuration};

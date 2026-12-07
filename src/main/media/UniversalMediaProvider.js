"use strict";
const {providerManifest}=require("./MediaProviderRegistry");
const {request}=require("../engine/http");
const {validatePublicUrl}=require("../engine/public-transfer-policy");
const {parseHlsPlaylist,parseDashMpd}=require("../engine/adaptive-manifest");
const {parseLiveHls}=require("../engine/live-hls");
const {sanitizeFilename}=require("../engine/utils");
const fs=require("node:fs/promises"),path=require("node:path");
const {extractPlayerConfig,mayContainPlayer}=require("./player-config");
const {createSourceContext}=require("./source-context");
// Context belongs to this one format: the pages that actually produced it.
// A sanitized name whose base part has no letters or digits (for example a
// live manifest at ".../live.isml/.m3u8", which becomes "mp4").
function stemOf(name,ext){
 const lower=name.toLowerCase(),suffix="."+String(ext).toLowerCase();
 const stem=lower.endsWith(suffix)?name.slice(0,-suffix.length):lower===String(ext).toLowerCase()?"":name;
 return /[\p{L}\p{N}]/u.test(stem)?stem:"";
}
// Fallback base name: the page title, otherwise the host plus the nearest
// meaningful path segment. Query strings and fragments are never used.
function fallbackStem(url,title){
 const clean=t=>String(t||"").replace(/[\x00-\x1f\x7f]/g," ").replace(/\s+/g," ").trim().slice(0,120);
 if(/[\p{L}\p{N}]/u.test(clean(title)))return clean(title);
 try{
  const u=new URL(url);
  const parts=u.pathname.split("/").map(p=>{try{return decodeURIComponent(p)}catch{return p}}).map(p=>p.replace(/\.[^.]*$/,"")).filter(p=>/[\p{L}\p{N}]/u.test(p));
  return [u.hostname,parts.pop()].filter(Boolean).join(" - ")||"media";
 }catch{return "media"}
}
// Short, fixed explanation for a manifest that could not be verified. Only a
// constant label is returned, never the error text, URL, host or token.
function unavailableReason(error){
 if(!error)return "invalid source";
 const code=String(error.code||error.cause?.code||""),status=Number(error.statusCode)||0,msg=String(error.message||"");
 if(["ENOTFOUND","EAI_AGAIN","EAI_NONAME","EAI_FAIL","EAI_NODATA"].includes(code))return "DNS lookup failed";
 if(code==="ETIMEDOUT"||error.name==="TimeoutError"||/timed out|did not respond/i.test(msg))return "connection timed out";
 if(["ECONNREFUSED","ECONNRESET","EHOSTUNREACH","ENETUNREACH","EPIPE","ECONNABORTED"].includes(code)||/socket hang up|^(?:CERT_|ERR_TLS|UNABLE_TO_VERIFY|DEPTH_ZERO|SELF_SIGNED)/.test(code))return "connection failed";
 if(status===401||status===403||status===407||status===451)return "access refused";
 if(status===404||status===410)return "not found";
 if(status===429)return "rate limited";
 if(status>=500)return "server error";
 if(/redirected outside|outside the allowed public|exclusively to public|no public address/i.test(msg))return "blocked by network policy";
 return "invalid source";
}
function sourceContextFor(x){
 if(!x.source?.pageUrl)return {};
 const ctx=createSourceContext({pageUrl:x.source.pageUrl,playerUrl:x.source.playerUrl,mediaUrl:x.recordingUrl||x.url,server:x.source.server||undefined});
 return ctx?{sourceContext:{...ctx}}:{};
}
const POLICY="universal-public",MAX_BYTES=2*1024*1024,MAX_ITEMS=60,MAX_PAGES=5,MAX_TAGS=20000,MAX_JSON_BLOCKS=12,MAX_JSON_BYTES=65536,MAX_JSON_NODES=600,MAX_EMBEDS=8;
// Player chains: bounded nesting depth and a separate embed-page budget.
const MAX_SCRIPT_BLOCKS=24,MAX_SCRIPT_BYTES=256*1024,MAX_EMBED_DEPTH=3,MAX_EMBED_PAGES=10,MAX_PROBES=8;
const MANIFEST_PROBES_PER_BATCH = 3;
const SERVER_TAGS=new Set(["li","a","button","option","div","span"]);
const SERVER_ATTRS=["data-video","data-embed","data-embed-url","data-link","data-iframe","data-player","data-server-url","data-src","data-url","data-hash"];
const MIME={
 "video/mp4":"mp4","video/webm":"webm","video/ogg":"ogv","video/quicktime":"mov","video/x-matroska":"mkv",
 "audio/mpeg":"mp3","audio/mp4":"m4a","audio/aac":"aac","audio/ogg":"ogg","audio/opus":"opus","audio/flac":"flac","audio/wav":"wav","audio/x-wav":"wav","audio/webm":"webm",
 "application/vnd.apple.mpegurl":"m3u8","application/x-mpegurl":"m3u8","audio/mpegurl":"m3u8","audio/x-mpegurl":"m3u8","application/dash+xml":"mpd"
};
const VIDEO=new Set(["mp4","m4v","webm","ogv","mov","mkv"]),AUDIO=new Set(["mp3","m4a","aac","ogg","opus","flac","wav"]);
function decode(value){return String(value||"").replace(/&(?:amp|quot|apos|lt|gt|#\d{1,7}|#x[\da-f]{1,6});/gi,raw=>{const k=raw.slice(1,-1).toLowerCase();if(k[0]==="#"){const n=k[1]==="x"?parseInt(k.slice(2),16):Number(k.slice(1));return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):"\uFFFD"}return {amp:"&",quot:'"',apos:"'",lt:"<",gt:">"}[k]||raw})}
function resource(raw,base){
 if(typeof raw!=="string"||!raw.trim()||raw.length>8192||/[\x00-\x20\x7f]/.test(raw.trim()))return null;
 try{const u=new URL(raw,base);u.hash="";return validatePublicUrl(u.href,POLICY)}catch{return null}
}
function publicPageUrl(raw){
 const url=new URL(String(raw||""));
 // Fragments identify a client-side position and are never sent in HTTP requests.
 url.hash="";
 return validatePublicUrl(url.href,POLICY);
}
function classify(url,mime="",context=""){
 const type=String(mime).split(";")[0].trim().toLowerCase();
 const ext=MIME[type]||(!type?new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase():null);
 if(ext==="m3u8"||ext==="mpd")return context==="audio"?null:{group:"video",ext:"mp4",stream:ext==="m3u8"?"hls":"dash",mime:"video/mp4"};
 if(VIDEO.has(ext)&&context!=="audio"&&!type.startsWith("audio/"))return {group:"video",ext,mime:type||({webm:"video/webm",ogv:"video/ogg",mov:"video/quicktime",mkv:"video/x-matroska"}[ext]||"video/mp4")};
 if(AUDIO.has(ext)||ext==="webm"&&(type.startsWith("audio/")||!type&&context==="audio"))return {group:"audio",ext,mime:type||({mp3:"audio/mpeg",m4a:"audio/mp4",ogg:"audio/ogg"}[ext]||"audio/"+ext)};
 return null;
}
// Correct a mislabelled .ogg response only when bounded BOS headers prove audio-only.
const OGG_PROBE_LIMIT=64*1024;
function oggAudioOnly(data){
 let offset=0,audio=false;const serials=new Set();
 while(offset+27<=data.length){
  if(data.toString("ascii",offset,offset+4)!=="OggS"||data[offset+4]!==0)return false;
  const flags=data[offset+5],segments=data[offset+26],table=offset+27;
  if(flags&~7)return false;
  if(table+segments>data.length)return null;
  let size=0,packet=0,complete=false;
  for(let i=0;i<segments;i++){const lace=data[table+i];size+=lace;if(!complete){packet+=lace;if(lace<255)complete=true}}
  const start=table+segments,end=start+size;
  if(end>data.length)return null;
  if(!(flags&2))return audio&&serials.has(data.readUInt32LE(offset+14));
  const serial=data.readUInt32LE(offset+14);
  if((flags&1)||!complete||serials.has(serial)||data.readUInt32LE(offset+18)!==0)return false;
  serials.add(serial);
  const p=data.subarray(start,start+packet);
  const isAudio=p.subarray(0,8).equals(Buffer.from("OpusHead"))||
   p.subarray(0,7).equals(Buffer.from([1,118,111,114,98,105,115]))||
   p.subarray(0,8).equals(Buffer.from("Speex   "))||
   p.subarray(0,5).equals(Buffer.from([127,70,76,65,67]));
  if(!isAudio)return false;
  audio=true;offset=end;
 }
 return null;
}
async function probeOggAudio(response,signal){
 const prefix=Buffer.alloc(OGG_PROBE_LIMIT);let used=0;
 for await(const chunk of response){
  signal.throwIfAborted();
  const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
  const length=Math.min(bytes.length,prefix.length-used);
  bytes.copy(prefix,used,0,length);used+=length;
  const result=oggAudioOnly(prefix.subarray(0,used));
  if(result!==null)return result;
  if(used===prefix.length)break;
 }
 return false;
}
function parseAttributes(raw){
 const attrs=Object.create(null),re=/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
 for(const m of raw.matchAll(re)){const key=m[1].toLowerCase();if(!Object.hasOwn(attrs,key))attrs[key]=m[2]??m[3]??m[4]??""}
 return attrs;
}
function* markupTags(html){
 const lower=html.toLowerCase(),skip=new Set(["script","style","noscript","textarea","xmp","iframe","object","noembed","noframes"]);
 let templates=0,count=0,jsonBlocks=0,scriptBlocks=0;
 for(let i=0;i<html.length&&count<MAX_TAGS;){
  const start=html.indexOf("<",i);if(start<0)break;
  if(html.startsWith("<!--",start)){const end=html.indexOf("-->",start+4);if(end<0)break;i=end+3;continue}
  const tag=/^<(\/?)([a-z][a-z0-9:-]*)\b/i.exec(html.slice(start,start+128));if(!tag){i=start+1;continue}
  const closing=!!tag[1],name=tag[2].toLowerCase();let end=start+tag[0].length,quote="";
  for(;end<html.length&&end-start<=32768;end++){const c=html[end];if(quote){if(c===quote)quote=""}else if(c==='"'||c==="'")quote=c;else if(c===">")break}
  if(html[end]!==">"){i=start+1;continue}
  i=end+1;count++;
  if(name==="template"){templates=Math.max(0,templates+(closing?-1:1));continue}
  if(!closing&&name==="plaintext")break;
  if(!closing&&(skip.has(name)||name==="title")){
   const attrs=["script","iframe"].includes(name)?parseAttributes(html.slice(start+tag[0].length,end)):null;
   if(name==="iframe"&&!templates)yield {name,attrs};
   let close=lower.indexOf("</"+name,i);
   while(close>=0&&!/[\s/>]/.test(lower[close+name.length+2]||""))close=lower.indexOf("</"+name,close+2);
   if(close<0)break;
   if(name==="title"&&!templates)yield {name,title:decode(html.slice(i,Math.min(close,i+300))).replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,160)};
   if(name==="script"&&!templates&&jsonBlocks<MAX_JSON_BLOCKS&&structuredJsonScript(attrs)){
    const text=html.slice(i,Math.min(close,i+MAX_JSON_BYTES+1));
    if(text.length<=MAX_JSON_BYTES){jsonBlocks++;yield {name:"script-json",attrs,text}}
   }else if(name==="script"&&!templates&&scriptBlocks<MAX_SCRIPT_BLOCKS&&!attrs.src&&["","text/javascript","application/javascript","module"].includes(String(attrs.type||"").split(";")[0].trim().toLowerCase())){
    // Inline script text is only ever read as data by player-config.js.
    const text=html.slice(i,Math.min(close,i+MAX_SCRIPT_BYTES));
    if(mayContainPlayer(text)){scriptBlocks++;yield {name:"script-text",text}}
   }
   const gt=html.indexOf(">",close);if(gt<0)break;i=gt+1;continue;
  }
  if(templates)continue;
  if(closing){yield {name,closing};continue}
  const attrs=parseAttributes(html.slice(start+tag[0].length,end));
  // Short visible text directly after a control, used only as a label.
  if(SERVER_TAGS.has(name)){const lt=html.indexOf("<",i);attrs["#text"]=decode(html.slice(i,lt<0?Math.min(html.length,i+120):Math.min(lt,i+120))).replace(/\s+/g," ").trim().slice(0,60)}
  yield {name,attrs};
 }
}
function structuredJsonScript(attrs){
 const type=String(attrs?.type||"").split(";")[0].trim().toLowerCase(),id=String(attrs?.id||"").toLowerCase();
 return type==="application/ld+json"||
  (/(?:player|video|media|stream|hydration|next|nuxt|config)/.test(id)&&["application/json","text/json",""].includes(type));
}
function playerEmbed(raw,base){
 const url=resource(raw,base);if(!url)return null;
 try{const parsed=new URL(url);return /(?:^|[\/_-])(?:embed|player|video)(?:[\/_?.=&-]|$)/i.test(parsed.pathname+parsed.search)?url:null}catch{return null}
}
const MAX_SERVER_EMBEDS=12;
// Server pickers commonly store the player URL (sometimes base64) in a data
// attribute. Only controls with an explicit server/player cue are used, and
// the URL must still look like an embedded player.
function serverControl(attrs,base,embeds,servers,index){
 const cue=[attrs.class,attrs.id,attrs.role,attrs.name,attrs["data-type"],Object.keys(attrs).join(" ")].join(" ");
 if(!/server|mirror|player|embed|host|source/i.test(cue))return;
 for(const key of SERVER_ATTRS){
  let raw=attrs[key];if(!raw||raw.length>4096)continue;raw=decode(raw).trim();
  if(/^[A-Za-z0-9+/]{16,}={0,2}$/.test(raw)){try{const text=Buffer.from(raw,"base64").toString("utf8");if(/^(?:https:)?\/\/[^\s"'<>]+$/.test(text))raw=text}catch{}}
  const embed=playerEmbed(raw,base)||(key!=="data-src"&&key!=="data-url"?resource(raw,base):null);
  if(!embed||embeds.includes(embed)||classify(embed,"",""))continue;
  embeds.push(embed);
  const label=[attrs["data-server-name"],attrs["data-name"],attrs["data-label"],attrs.title,attrs["aria-label"],attrs["#text"]].map(x=>decode(x||"").replace(/[\x00-\x1f\x7f]/g," ").trim()).find(Boolean);
  servers[embed]=(label||"Server "+index).slice(0,60);
  return;
 }
}
function jsonMedia(root,base,add,embeds){
 const stack=[{value:root,path:"",kind:"",mime:""}];let visited=0;
 while(stack.length&&visited<MAX_JSON_NODES){
  const entry=stack.pop(),value=entry.value;visited++;
  if(Array.isArray(value)){for(const child of value.slice(0,40).reverse())stack.push({...entry,value:child});continue}
  if(!value||typeof value!=="object")continue;
  const declared=String(value["@type"]||"")+" "+String(value.type||"");
  const mediaKind=/audioobject|audio\//i.test(declared+" "+entry.path)?"audio":/videoobject|video\//i.test(declared+" "+entry.path)?"video":entry.kind;
  const mime=String(value.encodingFormat||value.mimeType||(MIME[String(value.type||"").toLowerCase()]?value.type:"")||entry.mime).slice(0,100);
  for(const [key,child] of Object.entries(value)){
   const name=key.toLowerCase();
   if(typeof child==="string"&&child.length<=8192){
    if(["contenturl","url","src","file","fileurl","streamurl","videourl","audiourl","hls","dash"].includes(name)){
     const kind=name.includes("audio")?"audio":name.includes("hls")||name.includes("dash")?"video":mediaKind;
     const type=name==="hls"?"application/vnd.apple.mpegurl":name==="dash"?"application/dash+xml":mime;
     add(child,type,kind,"Structured media source");
    }else if(name==="embedurl"&&mediaKind){const url=resource(child,base);if(url&&classify(url,mime,mediaKind))add(child,mime,mediaKind,"Structured media source");else if(url&&embeds.length<MAX_EMBEDS&&!embeds.includes(url))embeds.push(url)}
   }else if(child&&typeof child==="object"&&(entry.path||mediaKind||/video|audio|media|player|stream|source|manifest|playback|encoding|content|hydration|props|config|data/i.test(name))){
    stack.push({value:child,path:entry.path+" "+name,kind:mediaKind,mime});
   }
  }
 }
}
function parseMarkup(html,base){
 const items=[],seen=new Set(),embeds=[],servers=Object.create(null),tags=[...markupTags(html)];let next=null,context="",title="",documentBase=base;
 for(const tag of tags){if(tag.name!=="base"||!tag.attrs||!Object.hasOwn(tag.attrs,"href"))continue;try{documentBase=new URL(decode(tag.attrs.href),base).href}catch{documentBase=base}break}
 const resolve=raw=>resource(decode(raw),documentBase);
 const add=(raw,mime,kind,label)=>{const url=resolve(raw);if(!url||seen.has(url)||items.length>=MAX_ITEMS)return;const f=classify(url,mime,kind);if(!f)return;seen.add(url);items.push({url,...f,label})};
 const metadata=new Map();
 for(const tag of tags){
  if(items.length>=MAX_ITEMS)break;
  const {name,attrs,closing}=tag;
  if(closing){if(name===context)context="";continue}
  if(name==="title"){title||=tag.title;continue}
  if(name==="script-json")continue;
  if(!attrs)continue;
  if(name==="meta"){
   const key=String(attrs.property||attrs.name||"").toLowerCase(),content=attrs.content;
   if(key&&content&&["og:title","twitter:title","og:video","og:video:url","og:video:secure_url","og:video:type","og:audio","og:audio:url","og:audio:type","twitter:player","twitter:player:stream","twitter:player:stream:content_type"].includes(key))metadata.set(key,decode(content));
   continue;
  }
  if(name==="video"||name==="audio")context=name;
  const kind=name==="video"||name==="audio"?name:context;
  if(["video","audio","source"].includes(name)){
   const candidates=["src","data-src","data-lazy-src","data-video-src","data-audio-src","data-file","data-file-url","data-stream","data-hls","data-hls-src","data-hls-url","data-dash","data-dash-src","data-dash-url",...(kind?["data-url"]:[])];
   for(const key of candidates){const raw=attrs[key];if(!raw)continue;const mime=attrs.type||(key.includes("hls")?"application/vnd.apple.mpegurl":key.includes("dash")?"application/dash+xml":"");add(raw,mime,kind,"Declared "+(kind||"media")+(key==="src"?"":" source"))}
  }else if(name==="a"&&attrs.href)add(attrs.href,"","","Media link");
  if(name==="iframe"&&embeds.length<MAX_EMBEDS){
   const source=attrs.src||attrs["data-src"]||attrs["data-lazy-src"]||attrs["data-embed-url"],cue=[attrs.id,attrs.name,attrs.title,attrs.class,attrs.src,attrs["data-src"]].join(" ");
   const embed=source&&(playerEmbed(source,documentBase)||(/player|video|embed|media/i.test(cue)?resource(source,documentBase):null));
   if(embed&&!embeds.includes(embed))embeds.push(embed);
  }
  if(SERVER_TAGS.has(name)&&embeds.length<MAX_SERVER_EMBEDS)serverControl(attrs,documentBase,embeds,servers,Object.keys(servers).length+1);
  if(!next&&["a","link"].includes(name)&&attrs.href&&/(?:^|\s)next(?:\s|$)/i.test(attrs.rel||"")){const url=resolve(attrs.href);if(url&&new URL(url).origin===new URL(base).origin)next=url}
 }
 title||=metadata.get("og:title")||metadata.get("twitter:title")||"";
 const videoType=metadata.get("og:video:type")||metadata.get("twitter:player:stream:content_type")||"";
 for(const key of ["og:video:secure_url","og:video:url","og:video","twitter:player:stream"])if(metadata.has(key)){const value=metadata.get(key);add(value,videoType,"video","Video metadata");const embed=playerEmbed(value,documentBase);if(embed&&embeds.length<MAX_EMBEDS&&!embeds.includes(embed)&&!seen.has(embed))embeds.push(embed)}
 if(metadata.has("twitter:player")){const embed=resource(metadata.get("twitter:player"),documentBase);if(embed&&embeds.length<MAX_EMBEDS&&!embeds.includes(embed)&&!classify(embed,"","video"))embeds.push(embed)}
 const audioType=metadata.get("og:audio:type")||"";
 for(const key of ["og:audio:url","og:audio"])if(metadata.has(key))add(metadata.get(key),audioType,"audio","Audio metadata");
 for(const tag of tags)if(tag.name==="script-json"){try{jsonMedia(JSON.parse(tag.text),documentBase,add,embeds)}catch{}}
 let isProtected=false;const adapters=new Set();
 for(const tag of tags){
  if(tag.name!=="script-text")continue;
  const config=extractPlayerConfig(tag.text);
  // A DRM-configured player contributes no sources; its media is protected.
  if(config.protected){isProtected=true;continue}
  for(const id of config.adapters)adapters.add(id);
  for(const source of config.sources)add(source.url,source.type,source.kind,"Player configuration"+(source.label?" · "+String(source.label).slice(0,40):""));
  for(const raw of config.embeds){if(embeds.length>=MAX_SERVER_EMBEDS)break;const embed=playerEmbed(raw,documentBase);if(embed&&!embeds.includes(embed)&&!seen.has(embed))embeds.push(embed)}
 }
 return {items,next,title,embeds,servers,protected:isProtected,adapters:[...adapters]};
}

class UniversalMediaProvider{
 constructor({requestImpl=request,binPath="",timeoutMs=12000}={}){
  this.request=requestImpl;this.binPath=binPath;this.timeoutMs=timeoutMs;
  this.manifest=providerManifest({id:"universal-public",version:"1.0.0",platforms:["generic-public"],capabilities:["format-analysis","public-page-discovery","direct-http","hls-vod","dash-vod","bounded-pagination","bounded-live-hls"],minimumCoreVersion:require("../../../package.json").version,permissions:["network:public-https"]});this.id=this.manifest.id;
 }
 supports(url){try{const {socialSite}=require("../../extension/social-links");const {redditPostId,vimeoPageId,publicMediaSite}=require("../../extension/site-downloads");if(socialSite(url)||redditPostId(url)||vimeoPageId(url)||publicMediaSite(url))return false;return !!publicPageUrl(url)}catch{return false}}
 async initialize(){} async shutdown(){}
 async fetch(url,signal,probeMaster=true,{referer}={}){
  // Embedded player pages may redirect across domains; every hop is still
  // validated by the public network policy. Only the parent page origin is
  // sent as Referer, never cookies, credentials or the full parent URL.
  // The referrer goes only to the embed's own origin; a redirect elsewhere is
  // still followed (each hop validated) but without the referrer.
  const embedOrigin=referer?new URL(url).origin:null;
  const refererScope=target=>{try{return new URL(target).origin===embedOrigin}catch{return false}};
  const options=referer?{networkPolicy:POLICY,sameOriginOnly:false,referer,refererScope,headers:{Accept:"*/*"},timeout:this.timeoutMs,signal}:{networkPolicy:POLICY,sameOriginOnly:true,headers:{Accept:"*/*"},timeout:this.timeoutMs,signal};
  const {response,url:final}=await this.request(url,options);
  try{
   if(response.statusCode!==200)throw Object.assign(Error("Public source returned HTTP "+response.statusCode+"; use the authorized browser session if required."),{statusCode:response.statusCode});
   const mime=String(response.headers["content-type"]||"").split(";")[0].trim().toLowerCase();
   const known=classify(final,mime);
   const size=Number(response.headers["content-length"]);
   if(known&&!known.stream){
    if(mime==="video/ogg"&&/\.ogg$/i.test(new URL(final).pathname)&&await probeOggAudio(response,signal))Object.assign(known,{group:"audio",ext:"ogg",mime:"audio/ogg"});
    return {url:final,known,size:Number.isSafeInteger(size)&&size>0?size:0};
   }
   if(!known?.stream&&!["text/html","application/xhtml+xml"].includes(mime))throw Error("No supported public media response was found.");
   if(size>MAX_BYTES)throw Error("Public page or manifest exceeds the discovery size limit.");
   let total=0;const chunks=[];
   for await(const chunk of response){signal.throwIfAborted();total+=chunk.length;if(total>MAX_BYTES)throw Error("Public page or manifest exceeds the discovery size limit.");chunks.push(Buffer.from(chunk))}
   const body=Buffer.concat(chunks).toString("utf8");
   if(known?.stream){
    if(known.stream==="hls"){
     let parsed;
     try{parsed=parseHlsPlaylist(body,final)}catch(e){
      if(!/Live HLS playlists are not supported/.test(e.message))throw e;
      const snapshot=parseLiveHls(body,final);
      if(snapshot.kind!=="media"||snapshot.ended)throw e;
      known.live=true;
     }
     if(parsed?.kind==="hls-master"&&probeMaster){
      const master=parseLiveHls(body,final);
      const choice=master.options[0];
      if(!choice)throw Error("This HLS master uses external CDN renditions; the current public recorder requires same-origin manifests and segments.");
      if(choice){
       const selected=await this.fetch(choice.url,signal,false);
       if(selected.known?.live){known.live=true;known.recordingUrl=final}
      }
     }
    }else parseDashMpd(body,final,{genericSegmentBase:true});
    return {url:final,known,size:0}
   }
   return {url:final,markup:parseMarkup(body,final)};
  }finally{response.destroy()}
 }
 async getFormats(raw,{signal}={}){
  const deadline=AbortSignal.timeout(this.timeoutMs*2),combined=signal?AbortSignal.any([signal,deadline]):deadline;
  const start=publicPageUrl(raw),first=await this.fetch(start,combined);
  const items=[],seen=new Set(),visited=new Set([first.url]);let title="",isProtected=false,pageCount=1,embedCount=0;
  const add=x=>{if(items.length<MAX_ITEMS&&!seen.has(x.url)){seen.add(x.url);items.push(x)}};
  const host=url=>{try{return new URL(url).hostname}catch{return ""}};
  // Queue embeds with their provenance: the page that referenced them, the
  // host chain and the server label shown to the user.
  const enqueue=(queue,markup,parent)=>{
   for(const url of markup.embeds||[])if(!visited.has(url)&&parent.depth<MAX_EMBED_DEPTH)
    queue.push({url,embedded:true,depth:parent.depth+1,referer:parent.url,chain:[...parent.chain,host(url)],server:parent.server||markup.servers?.[url]||null});
   if(markup.next&&!visited.has(markup.next)&&!parent.embedded)queue.push({url:markup.next,depth:0,chain:[host(markup.next)]});
  };
  const sourceOf=(current,url)=>({server:current.server||(current.embedded?current.chain[1]||null:null),host:host(url),chain:current.chain.slice(0,MAX_EMBED_DEPTH+1),pageUrl:first.url,playerUrl:current.embedded?current.url:null});
  if(first.known)add({url:first.url,...first.known,size:first.size,label:"Original media"});
  else {
   title||=first.markup.title;isProtected||=first.markup.protected;
   const root={url:first.url,depth:0,chain:[host(first.url)]};
   for(const item of first.markup.items)add({...item,source:sourceOf(root,item.url)});
   const queue=[];enqueue(queue,first.markup,root);
   while(queue.length&&items.length<MAX_ITEMS){
    combined.throwIfAborted();const current=queue.shift();if(visited.has(current.url))continue;
    if(current.embedded?embedCount>=MAX_EMBED_PAGES:pageCount>=MAX_PAGES)continue;
    visited.add(current.url);if(current.embedded)embedCount++;else pageCount++;
    let entry;try{entry=await this.fetch(current.url,combined,true,current.embedded?{referer:current.referer}:{})}catch(error){combined.throwIfAborted();continue}
    if(entry.url!==current.url){if(visited.has(entry.url))continue;visited.add(entry.url)}
    const resolved={...current,url:entry.url};
    if(entry.known){add({url:entry.url,...entry.known,size:entry.size,label:current.embedded?"Embedded player media":"Original media",source:sourceOf(resolved,entry.url)});continue}
    if(!entry.markup)continue;
    title||=entry.markup.title;isProtected||=entry.markup.protected;
    for(const item of entry.markup.items)add({...item,label:current.embedded?"Embedded player · "+item.label:item.label,source:sourceOf(resolved,item.url)});
    enqueue(queue,entry.markup,resolved);
   }
  }
  if(!items.length&&isProtected)throw Object.assign(Error("This player is configured for DRM-protected playback. Downbound does not download protected media."),{code:"MEDIA_DRM_PROTECTED"});
  if(!items.length)throw Object.assign(Error("No explicit downloadable media was found. Open the page in a connected browser and scan Website resources."),{code:"MEDIA_NOT_FOUND"});
  if (first.markup) {
   const manifests = items.filter(item => item.stream === "hls");
   const selected = manifests.slice(0, MAX_PROBES);
   for (let offset = 0; offset < selected.length; offset += MANIFEST_PROBES_PER_BATCH) {
    combined.throwIfAborted();
    await Promise.all(selected.slice(offset, offset + MANIFEST_PROBES_PER_BATCH).map(async item => {
     try {
      const probe = await this.fetch(item.url, combined);
      if (probe.known?.stream === "hls") {
       Object.assign(item, probe.known);
       return;
      }
      item.reason = "invalid source";
     } catch (error) {
      item.reason = unavailableReason(error);
     }
     item.unverified = true;
    }));
   }
   combined.throwIfAborted();
   for (const item of manifests.slice(MAX_PROBES)) {
    item.unverified = true;
    item.reason = "not checked";
   }
  }
  const ffmpeg=items.some(x=>x.stream)&&await fs.access(path.join(this.binPath,process.platform==="win32"?"ffmpeg.exe":"ffmpeg")).then(()=>true,()=>false);
  const formats=items.map((x,i)=>{
   let name;try{name=decodeURIComponent(new URL(x.url).pathname.split("/").pop()||"media")}catch{name="media"}
   if(x.stream)name=name.replace(/\.(?:mpd|m3u8)$/i,"")+".mp4";
   if(!name.toLowerCase().endsWith("."+x.ext))name+="."+x.ext;
   name=sanitizeFilename(name).slice(0,180);if(!stemOf(name,x.ext))name=sanitizeFilename(fallbackStem(x.url,title)+"."+x.ext).slice(0,180);
   const quality=x.unverified?"HLS - analyze manifest directly"+(x.reason?" ("+x.reason+")":""):x.live?"Live HLS - record video + audio":x.stream?x.stream.toUpperCase()+" · automatic tracks":x.label+" · "+name;
   // Distinguish servers/players so the user can see which source this is.
   const server=x.source?.server?String(x.source.server).slice(0,60)+" · ":"";
   return {formatId:"universal-"+i,group:x.group,ext:x.ext,quality:server+quality,...(x.source?{source:{server:x.source.server||null,host:x.source.host,chain:x.source.chain}}:{}),...(x.live?{liveRecording:true}:{}),hasVideo:x.group==="video",hasAudio:x.group==="audio",audioUnknown:x.group==="video",mergeAudio:false,available:!x.unverified&&(!x.stream||ffmpeg),...(x.unverified?{requiresDirectAnalysis:true,...(x.reason?{unavailableReason:x.reason}:{})}:{}),requiresFfmpeg:!!x.stream,filesize:x.size||0,protocol:x.stream||"https",transfer:{url:x.recordingUrl||x.url,filename:name,mimeType:x.mime,...(x.stream?{type:"universal-public-adaptive",sourceType:x.stream,...sourceContextFor(x)}:{networkPolicy:POLICY})}}
  });
  return {result:{title:title||new URL(first.url).hostname,description:"Explicit public media resources; select the intended item.",tags:[],extractor:"Universal Website Grabber",duration:null,live:items.some(x=>x.live),thumbnail:null,thumbnails:[],subtitles:[],directDownloadOnly:true,formats},tools:{ytdlp:false,ffmpeg}};
 }
}
module.exports={UniversalMediaProvider,parseMarkup,classify,resource,unavailableReason};

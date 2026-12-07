(() => {
"use strict";
const MAX_ITEMS=200,MAX_PLAYERS=60,MAX_SCAN_NODES=2500;
const MEDIA_EXT=/\.(?:mp4|m4v|mov|webm|ogv|mkv|mp3|m4a|aac|ogg|opus|flac|wav|m3u8|mpd)$/i;
const FILE_EXT=/\.(?:pdf|epub|docx?|xlsx?|pptx?|od[ftsp]|csv|txt|rtf|zip|7z|rar|tar|gz|bz2|xz|iso|dmg|msi|exe|apk|deb|rpm|jpe?g|png|webp|gif|avif|svg|tiff?|bmp|ico|psd|ai|heic|mobi|srt|vtt|torrent)$/i;
const normalize=(raw,base)=>{try{if(typeof raw!=="string"||!raw.trim()||raw.length>8192)return null;const u=new URL(raw,base);if(!["http:","https:"].includes(u.protocol)||u.username||u.password)return null;u.hash="";return u.href}catch{return null}};
const typeFor=(url,mime="")=>{const p=new URL(url).pathname;mime=String(mime).toLowerCase().split(";")[0].trim();if(/\.m3u8$/i.test(p)||/mpegurl/.test(mime))return "hls";if(/\.mpd$/i.test(p)||mime==="application/dash+xml")return "dash";if(/^(video|audio)\//.test(mime)||MEDIA_EXT.test(p))return "media";if(FILE_EXT.test(p))return "file";return null};

function randomId(){return globalThis.crypto.randomUUID?.()||Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,"0")).join("")}
function playerPresentation(player){
 let visibility="unknown",visibleArea=0;
 try{
  const rect=player.getBoundingClientRect?.(),view=player.ownerDocument?.defaultView,style=view?.getComputedStyle?.(player);
  if(rect&&view&&style){
   const viewportWidth=Math.max(0,Number(view.innerWidth)||0),viewportHeight=Math.max(0,Number(view.innerHeight)||0);
   const cssVisible=style.display!=="none"&&style.visibility!=="hidden"&&Number(style.opacity??1)>0;
   const intersects=Number(rect.right)>0&&Number(rect.bottom)>0&&Number(rect.left)<viewportWidth&&Number(rect.top)<viewportHeight;
   visibility=!cssVisible?"hidden":intersects?"visible":"offscreen";
   if(visibility==="visible"){const visibleWidth=Math.max(0,Math.min(Number(rect.right),viewportWidth)-Math.max(Number(rect.left),0)),visibleHeight=Math.max(0,Math.min(Number(rect.bottom),viewportHeight)-Math.max(Number(rect.top),0));visibleArea=Math.min(40000000,Math.round(visibleWidth*visibleHeight))}
  }
 }catch{}
 return {visibility,visibleArea,muted:player.muted===true||player.volume===0};
}
function readMseEvidence(win,timeout=180){
 return new Promise(resolve=>{
  const nonce=randomId(),finish=value=>{clearTimeout(timer);win.removeEventListener("message",onMessage);resolve(value)};
  const onMessage=e=>{
   if(e.source!==win||e.origin!==win.location.origin||e.data?.type!=="downbound:mse-snapshot-result"||e.data.nonce!==nonce||!Array.isArray(e.data.records))return;
   finish(e.data.records.slice(0,60));
  };
  const timer=setTimeout(()=>finish([]),timeout);
  win.addEventListener("message",onMessage);
  win.postMessage({type:"downbound:mse-snapshot",nonce},win.location.origin);
 });
}
function associateMse(snapshot,records,doc,page,engine){
 const players=doc.querySelectorAll("video,audio"),byBlob=new Map();
 for(let i=0;i<Math.min(players.length,MAX_PLAYERS);i++){
  const s=engine.read(players[i],page);
  if(s.mse&&!s.protected&&s.src.startsWith("blob:")&&(!players[i].src||players[i].src===s.src)){
   byBlob.set(s.src,byBlob.has(s.src)?null:s);
  }
 }
 for(const r of records){
  if(!r||typeof r.blob!=="string"||!Array.isArray(r.tracks))continue;
  const player=byBlob.get(r.blob),session=player&&snapshot.sessions.find(s=>s.id===player.id);if(!session||session.failed)continue;
  const tracks=[];
  for(const t of r.tracks.slice(0,12)){
   if(!t||typeof t.mime!=="string"||!Array.isArray(t.urls))continue;
   const mime=t.mime.toLowerCase().slice(0,160);
   if(!/^(video|audio)\//.test(mime))continue;
   const urls=[...new Set(t.urls.slice(0,32).map(u=>normalize(u,page)).filter(Boolean))];
   tracks.push({mime,urls,unattributed:Number.isInteger(t.unattributed)?Math.max(0,Math.min(t.unattributed,100000)):0});
  }
  if(tracks.length)session.mseEvidence=tracks;
 }
 return snapshot;
}

class AttributionEngine{
 constructor({id=randomId}={}){this.id=id;this.players=new WeakMap();this.watchedPlayers=new WeakSet()}
 read(player,page){
  const declared=String(player.src||""),src=String(player.currentSrc||declared||""),kind=String(player.tagName||"").toLowerCase();
  let s=this.players.get(player);
  if(!s||s.src!==src||s.declared!==declared||s.page!==page){s={id:this.id(),src,declared,page,protected:false};this.players.set(player,s)}
  if(player.mediaKeys)s.protected=true;
  const mse=src.startsWith("blob:")||!!player.srcObject;
  const url=s.protected||mse||(declared&&src!==declared)?null:normalize(src,page);
  return {id:s.id,kind,src,url,protected:s.protected,mse,active:!player.paused&&!player.ended&&player.readyState>=2,...playerPresentation(player),width:Number(player.videoWidth)||0,height:Number(player.videoHeight)||0,duration:Number.isFinite(player.duration)?player.duration:null};
 }
 reset(player){const old=this.players.get(player);if(old){old.id=this.id();/* Keep protection sticky for same source. */}}
 encrypted(player,page){this.read(player,page);this.players.get(player).protected=true}
 watchShadowPlayer(player){
  if(this.watchedPlayers.has(player))return;
  this.watchedPlayers.add(player);
  // The encrypted event does not cross a shadow boundary. Bind directly so
  // later scans and the handoff recheck see the protected state of this source.
  player.addEventListener("encrypted",()=>this.encrypted(player,player.ownerDocument.URL));
  for(const event of ["emptied","loadstart"])player.addEventListener(event,()=>this.reset(player));
 }
 scan(doc,page){
  const items=[],seen=new Set(),sessions=[];let truncated=false;
  const add=x=>{if(!x.url||seen.has(x.url))return;if(items.length>=MAX_ITEMS){truncated=true;return}seen.add(x.url);items.push(x)};
  const addPlayer=(player,shadow=false)=>{
   if(sessions.length>=MAX_PLAYERS){truncated=true;return}
   if(shadow)this.watchShadowPlayer(player);
   const s=this.read(player,page);
   const declared=s.url&&Array.from(player.querySelectorAll("source")).find(x=>normalize(x.src,page)===s.url);
   const type=s.url&&typeFor(s.url,declared?.type);
   // The desktop handles explicit manifests when the browser lacks a native parser.
   const failed=!s.protected&&Boolean(player.error)&&!(player.error.code===4&&(type==="hls"||type==="dash"));
   const resolved=Boolean(!failed&&s.url&&(!shadow||(player.readyState>=2&&normalize(player.currentSrc,page)===s.url&&["hls","dash","media"].includes(type))));
   sessions.push({id:s.id,kind:s.kind,protected:s.protected,mse:s.mse,active:s.active&&!failed,visibility:s.visibility,visibleArea:s.visibleArea,muted:s.muted,resolved,failed,loading:!resolved&&!s.protected&&!player.error&&player.networkState===2&&player.readyState<2});
   if(resolved)
    add({id:s.id,url:s.url,kind:type==="hls"||type==="dash"?"media":"file",resourceType:type||"media",attribution:s.active?"active-player":"player-source",label:(s.kind==="audio"?"Audio":"Video")+(s.height?" · "+s.height+"p":""),sessionId:s.id});
   // No guessed pairing of adjacent network requests; blob/MSE and encrypted sessions remain unresolved.
  };
  const players=doc.querySelectorAll("video,audio");
  for(let i=0;i<Math.min(players.length,MAX_PLAYERS);i++)addPlayer(players[i]);
  if(players.length>MAX_PLAYERS)truncated=true;
  const addLink=(e,shadow=false)=>{
   const image=String(e.tagName).toLowerCase()==="img";
   const url=normalize(image?(e.currentSrc||e.src):e.href,page);if(!url)return;
   const t=typeFor(url);
   if(!image&&!t&&!e.hasAttribute("download"))return;
   // Media inside an open component must come from a verified native player.
   if((shadow||sessions.some(s=>s.protected))&&t&&["media","hls","dash"].includes(t))return;
   add({id:"link:"+url,url,kind:["hls","dash"].includes(t)?"media":"file",resourceType:t||"file",attribution:image?"page-image":"declared-link",label:String(image?(e.alt||"Image"):(e.textContent||"Download link")).trim().replace(/\s+/g," ").slice(0,100)||"File"})
  };
  const links=doc.querySelectorAll("a[href],img[src],img[srcset]");
  const shadowLinks=[];
  if(links.length>MAX_SCAN_NODES)truncated=true;
  if(typeof doc.createTreeWalker==="function"){
   const roots=[doc];let visited=0;
   for(let r=0;r<roots.length&&visited<MAX_SCAN_NODES;r++){
    const walker=doc.createTreeWalker(roots[r],1);let node;
    while((node=walker.nextNode())){
     if(++visited>MAX_SCAN_NODES){truncated=true;break}
     if(r>0&&node.matches?.("video,audio"))addPlayer(node,true);
     if(r>0&&node.matches?.("a[href],img[src],img[srcset]"))shadowLinks.push(node);
     if(node.shadowRoot?.mode==="open"){
      if(roots.length<33)roots.push(node.shadowRoot);
      else truncated=true;
     }
    }
   }
   if(visited>=MAX_SCAN_NODES)truncated=true;
  }
  for(let i=0;i<Math.min(links.length,MAX_SCAN_NODES);i++)addLink(links[i]);
  for(const link of shadowLinks)addLink(link,true);

  return {page,items,sessions,truncated};
 }
}
function matchSelection(snapshot,selection){
 if(!snapshot||!Array.isArray(snapshot.items)||!selection||typeof selection.id!=="string")return null;
 return snapshot.items.find(x=>x.id===selection.id&&x.url===selection.url&&x.kind===selection.kind&&x.sessionId===selection.sessionId)||null;
}
function detectedMediaMatches(items,url,frameId){
 if(!Array.isArray(items)||typeof url!=="string"||!Number.isInteger(frameId)||frameId<0)return false;
 return items.some(item=>item?.url===url&&(Number.isInteger(item.frameId)?item.frameId:0)===frameId);
}
// Narrow a frame's observed manifests to the ones related to this player's
// own attributed segments (same host, or a manifest directory containing a
// segment). Unrelated manifests such as ad or preview streams are dropped.
// This is only a pre-filter: the desktop still requires a unique exact plan
// match, and an empty or still-ambiguous result stays ineligible.
function rankManifestCandidates(candidates,segmentUrls,limit=4){
 if(!Array.isArray(candidates)||!Array.isArray(segmentUrls))return [];
 if(candidates.length<=limit)return candidates;
 const segments=segmentUrls.map(u=>{try{return new URL(u)}catch{return null}}).filter(Boolean);
 const score=c=>{let m;try{m=new URL(c.url)}catch{return 0}
  const dir=m.pathname.slice(0,m.pathname.lastIndexOf("/")+1);
  if(segments.some(s=>s.origin===m.origin&&dir.length>1&&s.pathname.startsWith(dir)))return 2;
  return segments.some(s=>s.hostname===m.hostname)?1:0;};
 const scored=candidates.map(c=>({c,s:score(c)}));
 for(const level of [2,1]){const related=scored.filter(x=>x.s>=level).map(x=>x.c);if(related.length&&related.length<=limit)return related}
 return candidates;
}
const exports={rankManifestCandidates,AttributionEngine,normalize,typeFor,matchSelection,detectedMediaMatches,associateMse,readMseEvidence,MAX_ITEMS};
globalThis.DownboundMediaAttribution=exports;
if(typeof module==="object"&&module.exports)module.exports=exports;
if(typeof document!=="undefined"&&typeof document.addEventListener==="function"&&/^https?:$/.test(location.protocol)){
 const engine=new AttributionEngine();globalThis.DownboundAttributionEngine=engine;
 const api=globalThis.browser||globalThis.chrome;
 if(api?.storage?.local){const enable=value=>window.postMessage({type:"downbound:mse-enable",enabled:value},location.origin);api.storage.local.get(["downboundExtensionEnabled"]).then(x=>enable(x.downboundExtensionEnabled!==false)).catch(()=>{});api.storage.onChanged.addListener((changes,area)=>{if(area==="local"&&changes.downboundExtensionEnabled)enable(changes.downboundExtensionEnabled.newValue!==false)})}
 const media=e=>e.target?.matches?.("video,audio");
 document.addEventListener("encrypted",e=>{if(media(e))engine.encrypted(e.target,location.href)},true);
 for(const event of ["emptied","loadstart"])document.addEventListener(event,e=>{if(media(e))engine.reset(e.target)},true);
}
})();

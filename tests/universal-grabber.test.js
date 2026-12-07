"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{Readable}=require("node:stream"),{UniversalMediaProvider,parseMarkup}=require("../src/main/media/UniversalMediaProvider"),{MediaDetector}=require("../src/main/media/MediaDetector"),{validatePublicUrl,createPublicLookup}=require("../src/main/engine/public-transfer-policy"),{AdaptivePlaybackDownloader}=require("../src/main/engine/AdaptivePlaybackDownloader"),{PlaybackDownloadRouter}=require("../src/main/media/PlaybackDownloadRouter"),{AttributionEngine,matchSelection,detectedMediaMatches,normalize}=require("../src/extension/media-attribution");

test("open web components report a selected native source and revoke it on encrypted playback", () => {
 const url="https://video.example.org/component.mp4";
 const document={URL:"https://video.example.org/watch",querySelectorAll:()=>[]};
 const events=new EventTarget();
 const player=Object.assign(events,{ownerDocument:document,querySelectorAll:()=>[],matches:selector=>selector==="video,audio",tagName:"VIDEO",readyState:2,paused:false,src:url,currentSrc:url});
 const root={mode:"open"};
 const host={shadowRoot:root};
 document.createTreeWalker=parent=>{
  const candidates=(parent===root?[player]:[host]).values();
  return {nextNode:()=>candidates.next().value||null};
 };
 const engine=new AttributionEngine();
 const first=engine.scan(document,document.URL);
 assert.equal(first.items[0].url,url);
 assert.equal(first.items[0].attribution,"active-player");
 player.readyState=0;
 assert.deepEqual(engine.scan(document,document.URL).items,[]);
 player.readyState=2;
 player.dispatchEvent(new Event("encrypted"));
 const protectedScan=engine.scan(document,document.URL);
 assert.equal(protectedScan.sessions[0].protected,true);
 assert.equal(matchSelection(protectedScan,first.items[0]),null);
 root.mode="closed";
 assert.deepEqual(engine.scan(document,document.URL).sessions,[]);
});
const page="https://public-media.example.org/catalog";

test("failed playback withdraws the native source while preserving explicit adaptive format support",()=>{
 const engine=new AttributionEngine();
 const player={tagName:"VIDEO",src:"https://public-media.example.org/clip.mp4",readyState:2,paused:false,querySelectorAll:()=>[]};
 const document={querySelectorAll:selector=>selector==="video,audio"?[player]:[]};
 const first=engine.scan(document,page);
 assert.equal(first.items.length,1);
 player.error={code:2};
 const failed=engine.scan(document,page);
 assert.equal(failed.sessions[0].failed,true);
 assert.equal(failed.sessions[0].active,false);
 assert.equal(failed.sessions[0].loading,false);
 assert.equal(matchSelection(failed,first.items[0]),null);
 player.src="https://public-media.example.org/playlist.m3u8";
 player.error={code:4};
 const adaptive=engine.scan(document,page);
 assert.equal(adaptive.sessions[0].failed,false);
 assert.equal(adaptive.items[0].resourceType,"hls");
});
function fixture(body,mime="text/html",url=page,status=200){
 const response=Readable.from([Buffer.from(body)]);response.statusCode=status;response.headers={"content-type":mime,"content-length":String(Buffer.byteLength(body))};return {response,url};
}
test("public discovery extracts explicit media, ignores scripts/comments, rejects local URLs and only follows same-origin rel next",()=>{
 const r=parseMarkup('<title>Media &amp; files</title><!-- <video src="/fake.mp4"> --><script>let x="<video src=\\"/fake2.mp4\\">"</script><video src="/one.mp4"><source src="/two.webm" type="video/webm"></video><audio src="/song.mp3"></audio><a href="/one.mp4#dup">Duplicate</a><a href="https://127.0.0.1/x.mp4">Local</a><a href="https://other.org/next" rel="next">Not next</a><a rel="next" href="/more">Next</a>',page);
 assert.equal(r.title,"Media & files");assert.deepEqual(r.items.map(x=>x.url),["https://public-media.example.org/one.mp4","https://public-media.example.org/two.webm","https://public-media.example.org/song.mp3"]);assert.equal(r.next,"https://public-media.example.org/more");
});
test("unknown public page fallback reuses native selection and dedupes bounded pagination",async()=>{
 const calls=[],provider=new UniversalMediaProvider({requestImpl:async(url,opts)=>{calls.push(url);assert.equal(opts.networkPolicy,"universal-public");assert.equal(opts.sameOriginOnly,true);return fixture(url===page?'<video src="/clip.mp4"></video><a rel="next" href="/two">Next</a>':'<video src="/clip.mp4"></video><audio src="/song.mp3"></audio><a rel="next" href="/catalog">Cycle</a>',"text/html",url)}});
 const d=new MediaDetector({wrapper:{},universalProvider:provider});const r=await d.getFormats(page);assert.equal(calls.length,2);assert.equal(r.formats.length,2);assert.equal(r.formats[0].transfer,undefined);const selection=d.selection({analysisId:r.analysisId,formatId:r.formats[1].formatId});assert.equal(selection.directTransfer.url,"https://public-media.example.org/song.mp3");assert.equal(selection.directTransfer.networkPolicy,"universal-public");
});
test("the Witanime watch-page analysis path selects the generic provider and preserves query while dropping fragment",async()=>{
 const url="https://witanime.site/watch/one-piece/1180?episode=1180#player",calls=[];
 const provider=new UniversalMediaProvider({requestImpl:async(requestUrl,options)=>{calls.push({url:requestUrl,options});return fixture('<title>One Piece</title><video data-src="https://cdn.example.org/episode.mp4?sig=private"></video>',"text/html",requestUrl)}});
 const detector=new MediaDetector({wrapper:{},universalProvider:provider,logger:{warn(){throw Error("Unexpected provider-resolution diagnostic")}}});
 const resolved=detector.providers.resolveDetailed(url);
 assert.equal(resolved.provider.id,"universal-public");assert.equal(resolved.diagnostics.selectedProviderId,"universal-public");
 const result=await detector.getFormats(url);
 assert.equal(result.extractor,"Universal Website Grabber");assert.equal(result.formats.length,1);
 assert.equal(calls[0].url,"https://witanime.site/watch/one-piece/1180?episode=1180");
 assert.equal(calls[0].options.networkPolicy,"universal-public");assert.equal(calls[0].options.sameOriginOnly,true);
 assert.equal(result.formats[0].formatId,"universal-0");
});
test("provider-resolution diagnostics expose decisions but never URL paths or query values",async()=>{
 const logged=[];const detector=new MediaDetector({wrapper:{},logger:{warn:(...args)=>logged.push(args)}});
 await assert.rejects(detector.getFormats("https://127.0.0.1/private/watch?token=secret#player"),error=>error.code==="MEDIA_PROVIDER_UNAVAILABLE");
 assert.equal(logged.length,1);const serialized=JSON.stringify(logged[0]);
 assert.equal(serialized.includes("/private/watch"),false);assert.equal(serialized.includes("secret"),false);
 assert.equal(logged[0][1].host,"127.0.0.1");assert.equal(logged[0][1].hasQuery,true);assert.equal(logged[0][1].hasFragment,true);
 assert.ok(logged[0][1].providerAttempts.some(item=>item.id==="universal-public"&&item.supported===false));
});

test("website analysis validates at most three HLS candidates at once and keeps display order", async () => {
 const manifest = "#EXTM3U\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST\n";
 const urls = Array.from({length: 9}, (_, index) => `${page}/clip-${index}.m3u8`);
 const checked = [];
 let active = 0, highest = 0;
 const provider = new UniversalMediaProvider({requestImpl: async url => {
  if (url === page) return fixture(urls.map(source => `<video src="${source}"></video>`).join(""), "text/html", url);
  checked.push(url);
  active++;
  highest = Math.max(highest, active);
  await new Promise(resolve => setTimeout(resolve, url === urls[0] ? 15 : 5));
  active--;
  return fixture(manifest, "application/vnd.apple.mpegurl", url);
 }});
 const {result} = await provider.getFormats(page);
 assert.equal(highest, 3);
 assert.deepEqual(checked, urls.slice(0, 8));
 assert.deepEqual(result.formats.map(format => format.transfer.url), urls);
 assert.equal(result.formats.at(-1).unavailableReason, "not checked");
});
test("rejects protected adaptive manifest and private origins; no provider fallback for social sites",async()=>{
 const provider=new UniversalMediaProvider({requestImpl:async(url)=>fixture('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST\n',"application/vnd.apple.mpegurl",url)});
 await assert.rejects(provider.getFormats(page+"/a.m3u8"),/Encrypted/i);
 for(const url of ["http://example.org/a","https://127.0.0.1/a","https://localhost/a","https://private.internal/a","https://user:pass@example.org/a","https://example.org:8080/a"])assert.throws(()=>validatePublicUrl(url,"universal-public"));
 assert.equal(provider.supports("https://www.instagram.com/reel/abc/"),false);
 const lookup=createPublicLookup((h,o,cb)=>cb(null,[{address:"93.184.216.34",family:4},{address:"127.0.0.1",family:4}]));
 await assert.rejects(new Promise((resolve,reject)=>lookup("example.org",{},(err,v)=>err?reject(err):resolve(v))),/public addresses/);
});
test("public manifest uses existing adaptive router and rejects cross-origin media and credentials",async()=>{
 const url="https://public-media.example.org/index.m3u8";
 const engine=new AdaptivePlaybackDownloader({url,playbackSite:"universal",playbackSourceType:"hls",savePath:process.cwd(),headers:{}});
 assert.equal(engine.isAllowedResource("universal","https://public-media.example.org/part.ts"),true);assert.equal(engine.isAllowedResource("universal","https://other.org/part.ts"),false);
 assert.throws(()=>new AdaptivePlaybackDownloader({url,playbackSite:"universal",playbackSourceType:"hls",headers:{Cookie:"secret"}}),/unsupported request header/);
 const d=new MediaDetector({wrapper:{},universalProvider:new UniversalMediaProvider({requestImpl:async()=>fixture("#EXTM3U\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST\n","application/vnd.apple.mpegurl",url),binPath:(require("node:fs").existsSync(require("node:path").resolve(__dirname,"../bin/ffmpeg.exe"))?require("node:path").resolve(__dirname,"../bin"):require("node:path").resolve(__dirname,"../../../bin"))})});
 const info=await d.getFormats(url);
 if(info.formats[0].available){const selection=d.selection({analysisId:info.analysisId,formatId:info.formats[0].formatId});let item;await new PlaybackDownloadRouter().enqueue(selection.playback,{}, {addDownload:async x=>{item=x;return "job"}});assert.equal(item.playbackSite,"universal");assert.equal(item.playbackUrl,url)}
});
test("clear HLS may reference validated external CDN origins declared by its manifests",async()=>{
 const root="https://public-media.example.org/master.m3u8",variant="https://video-cdn.example.net/variant.m3u8",segment="https://segments.example-cdn.net/part.ts";
 const master="#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS=\"avc1.4d401e,mp4a.40.2\"\n"+variant+"\n";
 const media="#EXTM3U\n#EXTINF:6,\n"+segment+"\n#EXT-X-ENDLIST\n",calls=[];
 const engine=new AdaptivePlaybackDownloader({url:root,playbackSite:"universal",playbackSourceType:"hls",savePath:process.cwd(),headers:{}},{request:async(url,options)=>{
  calls.push({url,options});const body=url===root?master:media;const response=Readable.from([Buffer.from(body)]);response.statusCode=200;response.headers={"content-length":String(Buffer.byteLength(body))};return {response,url};
 }});
 const plan=await engine.resolvePlan();
 assert.equal(plan.resources[0].url,segment);assert.equal(calls.length,2);
 assert.ok(calls.every(call=>call.options.networkPolicy==="universal-public"&&call.options.sameOriginOnly===false));
 assert.equal(engine.isAllowedResource("universal",variant),true);assert.equal(engine.isAllowedResource("universal",segment),true);
 assert.equal(engine.isAllowedResource("universal","https://unlisted.example.net/part.ts"),false);
 assert.equal(calls[1].options.allowRedirect("https://segments.example-cdn.net/redirect.ts"),true);
 assert.equal(calls[1].options.allowRedirect("https://unlisted.example.net/redirect.ts"),false);
 assert.throws(()=>engine.authorizeManifestResources("#EXTM3U\n#EXTINF:6,\nhttps://127.0.0.1/private.ts\n#EXT-X-ENDLIST\n",root,"hls"),/public HTTPS/i);
 await assert.rejects(engine.fetchManifest("https://unlisted.example.net/master.m3u8","hls"),/outside the supported platform CDN/i);
});
test("clear DASH may reference public CDN resources declared by its MPD",async()=>{
 const url="https://public-media.example.org/manifest.mpd",resource="https://video-cdn.example.net/episode.mp4",calls=[];
 const body='<MPD type="static" mediaPresentationDuration="PT2S"><Period><AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="v" width="640" height="360"><BaseURL>'+resource+'</BaseURL></Representation></AdaptationSet></Period></MPD>';
 const engine=new AdaptivePlaybackDownloader({url,playbackSite:"universal",playbackSourceType:"dash",savePath:process.cwd(),headers:{}},{request:async(requestUrl,options)=>{
  calls.push({url:requestUrl,options});const response=Readable.from([Buffer.from(body)]);response.statusCode=200;response.headers={"content-length":String(Buffer.byteLength(body))};return {response,url:requestUrl};
 }});
 const plan=await engine.resolvePlan();assert.equal(plan.resources[0].url,resource);assert.equal(calls[0].options.sameOriginOnly,false);
 assert.equal(engine.isAllowedResource("universal",resource),true);assert.equal(engine.isAllowedResource("universal","https://unlisted.example.net/episode.mp4"),false);
});
test("cancellation propagates to public discovery and stops pagination",async()=>{
 const c=new AbortController();const p=new UniversalMediaProvider({requestImpl:async(url,opts)=>{assert.equal(opts.signal.aborted,false);c.abort();return fixture('<video src="/a.mp4">',"text/html",url)}});await assert.rejects(p.getFormats(page,{signal:c.signal}),/abort/i);
});
function player(src,opts={}){return {tagName:"VIDEO",currentSrc:src,src:"",paused:false,ended:false,readyState:4,videoWidth:640,videoHeight:360,duration:10,querySelectorAll:()=>[],...opts}}
function doc(players,links=[]){return {querySelectorAll:s=>s==="video,audio"?players:links}}
test("per-player sessions reject recycled identity and never attach prefetch to blob-backed player",()=>{
 let n=0;const a=new AttributionEngine({id:()=>String(++n)}),v=player("https://cdn.example.org/a.mp4"),other=player("blob:https://public-media.example.org/1");
 const before=a.scan(doc([v,other]),page);assert.equal(before.items.length,1);assert.equal(before.sessions[1].mse,true);assert.equal(before.sessions[1].resolved,false);
 v.currentSrc="https://cdn.example.org/b.mp4";const after=a.scan(doc([v,other]),page);assert.equal(matchSelection(after,before.items[0]),null);assert.notEqual(after.items[0].sessionId,before.items[0].sessionId);
 a.encrypted(v,page);assert.equal(a.scan(doc([v]),page).items.length,0);assert.equal(a.scan(doc([v]),page).sessions[0].protected,true);
});
test("player scan reports visibility and muted state without silently filtering genuine players",()=>{
 const a=new AttributionEngine({id:()=>"player"}),v=player("https://cdn.example.org/episode.mp4",{getBoundingClientRect:()=>({left:0,top:0,right:640,bottom:360,width:640,height:360}),ownerDocument:{defaultView:{innerWidth:800,innerHeight:600,getComputedStyle:()=>({display:"block",visibility:"visible",opacity:"1"})}},muted:true});
 const snapshot=a.scan(doc([v]),page);assert.equal(snapshot.items.length,1);assert.equal(snapshot.items[0].attribution,"active-player");assert.equal(snapshot.sessions[0].visibility,"visible");assert.equal(snapshot.sessions[0].visibleArea,230400);assert.equal(snapshot.sessions[0].muted,true);
 v.ownerDocument.defaultView.getComputedStyle=()=>({display:"none",visibility:"hidden",opacity:"0"});
 const hidden=a.scan(doc([v]),page);assert.equal(hidden.sessions[0].visibility,"hidden");assert.equal(hidden.sessions[0].active,true);assert.equal(hidden.items.length,1);
});
test("detected media handoff is bound to the observed URL and browser frame",()=>{
 const items=[{url:"https://cdn.example.org/top.mp4",frameId:0},{url:"https://cdn.example.org/embed.m3u8?token=one",frameId:3}];
 assert.equal(detectedMediaMatches(items,items[0].url,0),true);
 assert.equal(detectedMediaMatches(items,items[1].url,3),true);
 assert.equal(detectedMediaMatches(items,items[1].url,0),false);
 assert.equal(detectedMediaMatches(items,"https://cdn.example.org/other.mp4",3),false);
 assert.equal(detectedMediaMatches(items,items[0].url,-1),false);
});
test("resource discovery supports files, image currentSrc, explicit download links and deduplication",()=>{
 const a=new AttributionEngine({id:()=>"1"}),link=(url,download=false)=>({tagName:"A",href:url,textContent:"File",hasAttribute:()=>download});
 const links=[link(page+"/report.pdf"),link(page+"/report.pdf#again"),link(page+"/download",true),link("javascript:alert(1)",true),{tagName:"IMG",currentSrc:page+"/full.webp",src:page+"/thumb.webp",alt:"Photo"}];
 const result=a.scan(doc([],links),page);assert.deepEqual(result.items.map(x=>x.url),[page+"/report.pdf",page+"/download",page+"/full.webp"]);assert.equal(normalize("",page),null);
});
const {normalizeEvidence,planMatches,matchManifest}=require("../src/main/media/MseManifestMatcher");
const manifest="https://public-media.example.org/video.mpd",video="https://public-media.example.org/v1.m4s",audio="https://public-media.example.org/a1.m4s";
const evidence={candidates:[{url:manifest,type:"dash"}],tracks:[{kind:"video",urls:[video],unattributed:0},{kind:"audio",urls:[audio],unattributed:0}]};
const plan={separateAudio:true,resources:[{track:"video",url:video},{track:"audio",url:audio}],identity:{type:"dash",resources:[[video,null],[audio,null]]}};
test("MSE match refuses unrelated prefetch, mismatched audio, range-only and ambiguous candidates",async()=>{
 assert.equal(planMatches(plan,evidence.tracks),true);
 assert.equal(planMatches(plan,[{kind:"video",urls:[video]},{kind:"audio",urls:[video]}]),false);
 assert.equal(planMatches(plan,[{kind:"video",urls:[video]}]),false);
 assert.equal(planMatches({...plan,resources:[{track:"video",url:video,range:{start:0,end:10}},{track:"audio",url:audio}]},evidence.tracks),false);
 assert.throws(()=>normalizeEvidence({...evidence,tracks:[{kind:"video",urls:[video],unattributed:1}]}),/provenance/);
 const makeEngine=()=>({controller:new AbortController(),resolvePlan:async()=>plan,isAllowedResource:()=>true});
 const selected=await matchManifest(page,normalizeEvidence(evidence),{makeEngine});assert.match(selected.expectedPlanHash,/^[a-f0-9]{64}$/);assert.equal(selected.requirePlaybackAudio,true);
 await assert.rejects(matchManifest(page,{...evidence,candidates:[...evidence.candidates,{type:"dash",url:manifest+"?other=1"}]},{makeEngine}),/No unique/);
 let item;await new PlaybackDownloadRouter().enqueue(selected,{source:"chrome",transferId:"test-id"},{addDownload:async x=>{item=x;return 1}});assert.equal(item.expectedPlanHash,selected.expectedPlanHash);assert.equal(item.browserTransferId,"test-id");assert.equal(item.requirePlaybackAudio,true);
});
test("MSE manifest mutation fails before any transfer or target reservation",async()=>{
 const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-mse-"));try{
 const e=new AdaptivePlaybackDownloader({url:manifest,playbackSite:"universal",playbackSourceType:"dash",savePath:dir,expectedPlanHash:"0".repeat(64),headers:{},reserveTarget:()=>{throw Error("Unexpected reserve")}});
 e.resolvePlan=async()=>plan;let error;e.on("error",(id,x)=>{error=x});await e.start();assert.equal(e.status,"failed");assert.match(String(error?.message||error),/manifest changed/i);
 }finally{await fs.rm(dir,{recursive:true,force:true})}
});


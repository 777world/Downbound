"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{Readable}=require("node:stream"),{UniversalMediaProvider,parseMarkup}=require("../src/main/media/UniversalMediaProvider"),{MediaDetector}=require("../src/main/media/MediaDetector"),{validatePublicUrl,createPublicLookup}=require("../src/main/engine/public-transfer-policy"),{AdaptivePlaybackDownloader}=require("../src/main/engine/AdaptivePlaybackDownloader"),{PlaybackDownloadRouter}=require("../src/main/media/PlaybackDownloadRouter"),{AttributionEngine,matchSelection,normalize}=require("../src/extension/media-attribution");
const page="https://public-media.example.org/catalog";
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


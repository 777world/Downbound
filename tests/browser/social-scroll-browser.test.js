"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {chromium}=require("@playwright/test");
const {WebSocketServer}=require("../../src/main/browser-integration/WebSocketServer");
const {CHROMIUM_ID}=require("../../src/main/browser-integration/catalog");
const {MediaDetector}=require("../../src/main/media/MediaDetector");
const {PlaybackDownloadRouter}=require("../../src/main/media/PlaybackDownloadRouter");
const {postLink}=require("../../src/extension/social-links");
const {randomUUID}=require("node:crypto");
const WebSocket=require("ws");
const path=require("node:path");
const {waitFor}=require("../helpers");
const targets=[
 {id:"tiktok",page:"https://www.tiktok.com/foryou",post:n=>"https://www.tiktok.com/@test/video/"+(7390000000000000000n+BigInt(n)),host:"v16.tiktokcdn.com"},
 {id:"instagram",page:"https://www.instagram.com/reels/",post:n=>"https://www.instagram.com/reel/Fixture_"+n+"/",host:"scontent.cdninstagram.com"},
 {id:"facebook",page:"https://www.facebook.com/reel/",post:n=>"https://www.facebook.com/watch/?v="+(2202394560311100n+BigInt(n)),host:"video.fbcdn.net"}
];
test("browser scroll fixture: 12 consecutive recycled player identities per platform reach the authenticated desktop router", {timeout:90000},async t=>{
 const detector=new MediaDetector({wrapper:{},captureWaitMs:2000,binPath:path.resolve("bin")});
 const token="c".repeat(64),bridge=new WebSocketServer({port:0,clientTokens:{chrome:token},onMediaDetected:message=>detector.capture(message)});
 await new Promise((resolve,reject)=>{bridge.server.once("listening",resolve);bridge.server.once("error",reject)});
 t.after(()=>bridge.close());
 const socket=new WebSocket("ws://127.0.0.1:"+bridge.server.address().port,{origin:"chrome-extension://"+CHROMIUM_ID});
 await new Promise((resolve,reject)=>{socket.once("open",resolve);socket.once("error",reject)});
 t.after(()=>socket.terminate());
 const exchange=data=>new Promise((resolve,reject)=>{socket.once("message",raw=>{try{resolve(JSON.parse(raw))}catch(e){reject(e)}});socket.send(JSON.stringify(data))});
 assert.equal((await exchange({type:"authenticate",token,transport:"websocket"})).success,true);
 assert.equal((await exchange({type:"hello",browserId:"chrome",extensionId:CHROMIUM_ID,protocol:2})).success,true);
 const browser=await chromium.launch({channel:"chromium",headless:true});
 t.after(()=>browser.close());
 const report=[];
 for(const target of targets){
  const page=await browser.newPage({viewport:{width:900,height:600}});
  try{
   // All requests are intercepted; no traffic reaches social sites or CDNs.
   await page.route("**/*",route=>route.request().isNavigationRequest()?route.fulfill({contentType:"text/html",body:"<!doctype html><style>body{margin:0;height:10000px}article{position:fixed;top:0;width:100%;height:100vh}video{display:block;width:320px;height:480px}</style><article><video></video><a>Permalink</a></article>"}):route.abort());
   await page.goto(target.page);
   await page.addScriptTag({path:path.resolve("src/extension/social-links.js")});
   const posts=Array.from({length:12},(_,i)=>target.post(i+1));
   await page.evaluate(({posts,site,host})=>{
    const video=document.querySelector("video"),a=document.querySelector("a");
    let index=0;
    // One DOM element is reused, mirroring a virtualized feed. These are
    // simulated media properties, not live social playback or transfers.
    Object.defineProperties(video,{
      paused:{get:()=>false},ended:{get:()=>false},readyState:{get:()=>4},
      currentSrc:{get:()=>"https://"+host+"/clip-"+index+".mp4"+(site==="tiktok"?"?item_id="+posts[index].split("/").at(-1):"")}
    });
    const update=()=>{
     a.href=site==="instagram"?posts[index].replace("/reel/","/creator.name/reel/"):posts[index];
     document.body.dataset.index=String(index);
    };
    addEventListener("scroll",()=>{index=Math.min(posts.length-1,Math.floor(scrollY/500));update()});
    update();
   },{posts,site:target.id,host:target.host});
   const hashes=new Set();
   let previous;
   for(let i=0;i<posts.length;i++){
    if(i){await page.mouse.move(450,300);await page.mouse.wheel(0,500);await page.waitForFunction(n=>document.body.dataset.index===String(n),i);}
    const actual=await page.evaluate(()=>{const v=document.querySelector("video");return {post:DownboundSocialLinks.postForMediaElement(v,location.href),stream:v.currentSrc}});
    assert.equal(actual.post,posts[i],"wrong feed post at "+target.id+" "+i);
    assert.equal(hashes.has(actual.stream),false);hashes.add(actual.stream);
    const captureId=randomUUID();
    const paired=target.id!=="tiktok";
    const record={type:"media-detected",url:actual.stream,streamUrl:actual.stream,postUrl:actual.post,pageUrl:target.page,captureBinding:"social-playback-v1",captureId,active:true,sourceType:paired?"dash":"progressive",mimeType:paired?"application/dash+xml":"video/mp4",...(paired?{audioStreamUrl:"https://"+target.host+"/audio-"+i+".m4a"}:{})};
    socket.send(JSON.stringify(record));
    await exchange({type:"ping"});
    const analysis=await detector.getFormats(actual.post);
    const selection=detector.selection({analysisId:analysis.analysisId,formatId:analysis.formats[0].formatId}).playback;
    assert.equal(selection.postUrl,actual.post);
    assert.equal(selection.url,actual.stream);
    let routed;
    await new PlaybackDownloadRouter().enqueue(selection,{}, {addDownload:async data=>{routed=data;return "fixture-job"}});
    assert.equal(routed.url,actual.post);
    assert.equal(routed.playbackUrl,actual.stream);
    if(paired)assert.equal(routed.playbackAudioUrl,record.audioStreamUrl);
    if(previous)assert.notEqual(routed.playbackUrl,previous);
    previous=routed.playbackUrl;
   }
   report.push({provider:target.id,distinctPosts:posts.length,distinctMedia:hashes.size});
  }finally{await page.close()}
 }
 console.log("Simulated scroll identity/bridge/router coverage: "+JSON.stringify(report));
 assert.equal(report.reduce((sum,r)=>sum+r.distinctPosts,0),36);
});

test("Facebook opaque worker player opens only its exact post quality and rejects recycled handles",{timeout:30000},async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:900,height:600}});
 const url="https://www.facebook.com/reel/2202394560311119/";
 const post="https://www.facebook.com/watch/?v=2202394560311119";
 await p.route("**/*",r=>r.request().isNavigationRequest()?r.fulfill({contentType:"text/html",body:'<!doctype html><article><video style="display:block;width:400px;height:480px"></video></article>'}):r.abort());
 await p.goto(url);
 await p.evaluate(post=>{
  const attach=Element.prototype.attachShadow;Element.prototype.attachShadow=function(o){return attach.call(this,{...o,mode:"open"})};
  const v=document.querySelector("video");let handle={[Symbol.toStringTag]:"MediaSourceHandle"},paused=false;
  Object.defineProperties(v,{paused:{get:()=>paused},ended:{get:()=>false},readyState:{get:()=>4},currentSrc:{get:()=>""},srcObject:{get:()=>handle}});
  window.pausePlayer=()=>{paused=true;v.dispatchEvent(new Event("pause",{bubbles:true}));};
  window.requests=[];
  window.chrome={storage:{local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener:()=>{}}},runtime:{getURL:x=>x,sendMessage:async m=>{if(m.type==="download"){window.requests.push(m);return{success:true,id:"fixture"}}return null}}};
  window.DownboundHydratedSocialPlaybackSources=p=>p===post?[{streamUrl:"https://video.fbcdn.net/exact-video.mp4",audioStreamUrl:"https://video.fbcdn.net/exact-audio.m4a",sourceType:"dash",mimeType:"application/dash+xml",height:480}]:[];
  window.recycle=()=>{handle={[Symbol.toStringTag]:"MediaSourceHandle"};v.dispatchEvent(new Event("playing",{bubbles:true}));};
 },post);
 for(const f of ["social-links.js","overlay-preferences.js","injector.js"])await p.addScriptTag({path:path.resolve("src/extension",f)});
 const button=p.getByRole("button",{name:"Send media to Downbound"});await button.waitFor({timeout:7000});
 await p.evaluate(()=>window.pausePlayer());await button.waitFor({state:"visible",timeout:3000});await button.click();
 const quality=p.getByRole("button",{name:/480p.*Video with audio/});await quality.waitFor({timeout:7000});await quality.click();
 let requests=await p.evaluate(()=>window.requests);assert.equal(requests.length,1);assert.equal(requests[0].playback.postUrl,post);assert.equal(requests[0].playback.streamUrl,"https://video.fbcdn.net/exact-video.mp4");
 await button.click();await quality.waitFor({timeout:7000});
 await p.evaluate(()=>window.recycle());await quality.waitFor({state:"hidden",timeout:3000});
 requests=await p.evaluate(()=>window.requests);assert.equal(requests.length,1);
});

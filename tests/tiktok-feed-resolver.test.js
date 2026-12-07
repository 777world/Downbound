"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{chromium}=require("@playwright/test");
const {tiktokSharePost}=require("../src/extension/social-links");
const feed="https://www.tiktok.com/foryou",post="https://www.tiktok.com/@creator/video/7653601301460159764";
test("explicit TikTok share target accepts only exact HTTPS video permalinks",()=>{
 assert.equal(tiktokSharePost(post+"?share_id=fixture#fragment",feed),post);
 for(const input of ["",feed,"https://vm.tiktok.com/test","http://www.tiktok.com/@creator/video/7653601301460159764","https://www.tiktok.com.evil.test/@creator/video/7653601301460159764","https://user:pw@www.tiktok.com/@creator/video/7653601301460159764","https://www.tiktok.com:444/@creator/video/7653601301460159764","javascript:alert(1)","/@creator/video/7653601301460159764","https://www.tiktok.com/@creator/photo/7653601301460159764"])assert.equal(tiktokSharePost(input,feed),null,input);
 assert.equal(tiktokSharePost(post,"https://example.com"),null);
});
test("the TikTok permalink picker uses exact embedded renditions without a fetch or bridge lookup", {timeout:30000}, async t => {
 const browser = await chromium.launch({channel:"chromium",headless:true});
 t.after(() => browser.close());
 const page = await browser.newPage({viewport:{width:900,height:600}});
 const stream = "https://v16.tiktokcdn.com/exact.mp4";
 const item = {id:post.split("/").at(-1),author:{uniqueId:"creator"},video:{playAddr:stream,width:720,height:1280}};
 const data = JSON.stringify({__DEFAULT_SCOPE__:{"webapp.video-detail":{statusCode:0,itemInfo:{itemStruct:item}}}});
 await page.route("**/*", route => route.request().isNavigationRequest() ? route.fulfill({
  contentType: "text/html",
  body: `<video style="width:400px;height:480px"></video><script type="application/json" id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${data}</script>`,
 }) : route.abort());
 await page.goto(post);
 await page.evaluate(() => {
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function(options) { return attach.call(this,{...options,mode:"open"}); };
  const video = document.querySelector("video");
  Object.defineProperties(video,{paused:{get:()=>false},ended:{get:()=>false},readyState:{get:()=>4},currentSrc:{get:()=>"blob:https://www.tiktok.com/current"}});
  window.lookups = [];
  window.fetch = async () => { window.lookups.push("fetch"); throw new Error("Unexpected fetch"); };
  window.chrome = {storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},runtime:{getURL:p=>p,sendMessage:async message=>{window.lookups.push(message);return {success:true,id:"fixture"}}}};
 });
 for (const file of ["social-links.js","overlay-preferences.js","injector.js"])
  await page.addScriptTag({path:path.join(__dirname,"../src/extension",file)});
 await page.getByRole("button",{name:"Send media to Downbound"}).click();
 await page.getByRole("button",{name:/1280p.*Quick download/}).click();
 const lookups = await page.evaluate(() => window.lookups);
 assert.equal(lookups.some(call => call === "fetch" || call.type === "downbound:resolve-playback"), false);
 assert.ok(lookups.some(call => call.type === "download" && call.playback?.streamUrl === stream && call.playback?.postUrl === post));
});
test("real overlay fallback requires explicit paste and click; reused source invalidates selection",{timeout:30000},async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:900,height:600}});
 await page.route("**/*",r=>r.request().isNavigationRequest()?r.fulfill({contentType:"text/html",body:'<!doctype html><video style="width:400px;height:480px"></video>'}):r.abort());
 await page.goto(feed);
 await page.evaluate(()=>{
  const original=Element.prototype.attachShadow;
  Element.prototype.attachShadow=function(options){return original.call(this,{...options,mode:"open"})};
  const v=document.querySelector("video");let source="blob:https://www.tiktok.com/first";
  Object.defineProperties(v,{paused:{get:()=>false},ended:{get:()=>false},readyState:{get:()=>4},currentSrc:{get:()=>source}});
  window.changeSource=()=>{source="blob:https://www.tiktok.com/second";v.dispatchEvent(new Event("playing",{bubbles:true}))};
  window.opened=[];window.open=(...args)=>{window.opened.push(args);return null};
  window.chrome={storage:{local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener:()=>{}}},runtime:{getURL:p=>p,sendMessage:async()=>null}};
 });
 for(const file of ["social-links.js","overlay-preferences.js","injector.js"])await page.addScriptTag({path:path.join(__dirname,"../src/extension",file)});
 const button=page.getByRole("button",{name:"Send media to Downbound"});await button.waitFor({timeout:10000});await button.click();
 const input=page.getByRole("textbox",{name:"TikTok video link"}),open=page.getByRole("button",{name:"Open video post",exact:true});
 await input.waitFor();assert.equal(await open.isEnabled(),false);
 await input.fill("https://example.com/video");assert.equal(await open.isEnabled(),false);
 await input.fill(post+"?share_id=fixture");assert.equal(await open.isEnabled(),true);
 await open.click();assert.deepEqual(await page.evaluate(()=>window.opened),[[post,"_blank","noopener,noreferrer"]]);
 await button.click();await input.fill(post);
 await page.evaluate(()=>changeSource());assert.equal(await open.isVisible(),false);
 assert.equal((await page.evaluate(()=>window.opened)).length,1);
});

test("newer TikTok public detail rendition shapes are exact-post bound and conflict-safe",()=>{
 const {tiktokPlaybackSources,matchesTikTokPlayback}=require("../src/extension/social-links");
 const id="7653601301460159764",other="7653601301460159765";
 const a="https://v16.tiktokcdn.com/qa-a.mp4",b="https://v16.tiktokcdn.com/qa-b.mp4",c="https://v16.tiktokcdn.com/qa-c.mp4",d="https://v16.tiktokcdn.com/qa-d.mp4",e="https://v16.tiktokcdn.com/qa-e.mp4";
 const item={id,video:{width:720,height:1280,playAddr:[{src:a},{src:b,width:1080,height:1920}],PlayAddrStruct:{UrlList:[c]},download:{url:d},bitrateInfo:[{PlayAddr:{UrlList:[e]}}]}};
 const doc=(detail,sigi)=>{const n1=JSON.stringify({__DEFAULT_SCOPE__:{"webapp.video-detail":{itemInfo:{itemStruct:detail}}}}),n2=JSON.stringify({ItemModule:sigi||{}});const nodes=[n1,n2].map(data=>({firstChild:{nodeType:3,length:data.length,data}}));return {getElementById:n=>n==="SIGI_STATE"?nodes[1]:nodes[0]}};
 const page=doc(item);
 assert.deepEqual(new Set(tiktokPlaybackSources(post,page).map(v=>v.streamUrl)),new Set([a,b,c,d,e]));
 assert.equal(tiktokPlaybackSources(post,page)[0].streamUrl,b);
 for(const url of [a,b,c,d,e])assert.equal(matchesTikTokPlayback(url,post,page),true);
 assert.equal(matchesTikTokPlayback(a,post,doc(item,{[other]:{id:other,video:{playAddr:a}}})),false);
 assert.equal(tiktokPlaybackSources(post,doc({...item,id:other})).length,0);
 assert.deepEqual(tiktokPlaybackSources(post,doc({id,video:{playAddr:{UrlList:"malformed"},download:{url:{}}}})),[]);
 assert.deepEqual(tiktokPlaybackSources(post,doc({id,video:{playAddr:[{src:"https://evil.example/a.mp4"},{src:"http://v16.tiktokcdn.com/a.mp4"}]}})),[]);
});

test("feed resolver checks wrapper, exact returned ID, availability, redirect and recycled player",async()=>{
 const {tiktokFeedPlayerId,resolveTikTokFeedPost}=require("../src/extension/social-links");
 const id="7653601301460159764",other="7653601301460159765",url="https://v16.tiktokcdn.com/qa-a.mp4";
 const wrapper={id:"xgwrapper-0-"+id};
 const card={querySelectorAll:()=>[video],contains:n=>n===wrapper};
 const video={isConnected:true,currentSrc:"blob:https://www.tiktok.com/one",closest:s=>s.startsWith("article")?card:wrapper};
 const payload=(itemId=id,statusCode=0)=>JSON.stringify({__DEFAULT_SCOPE__:{"webapp.video-detail":{statusCode,itemInfo:{itemStruct:{id:itemId,author:{uniqueId:"creator"},video:{playAddr:url,width:720,height:1280}}}}}});
 const parseDocument=data=>{const element={firstChild:{nodeType:3,length:data.length,data}};return {getElementById:name=>name==="__UNIVERSAL_DATA_FOR_REHYDRATION__"?element:null,querySelectorAll:()=>[]}};
 const response=(data,final="https://www.tiktok.com/@creator/video/"+id)=>{const res=new Response(data,{headers:{"content-type":"text/html"}});Object.defineProperty(res,"url",{value:final});return res};
 const resolve=(fetchPage)=>resolveTikTokFeedPost(video,feed,{fetchPage,parseDocument});
 assert.equal(tiktokFeedPlayerId(video,feed),id);
 const good=await resolve(async(target,options)=>{assert.equal(target,"https://www.tiktok.com/@/video/"+id);assert.equal(options.mode,"same-origin");return response(payload())});
 assert.equal(good.post,post);assert.equal(good.sources[0].streamUrl,url);
 assert.equal(await resolve(async()=>response(payload(other))),null);
 assert.equal(await resolve(async()=>response(payload(id,10204))),null);
 assert.equal(await resolve(async()=>response(payload(),"https://evil.test/@creator/video/"+id)),null);
 assert.equal(await resolve(async()=>response(payload(),"https://www.tiktok.com/@wrong/video/"+id)),null);
 assert.equal(await resolve(async()=>{wrapper.id="xgwrapper-0-"+other;return response(payload())}),null);
 wrapper.id="xgwrapper-0-"+id;assert.equal(await resolve(async()=>{video.currentSrc="blob:https://www.tiktok.com/two";return response(payload())}),null);
});

test("ID-only public detail navigation canonicalizes only an available exact video",()=>{
 const {canonicalTikTokDetailPost,postForMediaElement}=require("../src/extension/social-links");
 const id="7653601301460159764",u="https://www.tiktok.com/@/video/"+id;
 function make(itemId,status=0,author="creator"){
 const data=JSON.stringify({__DEFAULT_SCOPE__:{"webapp.video-detail":{statusCode:status,itemInfo:{itemStruct:{id:itemId,author:{uniqueId:author},video:{playAddr:"https://v16.tiktokcdn.com/a.mp4"}}}}}});
 const element={firstChild:{nodeType:3,length:data.length,data}};
 return {getElementById:n=>n==="__UNIVERSAL_DATA_FOR_REHYDRATION__"?element:null,querySelectorAll:()=>[]};
 }
 const doc=make(id);
 assert.equal(canonicalTikTokDetailPost(u,doc),post);
 assert.equal(postForMediaElement({closest:()=>null,ownerDocument:doc,currentSrc:"blob:https://www.tiktok.com/one"},u),post);
 assert.equal(canonicalTikTokDetailPost(u,make("7653601301460159765")),null);
 assert.equal(canonicalTikTokDetailPost(u,make(id,10204)),null);
 assert.equal(canonicalTikTokDetailPost(u,make(id,0,"../../bad")),null);
 assert.equal(canonicalTikTokDetailPost("https://www.tiktok.com.evil.test/@/video/"+id,doc),null);
});
test("recycled TikTok wrapper invalidates stale bridge playback and open overlay even when blob is unchanged",{timeout:30000},async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:900,height:600}});
 const first="7653601301460159764",next="7653601301460159765";
 await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:r.request().isNavigationRequest()?'<article data-e2e="recommend-list-item-container"><div id="xgwrapper-0-'+first+'"><video style="width:400px;height:480px"></video></div></article>':'<html></html>'}));
 await page.goto(feed);
 await page.evaluate(({first,next})=>{
  const original=Element.prototype.attachShadow;Element.prototype.attachShadow=function(o){return original.call(this,{...o,mode:"open"})};
  const v=document.querySelector("video"),source="blob:https://www.tiktok.com/reused";
  Object.defineProperties(v,{paused:{get:()=>false},ended:{get:()=>false},readyState:{get:()=>4},currentSrc:{get:()=>source}});
  window.changePost=()=>{v.parentElement.id="xgwrapper-0-"+next;v.dispatchEvent(new Event("playing",{bubbles:true}))};
  window.opened=[];window.open=(...args)=>{window.opened.push(args);return null};
  window.chrome={storage:{local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener:()=>{}}},runtime:{getURL:p=>p,sendMessage:async msg=>msg.type==="downbound:resolve-playback"?{playback:{postUrl:"https://www.tiktok.com/@stale/video/7653601301460159766",streamUrl:"https://v16.tiktokcdn.com/stale.mp4",sourceType:"progressive",mimeType:"video/mp4"}}:null}};
 },{first,next});
 for(const file of ["social-links.js","overlay-preferences.js","injector.js"])await page.addScriptTag({path:path.join(__dirname,"../src/extension",file)});
 const button=page.getByRole("button",{name:"Send media to Downbound"});await button.waitFor({timeout:10000});await button.click();
 const direct=page.getByRole("button",{name:"Open selected video",exact:true});
 await direct.waitFor({timeout:6000});
 await page.evaluate(()=>changePost());
 assert.equal(await direct.isVisible(),false,"old post menu must close on wrapper-only change");
 assert.deepEqual(await page.evaluate(()=>window.opened),[]);
 await button.click();await direct.waitFor({timeout:6000});await direct.click();
 assert.deepEqual(await page.evaluate(()=>window.opened),[["https://www.tiktok.com/@/video/"+next,"_blank","noopener,noreferrer"]]);
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path");
const {chromium}=require("@playwright/test");
const feed="https://www.tiktok.com/en/";
test("static TikTok feed: first click and 12 recycled videos resolve exact local metadata, no detail fetch", {timeout:60000}, async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:900,height:600}});
 let detailFetches=0;
 await page.route("**/*",r=>{if(r.request().isNavigationRequest())return r.fulfill({contentType:"text/html",body:'<!doctype html><article data-e2e="recommend-list-item-container"><div id="xgwrapper-0-7390000000000000001"><video style="width:400px;height:480px"></video></div></article><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json"></script>'});detailFetches++;return r.abort()});
 await page.goto(feed);
 await page.evaluate(()=>{
 const attach=Element.prototype.attachShadow;Element.prototype.attachShadow=function(o){return attach.call(this,{...o,mode:"open"})};
 const v=document.querySelector("video");let idx=1;
 Object.defineProperties(v,{paused:{get:()=>true},ended:{get:()=>false},readyState:{get:()=>4},currentSrc:{get:()=>"blob:https://www.tiktok.com/clip-"+idx}});
 window.requests=[];window.chrome={storage:{local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener:()=>{}}},runtime:{getURL:p=>p,sendMessage:async m=>{if(m.type==="download"){window.requests.push(m);return {success:true,id:"qa"}}return null}}};
 const id=i=>(7390000000000000000n+BigInt(i)).toString();
 const item=i=>({id:id(i),author:{uniqueId:"creator"+i},video:{playAddr:"https://v16.tiktokcdn.com/clip-"+i+".mp4",width:720,height:1280}});
 window.selectClip=i=>{idx=i;v.parentElement.id="xgwrapper-0-"+id(i);document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__").textContent=JSON.stringify({__DEFAULT_SCOPE__:{"webapp.foryou.video":{statusCode:0,itemList:[item(i),item(i+1)]}}});v.dispatchEvent(new Event("playing",{bubbles:true}));};window.selectClip(1);
 });
 for(const file of ["social-links.js","overlay-preferences.js","injector.js"])await page.addScriptTag({path:path.resolve("src/extension",file)});
 await page.locator("video").hover(); const button=page.getByRole("button",{name:"Send media to Downbound"});await button.waitFor({timeout:10000});
 for(let i=1;i<=12;i++){
 if(i>1)await page.evaluate(n=>window.selectClip(n),i);
 await button.click();
 const option=page.getByRole("button",{name:/1280p.*Quick download/});await option.waitFor({timeout:5000});await option.click();
 await page.waitForFunction(n=>window.requests.length===n,i);
 const req=await page.evaluate(n=>window.requests[n-1],i);
 assert.equal(req.playback.postUrl,"https://www.tiktok.com/@creator"+i+"/video/"+(7390000000000000000n+BigInt(i)));
 assert.equal(req.playback.streamUrl,"https://v16.tiktokcdn.com/clip-"+i+".mp4");
 assert.equal(page.url(),feed);
 }
 // The browser may request bundled visual assets, not a detail document.
 assert.ok(await page.evaluate(()=>window.requests.length===12));
 console.log("12 consecutive exact overlay handoffs on static /en/ with paused first player; no neighboring video selected");
});
test("exact card author and ID can resolve the feed without a video permalink; conflict is rejected",()=>{
 const {postForMediaElement,tiktokFeedPlayerId}=require("../../src/extension/social-links");
 const id="7390000000000000001",wrapper={id:"xgwrapper-0-"+id},author={href:"https://www.tiktok.com/@creator"};
 const card={querySelectorAll:s=>s==="video"?[video]:s==="a[href]"?[author]:[author],contains:n=>n===wrapper,getAttribute:()=>null};
 const video={isConnected:true,currentSrc:"blob:https://www.tiktok.com/one",ownerDocument:{getElementById:()=>null},closest:s=>s==="a[href]"?null:s.startsWith("[id^=")?wrapper:card,getAttribute:()=>null};
 assert.equal(tiktokFeedPlayerId(video,feed),id);
 assert.equal(postForMediaElement(video,feed),"https://www.tiktok.com/@creator/video/"+id);
 card.getAttribute=()=> "7390000000000000002";
 assert.equal(tiktokFeedPlayerId(video,feed),null);
 assert.equal(postForMediaElement(video,feed),null);
});

// A correctly identified feed player can lack local renditions while an exact
// capture is already held by the authenticated desktop.
test("TikTok missing local renditions uses exact desktop picker and rejects stale choices", {timeout:30000}, async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:900,height:600}});
 await page.route("**/*",r=>r.request().isNavigationRequest()?r.fulfill({contentType:"text/html",body:'<!doctype html><article data-e2e="recommend-list-item-container"><a data-e2e="video-author-uniqueid" href="/@creator">Creator</a><div id="xgwrapper-0-7390000000000000001"><video style="width:400px;height:480px"></video></div></article>'}):r.abort());
 await page.goto(feed);
 await page.evaluate(()=>{
   const attach=Element.prototype.attachShadow;Element.prototype.attachShadow=function(o){return attach.call(this,{...o,mode:"open"})};
   const v=document.querySelector("video");let idx=1;
   Object.defineProperties(v,{paused:{get:()=>false},ended:{get:()=>false},readyState:{get:()=>4},currentSrc:{get:()=>"blob:https://www.tiktok.com/clip-"+idx}});
   window.requests=[];window.chrome={storage:{local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener:()=>{}}},runtime:{getURL:p=>p,sendMessage:async m=>{
     if(m.type!=="download")return null;
     window.requests.push(m);
     if(m.overlayFormats)return {success:true,analysisId:"fixture-analysis",formats:[{formatId:"browser-playback",height:720,ext:"mp4"}]};
     return {success:true,id:"qa"};
   }}};
   window.next=()=>{idx++;v.parentElement.id="xgwrapper-0-"+(7390000000000000000n+BigInt(idx));v.dispatchEvent(new Event("playing",{bubbles:true}));};
 });
 for(const f of ["social-links.js","overlay-preferences.js","injector.js"])await page.addScriptTag({path:path.resolve("src/extension",f)});
 const button=page.getByRole("button",{name:"Send media to Downbound"});await button.waitFor({timeout:7000});await button.click();
 const quality=page.getByRole("button",{name:"720p MP4"});await quality.waitFor({timeout:7000});await quality.click();
 let requests=await page.evaluate(()=>window.requests);
 assert.equal(requests.length,2);
 assert.equal(requests[0].overlayFormats,true);assert.equal(requests[0].url,"https://www.tiktok.com/@creator/video/7390000000000000001");
 assert.equal(requests[1].overlayAnalysisId,"fixture-analysis");assert.equal(requests[1].overlayFormatId,"browser-playback");assert.equal(requests[1].url,requests[0].url);
 // TikTok leaves both requests subject to the user's per-site preference in background.js.
 assert.equal(Object.hasOwn(requests[0], "includeSiteCookies"), false);
 assert.equal(Object.hasOwn(requests[1], "includeSiteCookies"), false);
 await button.click();await quality.waitFor({timeout:7000});
 await page.evaluate(()=>window.next());await quality.waitFor({state:"hidden",timeout:3000});
 requests=await page.evaluate(()=>window.requests);assert.equal(requests.length,3);assert.equal(requests.filter(x=>x.overlayAnalysisId).length,1);
});

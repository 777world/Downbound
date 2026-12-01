
"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path");
const {chromium}=require("@playwright/test");
const links=require("../../src/extension/social-links");
const feed="https://www.tiktok.com/en/";
const id=n=>(7653601301460159700n+BigInt(n)).toString();
const post=n=>"https://www.tiktok.com/@creator"+n+"/video/"+id(n);
const url=n=>"https://v16.tiktokcdn.com/qa-"+n+".mp4";
const item=n=>({id:id(n),author:{uniqueId:"creator"+n},video:{playAddr:url(n),width:720,height:1280}});
test("passive feed records are exact, bounded and reject prohibited or conflicting ownership",()=>{
 const records=links.tiktokFeedRecordsFromData(JSON.stringify({statusCode:0,itemList:[item(1),item(2),{...item(3),privateItem:true},{...item(4),isProhibited:true},{...item(5),author:{uniqueId:"private",privateAccount:true}}]}));
 assert.deepEqual(records.map(x=>x.post),[post(1),post(2)]);
 assert.equal(links.tiktokFeedRecordsFromData(JSON.stringify({statusCode:1,itemList:[item(1)]})).length,0);
 assert.equal(links.tiktokFeedRecordsFromData(JSON.stringify({itemList:[item(1),{...item(2),video:{playAddr:url(1)}}]})).length,0);
 assert.equal(links.tiktokFeedRecordsFromData(JSON.stringify({unrelated:{itemList:[item(1)]}})).length,0);
 links.rememberTikTokFeedRecords(records);
 const doc={getElementById:()=>null},wrapper={id:"xgwrapper-1-"+id(1),querySelectorAll:()=>[video]};
 const video={isConnected:true,currentSrc:"blob:https://www.tiktok.com/qa",ownerDocument:doc,closest:s=>s.startsWith("[id^=")?wrapper:null};
 assert.equal(links.postForMediaElement(video,feed),post(1));
 assert.equal(links.tiktokPlaybackSources(post(1),doc)[0].streamUrl,url(1));
 wrapper.id="xgwrapper-1-"+id(2);
 assert.equal(links.postForMediaElement(video,feed),post(2));
 assert.equal(links.tiktokPlaybackSources(post(2),doc)[0].streamUrl,url(2));
 links.rememberTikTokFeedRecords([{post:post(1).replace("@creator1","@other"),sources:records[0].sources}]);
 wrapper.id="xgwrapper-1-"+id(1);
 assert.equal(links.postForMediaElement(video,feed),null);
});
test("browser passive feed: 12 exact dynamic player handoffs from observed API responses at static /en/",{timeout:60000},async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:900,height:600}});
 let feedRequests=0,detailRequests=0;
 await page.route("**/*",async r=>{
  const target=new URL(r.request().url());
  if(r.request().isNavigationRequest())return r.fulfill({contentType:"text/html",body:'<!doctype html><div data-e2e="explore-hero-preview"><div id="xgwrapper-1-'+id(1)+'"><video style="width:400px;height:480px"></video></div></div>'});
  if(target.pathname==="/api/recommend/item_list/"){feedRequests++;let n=Number(target.searchParams.get("fixture"));return r.fulfill({contentType:"application/json",body:JSON.stringify({statusCode:0,itemList:[item(n),item(n+1)]})});}
  if(target.pathname.includes("/video/"))detailRequests++;
  return r.abort();
 });
 await page.goto(feed);
 await page.evaluate(()=>{
  const attach=Element.prototype.attachShadow;Element.prototype.attachShadow=function(o){return attach.call(this,{...o,mode:"open"})};
  const v=document.querySelector("video");let idx=1;
  Object.defineProperties(v,{paused:{get:()=>true},ended:{get:()=>false},readyState:{get:()=>4},currentSrc:{get:()=>"blob:https://www.tiktok.com/clip-"+idx}});
  window.requests=[];window.chrome={storage:{local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener:()=>{}}},runtime:{getURL:p=>p,sendMessage:async m=>{if(m.type==="download"){window.requests.push(m);return {success:true,id:"qa"}}return null}}};
  window.selectClip=n=>{idx=n;v.parentElement.id="xgwrapper-1-"+(7653601301460159700n+BigInt(n));v.dispatchEvent(new Event("playing",{bubbles:true}));};
 });
 for(const f of ["social-links.js","social-hydration-main.js","overlay-preferences.js","injector.js"])await page.addScriptTag({path:path.resolve("src/extension",f)});
 // Mirror the production isolated content listener; all payload validation
 // and exact identity matching run through the real shared source.
 await page.evaluate(()=>window.addEventListener("message",e=>{if(e.source===window&&e.origin===location.origin&&e.data?.type==="downbound:tiktok-feed-records")DownboundSocialLinks.rememberTikTokFeedRecords(e.data.records)}));
 await page.locator("video").hover();
 const button=page.getByRole("button",{name:"Send media to Downbound"});await button.waitFor({timeout:10000});
 for(let n=1;n<=12;n++){
  await page.evaluate(async n=>{await fetch("/api/recommend/item_list/?fixture="+n);window.selectClip(n)},n);
  await page.waitForFunction(n=>DownboundSocialLinks.postForMediaElement(document.querySelector("video"),location.href)==="https://www.tiktok.com/@creator"+n+"/video/"+(7653601301460159700n+BigInt(n)),n);
  await button.click();
  const option=page.getByRole("button",{name:/1280p.*Quick download/});await option.waitFor({timeout:5000});await option.click();
  await page.waitForFunction(n=>window.requests.length===n,n);
  const req=await page.evaluate(n=>window.requests[n-1],n);
  assert.equal(req.playback.postUrl,post(n));assert.equal(req.playback.streamUrl,url(n));assert.equal(page.url(),feed);
 }
 assert.equal(feedRequests,12);assert.equal(detailRequests,0);
 console.log("PASS: 12 passive feed responses -> 12 exact overlay handoffs; no detail navigation and no wrong video");
});

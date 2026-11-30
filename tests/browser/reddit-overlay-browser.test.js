"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path");
const {chromium}=require("@playwright/test");
test("Reddit actual injector shows a quality panel for a bound player and sends selected format", {timeout:30000},async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1000,height:700}});
 const address="https://www.reddit.com/r/example/comments/abc123/test/",manifest="https://v.redd.it/fixture123/DASHPlaylist.mpd";
 await page.route("**/*",r=>r.request().isNavigationRequest()?r.fulfill({contentType:"text/html",body:'<!doctype html><style>shreddit-post{display:block;margin:60px}shreddit-player{display:block;width:500px;height:320px;background:#222}</style><shreddit-post id="t3_abc123" permalink="/r/example/comments/abc123/test/"><shreddit-player src="'+manifest+'"></shreddit-player></shreddit-post>'}):r.abort());
 await page.goto(address);
 await page.evaluate(()=>{
   window.__requests=[];
   const attach=Element.prototype.attachShadow;
   Element.prototype.attachShadow=function(opts){return attach.call(this,{...opts,mode:"open"})};
   const storage={get:async()=>({}),set:async()=>{},onChanged:{addListener(){}}};
   window.browser={storage:{local:storage,sync:storage,onChanged:{addListener(){}}},runtime:{getURL:x=>"https://fixture.invalid/"+x,sendMessage:async m=>{window.__requests.push(m);if(m.type==="overlay-site")return{site:location.origin};if(m.overlayFormats)return{success:true,analysisId:"fixture-analysis",formats:[{formatId:"reddit-native-original",height:720,ext:"mp4"},{formatId:"reddit-native-360",height:360,ext:"mp4"}]};if(m.overlayAnalysisId)return{success:true,id:"fixture-download"};return{}}}};
 });
 for(const f of ["overlay-preferences.js","social-links.js","site-downloads.js","injector.js"])await page.addScriptTag({path:path.join(__dirname,"../../src/extension",f)});
 await page.mouse.move(300,200);
 const button=page.getByRole("button",{name:"Send media to Downbound"});
 await button.waitFor({state:"visible",timeout:7000});await button.click();
 await page.getByRole("button",{name:"360p MP4"}).click();
 const requests=await page.evaluate(()=>window.__requests.filter(x=>x.type==="download"));
 assert.equal(requests.length,2);assert.equal(requests[0].url,manifest);assert.equal(requests[0].overlayFormats,true);assert.equal(requests[1].url,manifest);assert.equal(requests[1].overlayAnalysisId,"fixture-analysis");assert.equal(requests[1].overlayFormatId,"reddit-native-360");
});

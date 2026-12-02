"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path");
const {chromium}=require("@playwright/test");
test("Vimeo actual injector displays returned quality options and requests selected format without Media Studio", {timeout:30000},async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1000,height:700}});
 const url="https://player.vimeo.com/video/12287016?h=fixture";
 await page.route("**/*",r=>r.request().isNavigationRequest()?r.fulfill({contentType:"text/html",body:'<!doctype html><video style="display:block;width:500px;height:320px;background:#222;margin:60px"></video>'}):r.abort());
 await page.goto(url);
 await page.evaluate(()=>{
  window.__requests=[];
  const video=document.querySelector("video");
  Object.defineProperties(video,{currentSrc:{get:()=>"blob:https://player.vimeo.com/fixture"},readyState:{get:()=>0},paused:{get:()=>true}});
  const cover=document.createElement("div");cover.style="position:absolute;left:60px;top:60px;width:500px;height:320px";document.body.append(cover);

  const attach=Element.prototype.attachShadow;Element.prototype.attachShadow=function(opts){return attach.call(this,{...opts,mode:"open"})};
  const storage={get:async()=>({}),set:async()=>{},onChanged:{addListener(){}}};
  window.browser={storage:{local:storage,sync:storage,onChanged:{addListener(){}}},runtime:{getURL:x=>"https://fixture.invalid/"+x,sendMessage:async m=>{window.__requests.push(m);if(m.type==="overlay-site")return{site:location.origin};if(m.overlayFormats)return{success:true,analysisId:"fixture-analysis",formats:[{formatId:"720",height:720,ext:"mp4"},{formatId:"360",height:360,ext:"mp4"}]};if(m.overlayAnalysisId)return{success:true,id:"fixture-download"};return{}}}};
 });
 for(const f of ["overlay-preferences.js","social-links.js","site-downloads.js","injector.js"])await page.addScriptTag({path:path.join(__dirname,"../../src/extension",f)});
 const btn=page.getByRole("button",{name:"Send media to Downbound"});
 await btn.waitFor({state:"visible",timeout:7000});await btn.click();
 await page.getByRole("button",{name:"360p MP4"}).click();
 const requests=await page.evaluate(()=>window.__requests.filter(x=>x.type==="download"));
 assert.equal(requests.length,2);assert.equal(requests[0].url,url);assert.equal(requests[0].overlayFormats,true);assert.equal(requests[1].url,url);assert.equal(requests[1].overlayAnalysisId,"fixture-analysis");assert.equal(requests[1].overlayFormatId,"360");assert.equal(requests[1].includeSiteCookies,false);
 // A second visible uninitialized player must invalidate the quick picker.
 await page.evaluate(()=>{
   const second=document.createElement("video");second.style="position:absolute;top:440px;left:60px;width:300px;height:150px";
   Object.defineProperties(second,{readyState:{get:()=>0}});
   document.body.append(second);second.dispatchEvent(new Event("loadedmetadata"));
 });
 await btn.waitFor({state:"hidden",timeout:3000});
});

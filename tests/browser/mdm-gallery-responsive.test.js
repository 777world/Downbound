"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path");
const {chromium}=require("@playwright/test");
test("real Chromium responsive gallery retains loaded rendition and exposes larger declared source",{timeout:30000},async t=>{
 const browser=await chromium.launch({channel:"chromium",headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:800,height:600},deviceScaleFactor:1});
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="red"/></svg>';
 await page.route("https://gallery.example/**",r=>r.fulfill(r.request().isNavigationRequest()?{contentType:"text/html",body:'<img alt="Example" src="/small.svg" srcset="/small.svg 1x, /large.svg 2x" width="400" height="300">'}:{contentType:"image/svg+xml",body:svg}));
 await page.goto("https://gallery.example/");await page.locator("img").evaluate(img=>img.decode());await page.addScriptTag({path:path.join(__dirname,"../../src/extension/image-collection.js")});
 const items=await page.evaluate(()=>({current:document.querySelector("img").currentSrc,items:window.DownboundImageCollection.collectImages(document).items}));
 assert.equal(items.current,"https://gallery.example/small.svg");assert.deepEqual(items.items.map(x=>x.url),["https://gallery.example/small.svg","https://gallery.example/large.svg"]);assert.equal(items.items[0].width,400);assert.equal(items.items[1].width,null);
});

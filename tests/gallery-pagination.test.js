"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {nextGalleryPage}=require("../src/extension/image-collection");
const collection=require("../src/extension/image-collection");
const p1="https://gallery.example/page/1",p2="https://gallery.example/page/2",p3="https://gallery.example/page/3",pic=n=>"https://gallery.example/images/"+n+".jpg";
test("pagination follows only explicit, unique same-origin next links",()=>{
 const doc=links=>({location:{href:p1},baseURI:p1,querySelectorAll:()=>links.map(href=>({getAttribute:()=>href}))});
 assert.equal(nextGalleryPage(doc([p2,p2])),p2);
 for(const links of [[],[p1],[p2,p3],[p2,"https://other.example/page/2"],["javascript:alert(1)"],["https://user:password@gallery.example/page/2"]])assert.equal(nextGalleryPage(doc(links)),null);
});
function harness({uncertain=false,redirect=false,loop=false}={}){
 const code=fs.readFileSync(path.join(__dirname,"../src/extension/background.js"),"utf8"),a=code.indexOf("async function queueGalleryPages("),b=code.indexOf("api.runtime.onMessage.addListener((message, sender, respond) => {",a);
 assert.ok(a>0&&b>a);
 const tabs=new Map([[1,{id:1,url:p1,active:true,status:"complete"}]]),queued=[],closed=[],navigations=[];
 const pages=new Map([[p1,{items:[1,2].map(n=>({url:pic(n),label:"Image",width:800,height:600})),nextPage:p2}],[p2,{items:[2,3].map(n=>({url:pic(n),label:"Image",width:800,height:600})),nextPage:loop?p1:p3}],[p3,{items:[4].map(n=>({url:pic(n),label:"Image",width:100,height:100})),nextPage:null}]]);
 const api={tabs:{get:async id=>({...tabs.get(id)}),sendMessage:async id=>{const tab=tabs.get(id);return {page:tab.url,...pages.get(tab.url)}},create:async({url})=>{navigations.push(url);const tab={id:2,url:redirect?"https://other.example/":url,status:"complete",active:false};tabs.set(2,tab);return tab},update:async(id,{url})=>{navigations.push(url);Object.assign(tabs.get(id),{url});return tabs.get(id)},remove:async id=>{closed.push(id);tabs.delete(id)}}};
 const ctx={api,extensionEnableRead:Promise.resolve(),extensionEnabled:true,validUrl:x=>!!collection.imageUrl(x,x),DownboundImageCollection:collection,URL,Date,Set,Promise,setTimeout:r=>r(),queueImageBatch:async m=>{queued.push(m);return{results:m.urls.map((url,i)=>({url,status:uncertain&&i===0?"unconfirmed":"queued"}))}}};
 vm.createContext(ctx);vm.runInContext(code.slice(a,b),ctx);
 return {run:()=>ctx.queueGalleryPages({tabId:1,page:p1,pages:5,confirmed:true,filters:{min:256}}),queued,closed,navigations};
}
test("multi-page queue deduplicates across pages, applies filters and closes only its own tab",async()=>{const x=harness(),r=await x.run();assert.equal(r.pages,3);assert.equal(r.queued,3);assert.deepEqual(x.queued.flatMap(y=>y.urls),[pic(1),pic(2),pic(3)]);assert.deepEqual(x.navigations,[p2,p3]);assert.deepEqual(x.closed,[2])});
test("uncertain acknowledgment halts traversal and cross-origin redirect is not scanned",async()=>{const x=harness({uncertain:true}),r=await x.run();assert.equal(r.uncertain,1);assert.equal(x.navigations.length,0);const y=harness({redirect:true}),v=await y.run();assert.equal(v.pages,1);assert.equal(y.queued.length,1);assert.equal(y.closed.length,0)});
test("looped pagination stops instead of repeatedly queuing images",async()=>{const x=harness({loop:true}),r=await x.run();assert.equal(r.pages,2);assert.equal(r.queued,3);assert.deepEqual(x.navigations,[p2])});

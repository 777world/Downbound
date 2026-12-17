"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const methods=require("../src/main/engine/DownloadPersistence");
const {isMegaHost}=require("../src/main/engine/mega-links");
function fixture(rows) {
 return Object.assign({items:new Map(rows.map(x=>[x.id,x])),sftpAuths:new Map(),megaNeedsKey:()=>true},methods);
}
test("targeted browser lookup matches full sorted snapshot, redacts private fields, and handles ties",()=>{
 const row=(id,createdAt,source="brave",transferId="42")=>({id,createdAt,browserSource:source,browserTransferId:transferId,url:"https://mega.nz/file/ABC#SECRET",sessionHeaders:{Cookie:"secret"},headers:{Authorization:"secret",Accept:"*/*"}});
 const m=fixture([row("older","2025-01-01"),row("new","2026-01-01"),row("tie","2026-01-01"),row("other","2027-01-01","chrome"),row("other-id","2028-01-01","brave","43")]);
 const expected=m.getAll().find(x=>x.browserSource==="brave"&&x.browserTransferId==="42");
 let projected=0;const project=m.publicItem.bind(m);
 m.publicItem=x=>{projected++;return project(x);};
 const actual=m.findBrowserTransfer("brave","42");
 assert.deepEqual(actual,expected);assert.equal(actual.id,"new");assert.equal(projected,1);
 assert.equal(actual.url,"https://mega.nz/file/ABC");
 assert.deepEqual(actual.headers,{Accept:"*/*"});assert.equal("sessionHeaders" in actual,false);
 assert.equal(m.findBrowserTransfer("firefox","42"),undefined);assert.equal(projected,1);
 m.items.delete("new");assert.equal(m.findBrowserTransfer("brave","42").id,"tie");
});
test("MEGA host fast path uses URL parser semantics, not a string substring",()=>{
 for(const url of ["https://mega.nz/file/A#K"," HTTPS://MEGA.NZ/file/A#K ","https://%6dega.nz/file/A#K","https://mega.co.nz/embed/A#K"])assert.equal(isMegaHost(url),true,url);
 for(const url of ["https://mega.nz.evil.example/file/A#K","https://mega.nz@evil.example/","http://mega.nz/","not a url","https://example.org/?mega.nz"])assert.equal(isMegaHost(url),false,url);
});
test("100,000 historical rows do not cause full public projection during a browser lookup",()=>{
 const rows=Array.from({length:100000},(_,i)=>({id:String(i),createdAt:"2026-01-01",url:"https://example.test/file",browserSource:"brave",browserTransferId:String(i)}));
 const m=fixture(rows);let count=0;const project=m.publicItem.bind(m);m.publicItem=x=>{count++;return project(x);};
 assert.equal(m.findBrowserTransfer("brave","99999").id,"99999");
 assert.equal(count,1);
});

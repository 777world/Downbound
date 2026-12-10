import test from "node:test";
import assert from "node:assert/strict";
import { createPreviewCache } from "./preview-cache.mjs";
import { shellBootstrap } from "./startup-route.mjs";
test("shell retains only presentation configuration, not startup history or requests",()=>{
 const payload={version:"1",platform:"win32",capabilities:{updates:true},tools:{ytdlp:true},installMediaToolsOnLaunch:false,downloads:[{id:"old"}],pendingRequests:[{id:"secret"}],settings:{theme:"dark"},bridge:{running:true},update:{}};
 assert.deepEqual(shellBootstrap(payload),{version:"1",platform:"win32",capabilities:payload.capabilities,tools:payload.tools,installMediaToolsOnLaunch:false});
});
test("preview cache evicts least recently used strings to stay within byte budget",()=>{
 const cache=createPreviewCache({maxEntries:10,maxBytes:12});
 cache.set("a","ab");cache.set("b","cd");cache.get("a");cache.set("c","xyz");
 assert.equal(cache.has("b"),false);assert.equal(cache.has("a"),true);assert.equal(cache.bytes,10);
 cache.set("a","x");assert.equal(cache.bytes,8);
 cache.set("large","1234567");assert.equal(cache.has("large"),false);assert.equal(cache.bytes,8);
 cache.delete("a");assert.equal(cache.bytes,6);
});
test("negative results remain bounded by entry count and cache handles special keys",()=>{
 const cache=createPreviewCache({maxEntries:2,maxBytes:10});
 cache.set("__proto__",null);cache.set("b",null);assert.equal(cache.get("__proto__"),null);
 cache.set("c",null);assert.equal(cache.has("b"),false);assert.equal(cache.has("__proto__"),true);
 assert.equal(cache.size,2);assert.equal(cache.bytes,0);
});

"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname,"..");
function fresh(source) {
  const p = spawnSync(process.execPath,["-e",source],{cwd:root,encoding:"utf8",timeout:20000});
  assert.equal(p.status,0,p.stderr || p.error?.message);
}
test("native translation loads only English and the requested allowlisted language",()=>{
  fresh("const assert=require(\"node:assert/strict\");const {translate}=require(\"./src/main/translate\");const loaded=()=>Object.keys(require.cache).filter(x=>/shared[\\\\/]locales[\\\\/]/.test(x));assert.equal(loaded().length,0);assert.equal(translate(\"en\",\"updates.available\",{version:\"3\"}),\"Downbound 3 is ready to download\");assert.equal(loaded().length,1);assert.equal(translate(\"../package\",\"updates.available\",{version:\"3\"}),\"Downbound 3 is ready to download\");assert.equal(translate(\"__proto__\",\"updates.available\",{version:\"3\"}),\"Downbound 3 is ready to download\");assert.equal(loaded().length,1);assert.equal(translate(\"fr\",\"menu.file\"),require(\"./src/shared/locales/fr.json\")[\"menu.file\"]||require(\"./src/shared/locales/en.json\")[\"menu.file\"]||\"menu.file\");assert.equal(loaded().length,2);translate(\"fr\",\"updates.available\");assert.equal(loaded().length,2);")
});

test("optional IPC modules are deferred until invoked; unused shutdown and cancellation are safe",()=>{
 fresh("const assert=require(\"node:assert/strict\");const {EventEmitter}=require(\"node:events\");const {createHandlers}=require(\"./src/main/ipc-handlers\");const paths=[\"./src/main/engine/TorrentMetadata\",\"./src/main/utils/library-tools\",\"./src/main/media/metadata-export\",\"./src/main/media/queue-media-clips\"].map(x=>require.resolve(x));const manager=new EventEmitter();manager.requireItem=()=>({status:\"queued\"});manager.getAll=()=>[];const app=new EventEmitter();const desktop={app,mainWindow:()=>null};const handlers=createHandlers({services:{manager,settings:{},mediaDetector:{analyses:new Map()},mediaTools:{}},desktop});assert(paths.every(x=>!require.cache[x]));handlers[\"download:verify-cancel\"](\"unused\");assert(!require.cache[paths[1]]);app.emit(\"before-quit\");assert(paths.every(x=>!require.cache[x]));(async()=>{await assert.rejects(handlers[\"download:local-preview\"](\"queued\"),/completed/);assert(require.cache[paths[1]]);await assert.rejects(handlers[\"torrent:inspect\"]({torrent:\"\"}),/Choose a torrent/);assert(require.cache[paths[0]]);await assert.rejects(handlers[\"media:download-clips\"]({segments:[]}),/between 1 and 20/);assert(require.cache[paths[3]]);handlers[\"media:recent-metadata\"]();assert(require.cache[paths[2]]);})().catch(e=>{console.error(e);process.exitCode=1});");
});

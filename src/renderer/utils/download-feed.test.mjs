import test from "node:test";
import assert from "node:assert/strict";
import { createDownloadFeed } from "./download-feed.mjs";
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function harness(){
 let visible=true,reads=0;
 const rows=[],progress=[],errors=[],pending=[];
 const feed=createDownloadFeed({visible:()=>visible,fetchRows:()=>{reads++;return new Promise(r=>pending.push(r));},replaceRows:r=>rows.push(r),updateRows:r=>progress.push(r),onError:e=>errors.push(e)});
 return {feed,rows,progress,errors,pending,get reads(){return reads},hide(){visible=false;feed.visibilityChanged()},show(){visible=true;feed.visibilityChanged()}};
}
test("hidden snapshots and progress do not render; foreground restores current rows",async()=>{
 const h=harness();h.hide();
 for(let i=0;i<100;i++){h.feed.snapshot([i]);h.feed.progress([{id:i}]);}
 assert.deepEqual(h.rows,[]);assert.deepEqual(h.progress,[]);assert.equal(h.reads,0);
 h.show();await tick();assert.equal(h.reads,1);h.pending[0](["current"]);await tick();
 assert.deepEqual(h.rows,[["current"]]);h.feed.progress([{id:1}]);assert.equal(h.progress.length,1);
});
test("a later live snapshot prevents stale refresh from overwriting it",async()=>{
 const h=harness();h.feed.refresh();await tick();h.feed.snapshot(["new"]);h.pending[0](["old"]);await tick();assert.deepEqual(h.rows,[["new"]]);
});
test("hide and re-show during pending read produces fresh follow-up",async()=>{
 const h=harness();h.feed.refresh();await tick();h.hide();h.show();h.pending[0](["stale"]);await tick();assert.equal(h.reads,2);h.pending[1](["fresh"]);await tick();assert.deepEqual(h.rows,[["fresh"]]);
});
test("disposal invalidates pending read and ignores later events",async()=>{
 const h=harness();h.feed.refresh();await tick();h.feed.dispose();h.pending[0]([1]);await tick();h.feed.snapshot([2]);h.feed.progress([3]);assert.deepEqual(h.rows,[]);assert.deepEqual(h.progress,[]);
});

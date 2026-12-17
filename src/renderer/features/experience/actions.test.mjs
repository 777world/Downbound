import test from "node:test";
import assert from "node:assert/strict";
import { searchActions, addSpeedSample } from "./actions.mjs";
const entries = [{id:"media",label:"Media Studio",phrases:["video"]},{id:"new",label:"New download",phrases:["add file"]}];
test("search is bounded, local and matches all words",()=>{
  assert.deepEqual(searchActions(entries,"studio media"),[entries[0]]);
  assert.deepEqual(searchActions(entries,"ADD file"),[entries[1]]);
  assert.deepEqual(searchActions(entries,""),entries);
  assert.deepEqual(searchActions(entries,"a".repeat(161)),[]);
  assert.deepEqual(searchActions(entries,"video\u0000"),[]);
});
test("speed history is bounded, validates samples, and throttles updates",()=>{
  let samples=[];
  for(let i=0;i<100;i++) samples=addSpeedSample(samples,i,1000*i);
  assert.equal(samples.length,60);
  assert.equal(samples[0].speed,40);
  assert.equal(addSpeedSample(samples,100,99500),samples);
  assert.equal(addSpeedSample(samples,-1,100000),samples);
  assert.equal(addSpeedSample(samples,NaN,100000),samples);
});

import {captureActivity,transferTimeline} from "./actions.mjs";
test("activity records real transitions, preserves unchanged identity and bounds history",()=>{
 const before=new Map([["x",{id:"x",status:"queued"}]]);
 const empty=new Map();
 assert.equal(captureActivity(before,[{id:"x",status:"queued"}],empty,1000),empty);
 let history=captureActivity(before,[{id:"x",status:"downloading"}],empty,1000);
 assert.deepEqual(history.get("x"),[{key:"status.downloading",time:1000}]);
 assert.equal(empty.size,0);
 for(let i=0;i<30;i++)history=captureActivity(before,[{id:"x",status:"paused"}],history,2000+i);
 assert.equal(history.get("x").length,20);
 const completed="2026-01-01T00:00:02Z",created="2026-01-01T00:00:00Z";
 const timeline=transferTimeline({createdAt:created,completedAt:completed},[{key:"status.completed",time:Date.parse(completed)},{key:"status.downloading",time:Date.parse(created)+1000}]);
 assert.deepEqual(timeline.map(x=>x.key),["details.created","status.downloading","details.completed"]);
});

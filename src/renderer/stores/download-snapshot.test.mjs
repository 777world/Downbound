import test from "node:test";
import assert from "node:assert/strict";
import { reconcileDownloadSnapshot, mergeLiveProgress } from "./download-snapshot.mjs";
const make = (rows, progressById={}) => ({downloads:rows,downloadsById:new Map(rows.map(r=>[r.id,r])),progressById});
test("equivalent IPC snapshots preserve the store and row identities",()=>{
 const a={id:"a",status:"downloading",headers:{Accept:"*/*"},downloadTagIds:["tag"],size:4};
 const b={id:"b",status:"completed",filename:"b.bin"};
 const state=make([a,b],{a:{downloadedSize:2}});
 assert.equal(reconcileDownloadSnapshot(state,structuredClone([a,b])),state);
 const result=reconcileDownloadSnapshot(state,[structuredClone(a),{...b,filename:"renamed.bin"}]);
 assert.equal(result.downloads[0],a);
 assert.notEqual(result.downloads[1],b);
 assert.equal(result.progressById,state.progressById);
});
test("nested changes, deleted keys and reordering are reflected",()=>{
 const a={id:"a",status:"completed",metadata:{codec:"a",tracks:[1,2]}};
 const b={id:"b",status:"queued",error:null};
 const state=make([a,b]);
 const result=reconcileDownloadSnapshot(state,[{id:"b",status:"queued"},{...a,metadata:{codec:"b",tracks:[1,2]}}]);
 assert.deepEqual(result.downloads,[{id:"b",status:"queued"},{...a,metadata:{codec:"b",tracks:[1,2]}}]);
 assert.equal(result.downloadsById.get("a"),result.downloads[1]);
 const reordered=reconcileDownloadSnapshot(state,[structuredClone(b),structuredClone(a)]);
 assert.equal(reordered.downloads[0],b);assert.equal(reordered.downloads[1],a);
});
test("terminal or removed rows discard their live progress; active rows retain it",()=>{
 const a={id:"a",status:"downloading"},b={id:"b",status:"processing"},c={id:"c",status:"connecting"};
 const state=make([a,b,c],{a:{speed:10},b:{speed:20},c:{speed:30}});
 const next=reconcileDownloadSnapshot(state,[{...a,status:"completed"},structuredClone(b)]);
 assert.deepEqual(next.progressById,{b:{speed:20}});
 assert.equal(next.progressById.b,state.progressById.b);
 assert.equal(next.downloads[1],b);
 assert.equal(state.progressById.a.speed,10);
});
test("own prototype-like keys are retained safely",()=>{
 const a={id:"__proto__",status:"downloading"};
 const state=make([a],Object.fromEntries([["__proto__",{speed:3}],["missing",{speed:1}]]));
 const next=reconcileDownloadSnapshot(state,[structuredClone(a)]);
 assert.equal(Object.getPrototypeOf(next.progressById),Object.prototype);
 assert.deepEqual(next.progressById["__proto__"],{speed:3});
 assert.equal(Object.hasOwn(next.progressById,"missing"),false);
});
test("unexpected deeply nested or circular metadata is treated as changed",()=>{
 const a={id:"a",status:"completed"};a.metadata=a;
 const b={id:"a",status:"completed"};b.metadata=b;
 assert.equal(reconcileDownloadSnapshot(make([a]),[b]).downloads[0],b);
});
test("live download progress keeps torrent and transfer fields current",()=>{
 const item={id:"a",status:"downloading",kind:"torrent",stage:null,peers:0,speed:10,phase:"Starting",uploadSpeed:0,seedRemaining:0};
 const progress={id:"a",downloadedSize:50,totalSize:100,approximateSize:false,speed:80,eta:2,phase:"Waiting for peers",peers:4,seeds:2,uploadSpeed:12,trackerWarning:false};
 const merged=mergeLiveProgress(item,progress);
 assert.notEqual(merged,item);
 assert.equal(merged.downloadedSize,50);
 assert.equal(merged.speed,80);
 assert.equal(merged.eta,2);
 assert.equal(merged.phase,"Waiting for peers");
 assert.equal(merged.peers,4);
 assert.equal(merged.uploadSpeed,12);
 assert.equal(item.peers,0,"the persisted row is not mutated");
});
test("processing progress ignores stale speed, ETA and phase but keeps stage measurements",()=>{
 const item={id:"a",status:"processing",stage:"merging",stageProgress:20,stageStartedAt:1000,stageElapsed:2,speed:1234,eta:99,phase:"Compressing",peers:1};
 const progress={id:"a",speed:9876,eta:44,phase:"Downloading video",stage:"merging",stageProgress:45,stageStartedAt:1000,stageElapsed:5,processedSeconds:4,outputBytes:2048};
 const merged=mergeLiveProgress(item,progress);
 assert.equal(merged.stageProgress,45);
 assert.equal(merged.stageElapsed,5);
 assert.equal(merged.processedSeconds,4);
 assert.equal(merged.outputBytes,2048);
 assert.equal(merged.speed,1234,"stale processing speed is not applied");
 assert.equal(merged.eta,99,"stale processing ETA is not applied");
 assert.equal(merged.phase,"Compressing","previous transfer phase is not applied");
});
test("live progress from another stage or a terminal row is rejected",()=>{
 const processing={id:"a",status:"processing",stage:"verifying",stageProgress:null};
 const staleMerge={stage:"merging",stageProgress:99,speed:50};
 assert.equal(mergeLiveProgress(processing,staleMerge),processing);
 const downloading={id:"a",status:"downloading",stage:"video",downloadedSize:10};
 assert.equal(mergeLiveProgress(downloading,{stage:"audio",downloadedSize:90}),downloading);
 const completed={id:"a",status:"completed",stage:null,speed:0};
 assert.equal(mergeLiveProgress(completed,{downloadedSize:100,speed:99}),completed);
});
test("processing ignores progress containing only forbidden fields",()=>{
 const item={id:"a",status:"processing",stage:"saving",speed:10,eta:5,phase:"Saving"};
 assert.equal(mergeLiveProgress(item,{speed:999,eta:1,phase:"Old phase"}),item);
});
test("prototype-like progress keys remain ordinary data",()=>{
 const item={id:"a",status:"downloading"};
 const progress=JSON.parse('{"__proto__":{"polluted":true},"speed":42}');
 const merged=mergeLiveProgress(item,progress);
 assert.equal(Object.getPrototypeOf(merged),Object.prototype);
 assert.equal(Object.hasOwn(merged,"__proto__"),true);
 assert.equal(merged.speed,42);
 assert.equal(({}).polluted,undefined);
});

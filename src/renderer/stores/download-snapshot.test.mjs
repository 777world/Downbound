import test from "node:test";
import assert from "node:assert/strict";
import { reconcileDownloadSnapshot } from "./download-snapshot.mjs";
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

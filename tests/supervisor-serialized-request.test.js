"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createSerializedRequest}=require("../src/main/supervisor/serialized-request");
test("shared request queue serializes all adapters and bounds pending requests",async()=>{
 let active=0,peak=0,release;const order=[];
 const send=createSerializedRequest(async op=>{active++;peak=Math.max(active,peak);order.push(op);try{if(op==="sync.open")await new Promise(r=>release=r);if(op==="sync.page")throw Error("lost reply");return op;}finally{active--;}},{limit:3});
 const a=send("sync.open"),b=send("sync.page"),c=send("actions.submit");
 const rejected=assert.rejects(b,/lost reply/);
 await assert.rejects(send("torrent.pieces"),{code:"BUSY"});await new Promise(setImmediate);
 assert.deepEqual(order,["sync.open"]);release();assert.equal(await a,"sync.open");await rejected;assert.equal(await c,"actions.submit");assert.equal(peak,1);assert.deepEqual(order,["sync.open","sync.page","actions.submit"]);
 const d=send("torrent.pieces");await send.close();assert.equal(await d,"torrent.pieces");await assert.rejects(send("sync.open"),{code:"DISCONNECTED"});
});
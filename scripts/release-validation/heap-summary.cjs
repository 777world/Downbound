"use strict";
const assert=require("node:assert/strict");
function summarizeHeapSnapshot(snapshot){
 const meta=snapshot?.snapshot?.meta,fields=meta?.node_fields,nodes=snapshot?.nodes;
 assert(Array.isArray(fields)&&fields.length>0&&Array.isArray(nodes),"Invalid heap snapshot");
 const stride=fields.length,typeIndex=fields.indexOf("type"),sizeIndex=fields.indexOf("self_size");
 assert(typeIndex>=0&&sizeIndex>=0&&nodes.length%stride===0,"Unsupported heap node layout");
 const types=meta.node_types?.[typeIndex];
 assert(Array.isArray(types),"Heap node types unavailable");
 const groups=new Map();
 for(let i=0;i<nodes.length;i+=stride){
   const type=nodes[i+typeIndex],bytes=nodes[i+sizeIndex];
   assert(Number.isSafeInteger(type)&&type>=0&&type<types.length&&Number.isSafeInteger(bytes)&&bytes>=0,"Invalid heap node");
   const name=types[type],group=groups.get(name)||{type:name,count:0,selfBytes:0};
   group.count++;group.selfBytes+=bytes;groups.set(name,group);
 }
 return [...groups.values()].sort((a,b)=>b.selfBytes-a.selfBytes||a.type.localeCompare(b.type));
}
async function captureHeapSummary(ws,client){
 const chunks=[];let bytes=0,tooLarge=false;
 const receive=raw=>{
   const event=JSON.parse(raw);
   if(event.method!=="HeapProfiler.addHeapSnapshotChunk")return;
   const chunk=event.params.chunk;
   if(typeof chunk!=="string")return;
   bytes+=Buffer.byteLength(chunk);
   if(bytes>64*1024*1024){tooLarge=true;chunks.length=0;}
   if(!tooLarge)chunks.push(chunk);
 };
 ws.on("message",receive);
 try{
   await client.call("HeapProfiler.takeHeapSnapshot",{reportProgress:false});
   assert(!tooLarge&&chunks.length>0,"Heap snapshot exceeds diagnostic limit or is empty");
   return summarizeHeapSnapshot(JSON.parse(chunks.join("")));
 }finally{ws.off("message",receive);chunks.length=0;}
}
module.exports={summarizeHeapSnapshot,captureHeapSummary};

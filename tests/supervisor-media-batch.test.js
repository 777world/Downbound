"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{createDesktopMedia}=require("../src/main/supervisor/desktop-media"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
const url="https://www.youtube.com/watch?v=abcdefghijk";
const segments=[{start:0.1,end:0.8},{start:1,end:2},{start:2.1,end:2.8}];
const exportOptions={mode:"precise",container:"mp4",quality:"balanced",audio:"none",subtitles:false};
function setup(failAt=0){
 const items=new Map(),admitted=[];
 const detector={async getFormats(){return{analysisId:"fixture",title:"Fixture",duration:3,tools:{ffmpeg:true},formats:[{formatId:"v1",group:"video",ext:"mp4",hasVideo:true,hasAudio:true}]};},analysis(){return{providerId:"youtube"};},selection(options){return{url,media:{segment:options.segment,exportOptions:options.exportOptions}};}};
 const manager={items,async addMedia(input){admitted.push(input.media.segment);if(admitted.length===failAt)throw Error("private source error");const id=randomUUID();items.set(id,{id,kind:"media",filename:"clip.mp4",createdAt:new Date().toISOString(),status:"queued",media:input.media});return id;}};
 const owner=createMediaAnalysis(detector,{manager});let seq=0;
 const send=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);};
 return {owner,send,admitted};
}
test("batch prevalidation, exact order, receipt recovery, duplicate and conflicting replay",async()=>{
 const x=setup();
 try{
 const {epoch}=await x.send("media.info"),job={epoch,jobId:randomUUID()};
 await x.send("media.begin",{...job,url});await new Promise(setImmediate);
 const req={...job,commandId:randomUUID(),formatId:"v1",audioFormatId:null,segments,exportOptions};
 for(const bad of [{...req,segments:[segments[0],{start:2,end:4}]},{...req,segments:[segments[0],segments[0]]},{...req,segments:[]},{...req,segments:[{start:0,end:3}]},{...req,savePath:"C:\\private"}])await assert.rejects(x.send("media.batch",bad),{code:"INVALID_REQUEST"});
 assert.equal(x.admitted.length,0);
 await x.send("media.batch",req);await x.send("media.batch",req);await new Promise(setImmediate);
 const result=await x.send("media.batch-status",{...job,commandId:req.commandId});
 assert.equal(result.state,"settled");assert.deepEqual(x.admitted,segments);assert.equal(result.results.length,3);
 assert.deepEqual(await x.send("media.batch",req),result);
 await assert.rejects(x.send("media.batch",{...req,segments:[segments[0]]}),{code:"INVALID_REQUEST"});
 for(const row of result.results){assert.equal(row.state,"applied");assert.equal((await x.send("media.progress",{...job,commandId:row.receiptId})).id,row.id);}
 }finally{await x.owner.close();}
});
test("desktop recovers lost batch acknowledgement and stops on uncertain queue admission",async()=>{
 const x=setup(2);let lost=false,submitted=0,status=0;
 try{
 const {epoch}=await x.send("media.info");
 const desktop=createDesktopMedia({epoch,request:async(op,args)=>{const r=await x.send(op,args);if(op==="media.batch"){submitted++;if(!lost){lost=true;throw Error("lost ack");}}if(op==="media.batch-status")status++;return r;}});
 const analysis=await desktop.analyze(url,"request-1");assert.equal(analysis.ok,true);
 const result=await desktop.downloadClips({analysisId:analysis.value.analysisId,formatId:"v1",segments,exportOptions,queueId:"default"});
 assert.deepEqual(result.map(r=>r.ok),[true,false,false]);assert.match(result[1].error,/uncertain/);assert.match(result[2].error,/Not queued/);assert.equal(submitted,1);assert.ok(status>0);assert.equal(x.admitted.length,2);
 assert.equal((await desktop.progress(result[0].id)).id,result[0].id);
 assert.ok(!JSON.stringify(result).includes("private"));
 }finally{await x.owner.close();}
});
test("batch replies reject mismatched command identity, invalid indexes and malformed receipt rows",()=>{
 const args={epoch:randomUUID(),jobId:randomUUID(),commandId:randomUUID()};
 const req=parseRequest({v:1,id:1,op:"media.batch-status",args});
 const row={index:0,state:"applied",id:randomUUID(),receiptId:randomUUID()};
 const result={...args,state:"settled",results:[row]};
 assert.deepEqual(parseReply({v:1,id:1,ok:true,result},req),result);
 for(const bad of [{...result,commandId:randomUUID()},{...result,results:[{...row,index:1}]},{...result,results:[{...row,state:"uncertain"}]},{...result,results:[row,{...row,index:1}]},{...result,results:[{...row,source:"https://example.test/private"}]}])assert.throws(()=>parseReply({v:1,id:1,ok:true,result:bad},req),{code:"PROTOCOL_ERROR"});
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{createDesktopMedia}=require("../src/main/supervisor/desktop-media"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
const url="https://www.youtube.com/watch?v=abcdefghijk",secret="https://example.test/caption?token=private";
const track={id:"manual:en",language:"en",name:"English",automatic:false,formats:["vtt"],sources:{vtt:secret}};
const subtitle={languageId:"manual:en",format:"vtt",allowWithoutCaptions:false},segment={start:0.5,end:2};
const exportOptions={mode:"precise",container:"mp4",quality:"balanced",audio:"none",subtitles:false};
function setup(failAt=0){
 const items=new Map(),admitted=[];
 const detector={async getFormats(){return{analysisId:"fixture",title:"Fixture",duration:3,tools:{ffmpeg:true},formats:[{formatId:"v1",group:"video",ext:"mp4",hasVideo:true,hasAudio:true}],subtitles:[track,{...track},{...track,id:"manual:bad",language:"bad",name:secret}]};},analysis(){return{providerId:"youtube"};},selection(o){return{url,media:{segment:o.segment,exportOptions:o.exportOptions}};},subtitleSelection(o){assert.equal(o.analysisId,"fixture");assert.equal(o.languageId,track.id);return{url,media:{type:"subtitle",subtitle:{language:"en",format:o.format,sources:track.sources}}};}};
 const manager={items,async addMedia(input){admitted.push(input);if(admitted.length===failAt)throw Error(secret);const id=randomUUID();items.set(id,{id,kind:"media",filename:"fixture."+ (input.media.type==="subtitle"?"vtt":"mp4"),createdAt:new Date().toISOString(),status:"queued",media:input.media});return id;}};
 const owner=createMediaAnalysis(detector,{manager});let seq=0;
 const send=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);};
 return{owner,send,admitted,manager};
}
test("subtitle metadata is bounded, deduplicated, source-free and scoped to analysis",async()=>{
 const x=setup();try{
 const {epoch}=await x.send("media.info"),job={epoch,jobId:randomUUID()};
 await x.send("media.begin",{...job,url});await new Promise(setImmediate);
 const result=await x.send("media.subtitles",{...job,offset:0});
 assert.equal(result.total,1);assert.deepEqual(result.tracks,[{id:track.id,language:track.language,name:track.name,automatic:false,formats:["vtt"]}]);assert.ok(!JSON.stringify(result).includes(secret));
 await assert.rejects(x.send("media.subtitles",{...job,offset:2}),{code:"INVALID_REQUEST"});
 await x.send("media.release",job);await assert.rejects(x.send("media.subtitles",{...job,offset:0}),{code:"NOT_FOUND"});
 }finally{await x.owner.close();}
});
test("standalone subtitle and full-video companion use owner-bound receipts and no replay",async()=>{
 const x=setup();try{
 const {epoch}=await x.send("media.info"),job={epoch,jobId:randomUUID()};
 await x.send("media.begin",{...job,url});await new Promise(setImmediate);
 const req={...job,commandId:randomUUID(),languageId:track.id,format:"srt"};
 await assert.rejects(x.send("media.subtitle-download",{...req,languageId:"manual:unknown"}),{code:"INVALID_REQUEST"});
 await x.send("media.subtitle-download",req);await x.send("media.subtitle-download",req);await new Promise(setImmediate);
 const first=await x.send("media.download-status",{...job,commandId:req.commandId});
 assert.equal(first.state,"applied");assert.equal(x.admitted.length,1);
 await assert.rejects(x.send("media.subtitle-download",{...req,format:"txt"}),{code:"INVALID_REQUEST"});
 assert.equal((await x.send("media.progress",{...job,commandId:req.commandId})).category,"Documents");
 const video={...job,commandId:randomUUID(),formatId:"v1",audioFormatId:null,subtitle};
 await x.send("media.download",video);await new Promise(setImmediate);
 const r=await x.send("media.download-status",{...job,commandId:video.commandId});
 assert.equal(r.companion.state,"applied");assert.equal(x.admitted.length,3);assert.equal((await x.send("media.progress",{...job,commandId:r.companion.receiptId})).id,r.companion.id);
 assert.deepEqual(await x.send("media.download",video),r);assert.equal(x.admitted.length,3);
 }finally{await x.owner.close();}
});
test("segment and batch captions validate before admission and bind to selected language",async()=>{
 const x=setup();try{
 const {epoch}=await x.send("media.info"),job={epoch,jobId:randomUUID()};
 await x.send("media.begin",{...job,url});await new Promise(setImmediate);
 const req={...job,commandId:randomUUID(),formatId:"v1",audioFormatId:null,segment,exportOptions,subtitle};
 for(const bad of [{...req,subtitle:{...subtitle,format:"txt"}},{...req,subtitle:{...subtitle,languageId:"manual:unknown"}},{...req,subtitle:{...subtitle,url:secret}}])await assert.rejects(x.send("media.download",bad),{code:"INVALID_REQUEST"});
 assert.equal(x.admitted.length,0);
 await x.send("media.download",req);await new Promise(setImmediate);assert.equal(x.admitted[0].media.segmentSubtitle.sources.vtt,secret);assert.equal(x.admitted[0].media.segmentSubtitle.allowWithoutCaptions,false);
 await assert.rejects(x.send("media.download",{...req,subtitle:{...subtitle,allowWithoutCaptions:true}}),{code:"INVALID_REQUEST"});
 const batch={...job,commandId:randomUUID(),formatId:"v1",audioFormatId:null,segments:[segment,{start:2,end:2.8}],exportOptions,subtitle};
 await x.send("media.batch",batch);await new Promise(setImmediate);
 assert.equal(x.admitted.length,3);assert.ok(x.admitted.every(a=>a.media.segmentSubtitle.format==="vtt"));
 }finally{await x.owner.close();}
});
test("desktop recovers lost standalone receipt, reports uncertain companion without requeue",async()=>{
 const x=setup(3);let lost=false,submissions=0;
 try{
 const {epoch}=await x.send("media.info");
 const desktop=createDesktopMedia({epoch,request:async(op,args)=>{const result=await x.send(op,args);if(op==="media.subtitle-download"){submissions++;if(!lost){lost=true;throw Error("lost");}}return result;}});
 const a=await desktop.analyze(url,"request");assert.equal(a.ok,true);assert.equal(a.value.subtitles.length,1);assert.ok(!JSON.stringify(a).includes(secret));
 const id=await desktop.downloadSubtitle({analysisId:a.value.analysisId,languageId:track.id,format:"txt"});assert.equal(submissions,1);assert.equal((await desktop.progress(id)).category,"Documents");
 const r=await desktop.download({analysisId:a.value.analysisId,formatId:"v1",subtitle});
 assert.equal(r.subtitleQueued,false);assert.equal(x.admitted.length,3);assert.equal((await desktop.progress(r.id)).id,r.id);
 }finally{await x.owner.close();}
});

test("named queue binds standalone, companion and batch captions to the same owner-validated queue",async()=>{
 const x=setup(),queueId=randomUUID();

 try{
 x.manager.queueConfigs=new Map([[queueId,{}]]);
 const {epoch}=await x.send("media.info"),job={epoch,jobId:randomUUID()};
 await x.send("media.begin",{...job,url});await new Promise(setImmediate);
 const subtitleArgs={...job,commandId:randomUUID(),languageId:track.id,format:"vtt",queueId};
 await assert.rejects(x.send("media.subtitle-download",{...subtitleArgs,queueId:randomUUID()}),{code:"INVALID_REQUEST"});
 await x.send("media.subtitle-download",subtitleArgs);await new Promise(setImmediate);
 await assert.rejects(x.send("media.subtitle-download",{...subtitleArgs,queueId:"default"}),{code:"INVALID_REQUEST"});
 const video={...job,commandId:randomUUID(),formatId:"v1",audioFormatId:null,subtitle,queueId};
 await x.send("media.download",video);await new Promise(setImmediate);
 const batch={...job,commandId:randomUUID(),formatId:"v1",audioFormatId:null,segments:[segment,{start:2,end:2.8}],exportOptions,subtitle,queueId};
 await x.send("media.batch",batch);await new Promise(setImmediate);
 assert.equal(x.admitted.length,5);assert.ok(x.admitted.every(a=>a.queueId===queueId));
 await assert.rejects(x.send("media.batch",{...batch,queueId:"default"}),{code:"INVALID_REQUEST"});
 }finally{await x.owner.close();}
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
const url="https://www.youtube.com/watch?v=abcdefghijk";
const segment={start:0.5,end:2},exportOptions={mode:"precise",container:"mp4",quality:"balanced",audio:"none",subtitles:false};
test("export bounds, selection binding, duplicate receipts and scoped media progress",async()=>{
 const items=new Map();let selected,adds=0;
 const detector={async getFormats(){return{analysisId:"fixture",title:"Fixture",duration:3,tools:{ffmpeg:true},formats:[{formatId:"v1",group:"video",ext:"mp4",hasVideo:true,hasAudio:true},{formatId:"a1",group:"audio",ext:"m4a",hasAudio:true}]};},analysis(){return{providerId:"youtube"};},selection(options){selected=options;return{url,media:{formatId:options.formatId,segment:options.segment,exportOptions:options.exportOptions}};}};
 const manager={items,async addMedia(input){adds++;const id=randomUUID();items.set(id,{id,kind:"media",filename:"fixture.mp4",createdAt:new Date().toISOString(),status:"downloading",downloadedSize:4096,totalSize:10000,speed:500,stage:null,stageProgress:null,media:input.media,url:"https://private.example/?secret=x",filePath:"C:\\private\\fixture.mp4"});return id;}};
 const owner=createMediaAnalysis(detector,{manager});let seq=0;
 const send=(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);};
 try{
 const {epoch}=send("media.info"),args={epoch,jobId:randomUUID()};send("media.begin",{...args,url});await new Promise(setImmediate);
 const commandId=randomUUID(),req={...args,commandId,formatId:"v1",audioFormatId:null,segment,exportOptions};
 for(const bad of [{...req,segment:{start:-1,end:2}},{...req,segment:{start:2,end:1}},{...req,segment:{start:0,end:4}},{...req,segment:{start:0,end:3}},{...req,segment:{start:0,end:NaN}},{...req,formatId:"a1"},{...req,exportOptions:{...exportOptions,mode:"shell"}},{...req,exportOptions:{...exportOptions,container:"exe"}},{...req,exportOptions:{...exportOptions,quality:"unknown"}},{...req,exportOptions:{...exportOptions,audio:"unknown"}},{...req,exportOptions:{...exportOptions,path:"C:\\private"}}])assert.throws(()=>send("media.download",bad),{code:"INVALID_REQUEST"});
 assert.equal(adds,0);assert.equal(send("media.download",req).state,"pending");await new Promise(setImmediate);
 const receipt=send("media.download-status",{...args,commandId});assert.equal(receipt.state,"applied");assert.deepEqual(selected.segment,segment);assert.deepEqual(selected.exportOptions,exportOptions);assert.equal(adds,1);
 assert.throws(()=>send("media.download",{...req,segment:{start:0.6,end:2}}),{code:"INVALID_REQUEST"});assert.throws(()=>send("media.download",{...req,exportOptions:{...exportOptions,audio:"all"}}),{code:"INVALID_REQUEST"});assert.deepEqual(send("media.download",req),receipt);
 const progressArgs={...args,commandId};let progress=send("media.progress",progressArgs);assert.equal(progress.downloadedSize,4096);assert.ok(!JSON.stringify(progress).includes("private"));assert.equal(progress.id,receipt.id);
 const item=items.get(receipt.id);Object.assign(item,{status:"processing",stage:"trimming",stageProgress:45});progress=send("media.progress",progressArgs);assert.equal(progress.stageProgress,45);assert.equal(progress.stage,"trimming");
 const q=parseRequest({v:1,id:99,op:"media.progress",args:progressArgs});assert.throws(()=>parseReply({v:1,id:99,ok:true,result:{...progress,stageProgress:101}},q),{code:"PROTOCOL_ERROR"});assert.throws(()=>send("media.progress",{...progressArgs,jobId:randomUUID()}),{code:"NOT_FOUND"});item.privateSession=true;assert.throws(()=>send("media.progress",progressArgs),{code:"NOT_FOUND"});
 }finally{await owner.close();}
});

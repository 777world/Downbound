"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{jpegSize,posterUrl,MAX_BYTES}=require("../src/main/supervisor/media-poster");
const url="https://www.youtube.com/watch?v=abcdefghijk";
const video={formatId:"v1",group:"video",ext:"mp4",width:320,height:180,hasVideo:true,hasAudio:false,mergeAudio:true};
const audio={formatId:"a1",group:"audio",ext:"m4a",hasVideo:false,hasAudio:true};
function fixture(){let calls=0;const items=new Map(),analysisId=randomUUID();
 const detector={getFormats:async()=>({analysisId,title:"Test",formats:[video,audio],tools:{ffmpeg:true},thumbnail:"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"}),analysis:()=>({providerId:"youtube"}),selection:opts=>{assert.equal(opts.analysisId,analysisId);return{url,posterUrl:"https://i.ytimg.com/private?sig=secret",media:{formatId:opts.formatId,audioFormatId:opts.audioFormatId,live:false}};}};
 const owner=createMediaAnalysis(detector,{loadPoster:async()=>null,manager:{items,async addMedia(input){calls++;assert.equal(input.posterUrl,undefined);const id=randomUUID();items.set(id,input);return id;}}});
 let seq=0;const send=(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);};
 return{owner,send,items,get calls(){return calls;}};
}
test("media enqueue binds stored video/audio IDs, rejects incompatible selections, recovers receipt and blocks replay",async()=>{
 const x=fixture(),{epoch}=x.send("media.info"),args={epoch,jobId:randomUUID()},commandId=randomUUID();
 try{
 x.send("media.begin",{...args,url});await new Promise(setImmediate);assert.equal(x.send("media.status",args).state,"ready");
 assert.deepEqual(x.send("media.poster",{...args,offset:0}),{...args,offset:0,next:0,total:0,data:""});
 const req={...args,commandId,formatId:"v1",audioFormatId:"a1"};
 for(const bad of [{...req,formatId:"other"},{...req,audioFormatId:"v1"},{...req,formatId:"a1"},{...req,savePath:"C:\\private"}])assert.throws(()=>x.send("media.download",bad),{code:"INVALID_REQUEST"});
 assert.equal(x.send("media.download",req).state,"pending");assert.equal(x.send("media.download",req).state,"pending");await new Promise(setImmediate);
 const receipt=x.send("media.download-status",{...args,commandId});assert.equal(receipt.state,"applied");assert.equal(x.calls,1);
 assert.throws(()=>x.send("media.download",{...req,audioFormatId:null}),{code:"INVALID_REQUEST"});
 x.send("media.release",args);assert.deepEqual(x.send("media.download-status",{...args,commandId}),receipt);
 assert.throws(()=>x.send("media.download",{...req,commandId:randomUUID()}),{code:"NOT_FOUND"});
 }finally{await x.owner.close();}
});
test("thumbnail policy rejects non-CDN, credentialed or oversized images and invalid wire frames",()=>{
 assert.ok(posterUrl("https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"));
 for(const u of ["http://i.ytimg.com/a.jpg","https://i.ytimg.com.evil.test/a.jpg","https://a:b@i.ytimg.com/a.jpg","https://i.ytimg.com:444/a.jpg","file:///C:/x.jpg","https://127.0.0.1/a.jpg"])assert.equal(posterUrl(u),null);
 for(const b of [null,Buffer.alloc(MAX_BYTES+1),Buffer.from("not jpeg"),Buffer.from("ffd8ffc00008080438078101ffd9","hex")])assert.equal(jpegSize(b),null);
 const req=parseRequest({v:1,id:1,op:"media.poster",args:{epoch:randomUUID(),jobId:randomUUID(),offset:0}});
 const result={...req.args,next:1,total:1,data:"YQ=="};
 assert.deepEqual(parseReply({v:1,id:1,ok:true,result},req),result);
 for(const bad of [{...result,data:"YQ"},{...result,data:"YWI="},{...result,total:MAX_BYTES+1},{...result,offset:1,next:2,total:2},{...result,jobId:randomUUID()}])assert.throws(()=>parseReply({v:1,id:1,ok:true,result:bad},req),{code:"PROTOCOL_ERROR"});
});

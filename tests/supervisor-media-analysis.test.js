"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {MediaDetector}=require("../src/main/media/MediaDetector"),{createMediaAnalysis,project}=require("../src/main/supervisor/media-analysis"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{createReadModel}=require("../src/main/supervisor/read-model");
const url="https://www.youtube.com/watch?v=abcdefghijk";
const format=i=>({formatId:String(i),group:"video",ext:"mp4",height:720,width:1280,fps:30,filesize:12345,bitrate:1000,hasVideo:true,hasAudio:true,mergeAudio:false,previewUrl:"https://cdn.example/video?token=secret",httpHeaders:{Cookie:"secret"}});
function fixture(getFormats){const detector=new MediaDetector({wrapper:{getFormats,availability:async()=>({ytdlp:true,ffmpeg:true})},logger:{warn(){},info(){}}});return detector;}
function client(owner){let id=0;return (op,args={})=>{const request=parseRequest({v:1,id:++id,op,args});return parseReply({v:1,id:request.id,ok:true,result:owner.handle(request)},request);};}
async function settled(call,args){for(let i=0;i<200;i++){const r=call("media.status",args);if(!["pending","cancelling"].includes(r.state))return r;await new Promise(r=>setTimeout(r,5));}throw Error("Not settled");}
test("media analysis is opt-in, paginates safe format metadata and deduplicates jobs",async()=>{
 let count=0;
 const detector=fixture(async()=>{count++;return{title:"Fixture video",duration:3,live:false,formats:Array.from({length:100},(_,i)=>format(i)),thumbnail:"https://cdn.example/poster?sig=secret",thumbnails:[{url:"https://cdn.example/poster?sig=secret",httpHeaders:{Cookie:"secret"}}],url,description:"https://cdn.example/?token=secret"};});
 const owner=createMediaAnalysis(detector),call=client(owner),{epoch}=call("media.info"),jobId=randomUUID(),args={epoch,jobId};
 try{
 assert.equal(call("media.begin",{...args,url}).state,"pending");assert.equal(call("media.begin",{...args,url}).state,"pending");
 assert.throws(()=>call("media.begin",{...args,url:"https://youtu.be/zzzzzzzzzzz"}),{code:"INVALID_REQUEST"});
 const status=await settled(call,args);assert.equal(status.state,"ready");assert.equal(status.metadata.formatCount,100);assert.equal(status.metadata.thumbnailCount,1);assert.equal(count,1);
 const rows=[];for(let offset=0;offset<100;){const page=call("media.formats",{...args,offset});assert.ok(Buffer.byteLength(JSON.stringify(page))<7900);assert.ok(!JSON.stringify(page).includes("secret"));rows.push(...page.formats);offset=page.next;}
 assert.deepEqual(rows.map(f=>f.formatId),Array.from({length:100},(_,i)=>String(i)));assert.ok(!JSON.stringify(status).includes("secret"));
 assert.throws(()=>call("media.formats",{...args,offset:101}),{code:"INVALID_REQUEST"});
 assert.throws(()=>call("media.status",{...args,epoch:randomUUID()}),{code:"NOT_FOUND"});
 const req=parseRequest({v:1,id:1,op:"media.formats",args:{...args,offset:0}}),result=owner.handle(req);
 assert.throws(()=>parseReply({v:1,id:1,ok:true,result:{...result,jobId:randomUUID()}},req),{code:"PROTOCOL_ERROR"});
 assert.throws(()=>parseReply({v:1,id:1,ok:true,result:{...result,formats:[{...result.formats[0],previewUrl:"https://secret.test"}],next:1}},req),{code:"PROTOCOL_ERROR"});
 assert.equal(call("media.release",args).released,true);assert.throws(()=>call("media.status",args),{code:"NOT_FOUND"});
 assert.throws(()=>createReadModel({items:new Map()})(parseRequest({v:1,id:1,op:"media.info",args:{}})),{code:"NOT_FOUND"});
 }finally{await owner.close();}
});
test("cancellation keeps the slot occupied until provider stops and never exposes late results",async()=>{
 let started=false,aborted=false;
 const detector=fixture(async(_url,{signal})=>{started=true;await new Promise((resolve,reject)=>{signal.addEventListener("abort",()=>{aborted=true;setTimeout(()=>reject(signal.reason),20);},{once:true});});});
 const owner=createMediaAnalysis(detector),call=client(owner),{epoch}=call("media.info"),args={epoch,jobId:randomUUID()};
 try{
 call("media.begin",{...args,url});while(!started)await new Promise(setImmediate);
 assert.equal(call("media.cancel",args).state,"cancelling");assert.throws(()=>call("media.begin",{epoch,jobId:randomUUID(),url}),{code:"BUSY"});assert.throws(()=>call("media.release",args),{code:"BUSY"});
 assert.equal((await settled(call,args)).state,"cancelled");assert.equal(aborted,true);assert.equal(detector.activeAnalyses.size,0);
 }finally{await owner.close();}
});
test("unsafe inputs, unsupported metadata and provider failures are rejected without raw error text",async()=>{
 const owner=createMediaAnalysis(fixture(async()=>{throw Object.assign(Error("https://private.test/?token=secret"),{code:"PROVIDER_ACCESS_REQUIRED"});})),call=client(owner),{epoch}=call("media.info"),args={epoch,jobId:randomUUID()};
 try{
 for(const bad of ["file:///C:/video.mp4","https://www.youtube.com.evil.test/watch?v=abcdefghijk","https://user:pass@youtube.com/watch?v=abcdefghijk","https://youtube.com/watch?v=abcdefghijk&token=secret","https://youtube.com/watch?v=abcdefghijk#secret"])assert.throws(()=>call("media.begin",{...args,url:bad}),{code:"INVALID_REQUEST"});
 call("media.begin",{...args,url});const r=await settled(call,args);assert.equal(r.state,"failed");assert.equal(r.error,"PROVIDER_ACCESS_REQUIRED");assert.ok(!JSON.stringify(r).includes("secret"));
 assert.throws(()=>project({live:true,formats:[format(1)]}));assert.throws(()=>project({formats:Array.from({length:257},(_,i)=>format(i))}));
 assert.equal(project({title:"https://private.test/?token=secret",formats:[format(1)]}).metadata.title,"Media");
 }finally{await owner.close();}
});
test("cancel before provider initialization finishes does not start extraction",async()=>{
 let release,entered=false,calls=0;
 const detector=fixture(async()=>{calls++;return{formats:[format(1)]};});
 detector.providers.initialize=async()=>{entered=true;await new Promise(r=>release=r);};
 const owner=createMediaAnalysis(detector),call=client(owner),{epoch}=call("media.info"),args={epoch,jobId:randomUUID()};
 try{call("media.begin",{...args,url});while(!entered)await new Promise(setImmediate);call("media.cancel",args);release();assert.equal((await settled(call,args)).state,"cancelled");assert.equal(calls,0);}finally{await owner.close();}
});

test("analysis deadline cancels extraction and release leaves a non-reusable receipt",async()=>{
 let aborted=false;
 const detector=fixture(async(_url,{signal})=>{await new Promise((resolve,reject)=>{signal.addEventListener("abort",()=>{aborted=true;reject(signal.reason);},{once:true});});});
 const owner=createMediaAnalysis(detector,{deadlineMs:25}),call=client(owner),{epoch}=call("media.info"),args={epoch,jobId:randomUUID()};
 try{call("media.begin",{...args,url});assert.equal((await settled(call,args)).state,"cancelled");assert.equal(aborted,true);assert.equal(call("media.release",args).released,true);assert.throws(()=>call("media.begin",{...args,url}),{code:"INVALID_REQUEST"});}finally{await owner.close();}
});


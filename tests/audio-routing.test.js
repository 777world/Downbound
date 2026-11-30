"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),http=require("node:http"),{execFile}=require("node:child_process"),{promisify}=require("node:util");
const {TransferWorker}=require("../src/main/engine/transfer-worker");
const {DownloadManager}=require("../src/main/engine/DownloadManager");
const {PlaybackDownloadRouter}=require("../src/main/media/PlaybackDownloadRouter");
const exec=promisify(execFile),binPath=path.resolve(__dirname,"../bin");
async function waitFor(fn){for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,50));}throw Error("transfer timed out");}
test("explicit audio expectation travels from playback router through queue and real worker",{timeout:30000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-audio-routing-")),out=path.join(root,"out");
 await fs.mkdir(out);
 const file=path.join(root,"silent.mp4");
 await exec(path.join(binPath,"ffmpeg.exe"),["-v","error","-f","lavfi","-i","color=c=black:s=160x90:r=12:d=1","-an","-c:v","libx264","-threads","1","-y",file],{timeout:10000,windowsHide:true});
 const bytes=await fs.readFile(file);
 const server=http.createServer((req,res)=>{res.writeHead(200,{"Content-Type":"video/mp4","Content-Length":bytes.length});res.end(bytes);});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 const worker=new TransferWorker("http");
 let manager;
 t.after(async()=>{try{await manager?.shutdown();}finally{await worker.close();server.closeAllConnections();server.close();await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 manager=new DownloadManager({settings:{defaultDownloadPath:out,maxConcurrentDownloads:1},tempPath:path.join(root,"work"),engineFactory:(_item,options)=>worker.createTransfer({...options,binPath})});
 const router=new PlaybackDownloadRouter();
 const selection={sourceType:"progressive",filename:"silent.mp4",postUrl:"https://www.tiktok.com/@fixture/video/7680286085120855317",url:"http://127.0.0.1:"+server.address().port+"/silent.mp4",site:"tiktok",mimeType:"video/mp4",requirePlaybackAudio:true};
 const id=await router.enqueue(selection,{startImmediately:true},manager);
 await waitFor(()=>manager.requireItem(id).status==="completed"||(manager.requireItem(id).status==="failed"&&manager.requireItem(id).errorCode));
 assert.equal(manager.requireItem(id).status,"failed");assert.equal(manager.requireItem(id).errorCode,"INVALID_MEDIA");assert.match(manager.requireItem(id).error,/audio/i);assert.deepEqual(await fs.readdir(out),[]);
 const second=await router.enqueue({...selection,requirePlaybackAudio:false},{startImmediately:true},manager);
 await waitFor(()=>["failed","completed"].includes(manager.requireItem(second).status));
 assert.equal(manager.requireItem(second).status,"completed");assert.deepEqual(await fs.readFile(manager.requireItem(second).filePath),bytes);
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),http=require("node:http"),{execFile}=require("node:child_process"),{promisify}=require("node:util");
const {ChunkDownloader}=require("../src/main/engine/ChunkDownloader");
const exec=promisify(execFile),binPath=path.resolve(__dirname,"../bin");
test("actual direct transfer refuses to publish video-only output when audio is explicitly required",{timeout:30000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-audio-test-"));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
 const silent=path.join(root,"silent.mp4"),complete=path.join(root,"complete.mp4"),out=path.join(root,"out");
 await fs.mkdir(out);
 const base=["-v","error","-f","lavfi","-i","color=c=black:s=160x90:r=12:d=1"];
 const ffmpeg=path.join(binPath,"ffmpeg.exe");
 await exec(ffmpeg,[...base,"-an","-c:v","libx264","-threads","1","-y",silent],{timeout:10000,windowsHide:true});
 await exec(ffmpeg,[...base,"-f","lavfi","-i","sine=frequency=440:duration=1","-c:v","libx264","-threads","1","-c:a","aac","-shortest","-y",complete],{timeout:10000,windowsHide:true});
 const files={"silent":await fs.readFile(silent),"complete":await fs.readFile(complete)};
 const server=http.createServer((req,res)=>{const data=files[req.url.slice(1)];if(!data){res.writeHead(404);res.end();return;}res.writeHead(200,{"Content-Type":"video/mp4","Content-Length":data.length});res.end(data);});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));t.after(()=>{server.closeAllConnections();server.close();});
 async function run(source,name,requirePlaybackAudio){
  const engine=new ChunkDownloader({url:"http://127.0.0.1:"+server.address().port+"/"+source,filename:name,savePath:out,binPath,connections:1,requirePlaybackAudio});
  let failure;engine.on("error",(_,err)=>failure=err);await engine.start();return {engine,failure};
 }
 const rejected=await run("silent","reject.mp4",true);
 assert.equal(rejected.engine.status,"failed");assert.equal(rejected.failure.code,"INVALID_MEDIA");assert.match(rejected.failure.message,/audio/i);
 assert.deepEqual(await fs.readdir(out),[]);
 const accepted=await run("complete","audio.mp4",true);assert.equal(accepted.engine.status,"completed");assert.deepEqual(await fs.readFile(path.join(out,"audio.mp4")),files.complete);
 const intentional=await run("silent","silent.mp4",false);assert.equal(intentional.engine.status,"completed");assert.deepEqual(await fs.readFile(path.join(out,"silent.mp4")),files.silent);
});

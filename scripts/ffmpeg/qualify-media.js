"use strict";
// Qualification only: never copies files into the working application.
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const os=require("node:os");
const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const {createHash}=require("node:crypto");
const {verifyFfmpegBuild}=require("./verify-build");
const {verifyLiveRecordingProtocols}=require("./verify-live-protocols");
const {verifyHttpsMedia}=require("./verify-https-media");
const {trimVideo}=require("../../src/main/media/VideoTrimmer");
const exec=promisify(execFile);
const project=path.resolve(__dirname,"../..");
const sha=async file=>createHash("sha256").update(await fs.readFile(file)).digest("hex");
async function qualify({root,openssl,baseline=false}){
 root=path.resolve(root);
 if(process.platform!=="win32")throw Error("Windows media qualification requires Windows");
 if(baseline)assert.equal(root,project,"Baseline must be the current project");
 else {
  assert.notEqual(root,project,"Qualify the compact build in its separate staging root");
  await verifyFfmpegBuild({root,required:true});
  assert.equal(await sha(path.join(root,"scripts/ffmpeg/source-lock.json")),await sha(path.join(project,"scripts/ffmpeg/source-lock.json")),"Staged source lock differs from project");
 }
 const binPath=path.join(root,"bin");
 const ffmpeg=path.join(binPath,"ffmpeg.exe"),ffprobe=path.join(binPath,"ffprobe.exe");
 const files=[];
 for(const executable of [ffmpeg,ffprobe])files.push({name:path.basename(executable),bytes:(await fs.stat(executable)).size,sha256:await sha(executable)});
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-media-qualify-"));
 const run=(exe,args)=>exec(exe,args,{windowsHide:true,timeout:60000,maxBuffer:4*1024*1024});
 const convert=args=>run(ffmpeg,["-hide_banner","-v","error","-nostdin","-y",...args]);
 const probe=async file=>JSON.parse((await run(ffprobe,["-v","error","-show_streams","-show_format","-of","json",file])).stdout);
 const checks=[];
 try{
  await verifyLiveRecordingProtocols(binPath);
  checks.push("Required input protocols");
  const tls=await verifyHttpsMedia(binPath,openssl);
  checks.push("Local HTTPS HLS download, decode and untrusted certificate rejection");
  await run(process.execPath,[path.join(__dirname,"verify-av1.js"),ffmpeg,ffprobe,path.join(__dirname,"av1-smoke.mp4"),tmp]);
  checks.push("AV1 software decode and separate AAC merge");
  const sdr=path.join(tmp,"sdr.mp4"),hdr=path.join(tmp,"hdr.mkv"),caption=path.join(tmp,"captions.srt");
  const synth=["-f","lavfi","-i","testsrc2=size=160x96:rate=15","-f","lavfi","-i","sine=frequency=440:sample_rate=44100","-t","3"];
  await convert([...synth,"-c:v","libx264","-preset","ultrafast","-threads","2","-pix_fmt","yuv420p","-c:a","aac",sdr]);
  await fs.writeFile(caption,"1\n00:00:00,000 --> 00:00:02,900\nDownbound qualification\n");
  const cut=await trimVideo({source:sdr,segment:{start:0.5,end:2.5},binPath,options:{container:"mp4",mode:"precise",quality:"balanced"},subtitleSource:caption});
  const streams=(await probe(cut)).streams;
  for(const [type,codec] of [["video","h264"],["audio","aac"],["subtitle","mov_text"]])assert.ok(streams.some(s=>s.codec_type===type&&s.codec_name===codec),"Missing "+codec+" stream");
  checks.push("Actual SDR precise trim with audio and clipped captions");
  await convert([...synth,"-c:v","libx265","-preset","ultrafast","-threads","2","-pix_fmt","yuv420p10le","-color_primaries","bt2020","-colorspace","bt2020nc","-color_trc","smpte2084","-x265-params","pools=1:frame-threads=1:log-level=error","-c:a","aac",hdr]);
  const hdrCut=await trimVideo({source:hdr,segment:{start:0.5,end:2.5},binPath,options:{container:"mkv",mode:"precise",quality:"balanced"}});
  const h=(await probe(hdrCut)).streams.find(s=>s.codec_type==="video");
  assert.equal(h.codec_name,"hevc");assert.equal(h.pix_fmt,"yuv420p10le");assert.equal(h.color_transfer,"smpte2084");assert.equal(h.color_primaries,"bt2020");
  checks.push("Actual HDR precise trim preserving 10-bit PQ and BT.2020");
  const mp3=path.join(tmp,"audio.mp3"),png=path.join(tmp,"preview.png");
  await convert(["-i",sdr,"-vn","-c:a","libmp3lame",mp3]);
  assert.ok((await probe(mp3)).streams.some(s=>s.codec_name==="mp3"));
  await convert(["-i",sdr,"-vf","scale=160:100:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=160:100:(ow-iw)/2:(oh-ih)/2:color=0x171d24","-frames:v","1",png]);
  assert.equal((await fs.readFile(png)).subarray(0,8).toString("hex"),"89504e470d0a1a0a");
  checks.push("MP3 encoding and PNG preview");
  for(const file of [cut,hdrCut,mp3])await convert(["-xerror","-i",file,"-map","0:v?","-map","0:a?","-f","null","-"]);
  checks.push("Decode all exported audio/video outputs");
  return {passed:true,baseline,root,checks,files,totalBytes:files.reduce((sum,f)=>sum+f.bytes,0),tls};
 }finally{await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});}
}
if(require.main===module){
 const [root,openssl,mode]=process.argv.slice(2);
 if(!root||!openssl||mode&&mode!=="--baseline")throw Error("Usage: qualify-media.js <root> <openssl> [--baseline]");
 qualify({root,openssl,baseline:mode==="--baseline"}).then(x=>console.log(JSON.stringify(x,null,2))).catch(e=>{console.error(e);process.exitCode=1;});
}
module.exports={qualify};

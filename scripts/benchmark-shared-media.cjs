
"use strict";
const {execFileSync}=require("node:child_process"),{performance}=require("node:perf_hooks"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const base=path.resolve("bin"),shared=path.resolve(process.argv[2]),out=process.argv[3];
const commands=["encoders","decoders","filters","demuxers","muxers","protocols","hwaccels"];
function list(dir,command){const s=execFileSync(path.join(dir,"ffmpeg.exe"),["-hide_banner","-"+command],{encoding:"utf8",maxBuffer:16*1024*1024,windowsHide:true});
 const set=new Set();
 for(const line of s.split(/\r?\n/)){const match=line.match(/^\s*[A-Z.]{1,8}\s+([a-zA-Z0-9_,.-]+)\s{1,}/);if(match&&match[1]!=="=")for(const n of match[1].split(","))set.add(n);else if(["protocols","hwaccels"].includes(command)&&/^\s*[a-z0-9_+.-]+\s*$/.test(line))set.add(line.trim());}
 return set;}
const result={capabilities:{},missing:[]};
for(const c of commands){const before=list(base,c),after=list(shared,c);assert(before.size>0,c);const missing=[...before].filter(x=>!after.has(x));result.capabilities[c]={before:before.size,after:after.size,missing};result.missing.push(...missing.map(x=>c+":"+x));}
const tmp=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"downbound-media-shared-"));
try{const times=[];for(const dir of [base,shared]){const t=performance.now(),video=path.join(tmp,"video.mp4"),audio=path.join(tmp,"audio.mp3"),preview=path.join(tmp,"preview.png");
 const run=(args)=>execFileSync(path.join(dir,"ffmpeg.exe"),["-hide_banner","-loglevel","error","-y",...args],{windowsHide:true});
 run(["-f","lavfi","-i","testsrc2=size=96x64:rate=5","-f","lavfi","-i","sine=frequency=440","-t","1","-c:v","libx264","-c:a","aac",video]);
 run(["-i",video,"-vn","-c:a","libmp3lame",audio]);run(["-i",video,"-frames:v","1",preview]);
 const probe=JSON.parse(execFileSync(path.join(dir,"ffprobe.exe"),["-v","error","-show_streams","-of","json",video],{encoding:"utf8",windowsHide:true}));
 assert(probe.streams.some(x=>x.codec_name==="h264"));assert(probe.streams.some(x=>x.codec_name==="aac"));assert(fs.statSync(audio).size>0);assert.equal(fs.readFileSync(preview).subarray(0,8).toString("hex"),"89504e470d0a1a0a");
 times.push({build:dir===base?"static":"shared",elapsedMs:performance.now()-t});}result.smoke=times;
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));


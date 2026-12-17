"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs/promises"),{execFileSync}=require("node:child_process");
const {clipCaptions,trimVideo}=require("../src/main/media/VideoTrimmer"),{mediaFixture}=require("./media-fixture");
test("caption timing clips both boundaries, rebases timestamps, supports identifiers and drops nonoverlap",()=>{
 const text="WEBVTT\n\nid-1\n00:00.000 --> 00:01.500 line:90%\nFirst\n\n00:01.500 --> 00:03.000\nSecond\n\n00:04.000 --> 00:05.000\nOutside\n";
 assert.equal(clipCaptions(text,.5,1.5),"1\n00:00:00,000 --> 00:00:01,000\nFirst\n\n2\n00:00:01,000 --> 00:00:01,500\nSecond\n");
 assert.equal(clipCaptions(text,1.6,1.1),"1\n00:00:00,000 --> 00:00:01,100\nSecond\n");
 assert.equal(clipCaptions(text,6,1),"");
 assert.equal(clipCaptions("1\r\n00:00:00,000 --> 00:00:03,000\r\nHello\r\n",1,1),"1\n00:00:00,000 --> 00:00:01,000\nHello\n");
});
test("real encoder handles a clip without overlapping captions", {timeout:30000},async t=>{
 const f=await mediaFixture(t);if(!f)return;
 const caption=path.join(f.dir,"outside.vtt");await fs.writeFile(caption,"WEBVTT\n\n00:10.000 --> 00:11.000\nOutside\n");
 const output=await trimVideo({source:path.join(f.dir,"video.mp4"),segment:{start:.5,end:2},binPath:path.resolve("bin"),subtitleSource:caption,options:{mode:"precise",container:"mp4",audio:"none"}});
 const info=JSON.parse(execFileSync(path.resolve("bin/ffprobe.exe"),["-v","error","-show_streams","-show_format","-of","json",output],{encoding:"utf8",windowsHide:true}));
 assert.ok(info.streams.some(s=>s.codec_type==="video"));assert.ok(Math.abs(Number(info.format.duration)-1.5)<.15);
 assert.ok(!(await fs.readdir(f.dir)).some(n=>n.startsWith("clip-captions-")));
});
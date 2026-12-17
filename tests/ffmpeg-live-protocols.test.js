"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {missingInputProtocols,verifyLiveRecordingProtocols}=require("../scripts/ffmpeg/verify-live-protocols");
test("HTTPS capability gate checks input support rather than output-only protocols",()=>{
 const good="Supported file protocols:\r\nInput:\r\n file\r\n http\r\n https\r\n tcp\r\n tls\r\nOutput:\r\n file\r\n";
 assert.deepEqual(missingInputProtocols(good),[]);
 assert.deepEqual(missingInputProtocols("Input:\n file\n http\n tcp\nOutput:\n https\n tls\n"),["https","tls"]);
});
test("live recording gate rejects missing protocols and never launches an external URL",async()=>{
 let calls=0;
 await assert.rejects(verifyLiveRecordingProtocols("bin",async(exe,args,options)=>{
  calls++;assert.deepEqual(args,["-hide_banner","-protocols"]);assert.equal(options.timeout,10000);
  return {stdout:"Input:\n file\n http\n tcp\nOutput:\n https\n tls\n"};
 }),error=>error.code==="FFMPEG_LIVE_PROTOCOLS_MISSING"&&error.message.includes("https, tls"));
 assert.equal(calls,1);
 await assert.rejects(verifyLiveRecordingProtocols("bin",async()=>{throw Error("probe failed")}),/probe failed/);
});


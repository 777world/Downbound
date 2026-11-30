"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{Readable}=require("node:stream");
const {UniversalMediaProvider}=require("../src/main/media/UniversalMediaProvider");
function page(flags,packet,serial=1){
 const p=Buffer.from(packet),h=Buffer.alloc(28);h.write("OggS");h[5]=flags;h.writeUInt32LE(serial,14);h[26]=1;h[27]=p.length;return Buffer.concat([h,p]);
}
async function probe(body){
 const url="https://example.org/clip.ogg";
 const provider=new UniversalMediaProvider({requestImpl:async()=>{const response=Readable.from([body.subarray(0,15),body.subarray(15)]);response.statusCode=200;response.headers={"content-type":"video/ogg","content-length":String(body.length)};return {response,url}}});
 return (await provider.getFormats(url)).result.formats[0];
}
test("mislabelled audio-only Ogg is classified from complete BOS codec headers",async()=>{
 const f=await probe(Buffer.concat([page(2,"OpusHead"),page(0,"data")]));assert.equal(f.group,"audio");assert.equal(f.ext,"ogg");assert.equal(f.transfer.mimeType,"audio/ogg");
});
test("multiplexed, unknown and malformed Ogg remain conservative",async()=>{
 for(const data of [
  Buffer.concat([page(2,"OpusHead"),page(2,Buffer.from([128,116,104,101,111,114,97]),2),page(0,"data")]),
  Buffer.concat([page(2,"Unknown"),page(2,"OpusHead",2),page(0,"data")]),
  Buffer.concat([page(2,"OpusHead"),Buffer.from("bad")]),
  page(2,"OpusHead")
 ]){const f=await probe(data);assert.equal(f.group,"video");assert.equal(f.ext,"ogv")}
});

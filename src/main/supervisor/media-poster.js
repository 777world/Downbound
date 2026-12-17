"use strict";
const https=require("node:https");

const MAX_BYTES=256*1024,CHUNK=4096;
function jpegSize(b){
 if(!Buffer.isBuffer(b)||b.length<12||b.length>MAX_BYTES||b.readUInt16BE(0)!==0xffd8||b.readUInt16BE(b.length-2)!==0xffd9)return null;
 let offset=2;
 while(offset+4<=b.length){
  if(b[offset++]!==255)return null;
  while(b[offset]===255)offset++;
  const marker=b[offset++];if(marker===0xda||marker===0xd9)return null;
  if(offset+2>b.length)return null;const size=b.readUInt16BE(offset);
  if(size<2||offset+size>b.length)return null;
  if([0xc0,0xc1,0xc2].includes(marker)){
   if(size<8)return null;const height=b.readUInt16BE(offset+3),width=b.readUInt16BE(offset+5);
   return width>0&&height>0&&width<=1920&&height<=1080?{width,height}:null;
  }
  offset+=size;
 }
 return null;
}
function posterUrl(value){
 try{const u=new URL(value);return u.protocol==="https:"&&["i.ytimg.com","img.youtube.com"].includes(u.hostname)&&!u.port&&!u.username&&!u.password&&!u.hash&&u.href.length<=2048?u.href:null;}catch{return null;}
}
async function fetchPoster(value,signal){
 const url=posterUrl(value);if(!url)return null;
 return new Promise((resolve,reject)=>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
  const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  const req=https.get(url,{lookup:require("../engine/public-transfer-policy").createPublicLookup(),signal:combined,agent:false,headers:{Accept:"image/jpeg"}},res=>{
   const length=Number(res.headers["content-length"]);
   if(res.statusCode!==200||!/^image\/jpeg(?:;|$)/i.test(String(res.headers["content-type"]))||length>MAX_BYTES){res.destroy();resolve(null);return;}
   let size=0;const chunks=[];
   res.on("data",b=>{size+=b.length;if(size>MAX_BYTES){res.destroy();resolve(null);}else chunks.push(b);});
   res.on("end",()=>{const bytes=Buffer.concat(chunks);resolve(jpegSize(bytes)?bytes:null);});
   res.on("error",reject);
  });
  req.on("error",reject);req.on("close",()=>clearTimeout(timer));
 });
}
module.exports={MAX_BYTES,CHUNK,jpegSize,posterUrl,fetchPoster};

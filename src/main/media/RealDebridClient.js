"use strict";
const https=require("node:https"),net=require("node:net");
const {createPublicLookup,peerTubeHost}=require("../engine/public-transfer-policy");
const {isPublicAddress}=require("../engine/remote-torrent");
const {sanitizeFilename}=require("../engine/utils");
const BASE="https://api.real-debrid.com/rest/1.0",MAX=256*1024;
function sourceUrl(value){
 const u=new URL(value);
 if(!["https:","http:"].includes(u.protocol)||u.username||u.password||u.port||u.hash||!peerTubeHost(u.hostname)||net.isIP(u.hostname)||u.href.length>8192)throw Error("Use an authorized public file-host URL.");
 return u.href;
}
function downloadUrl(value){
 const u=new URL(value);
 if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||!/(^|\.)download\.real-debrid\.com$/i.test(u.hostname)||u.href.length>8192)throw Error("Debrid returned an unrecognized download host.");
 return u.href;
}
function transport(url,{method,headers,body,signal}){
 return new Promise((resolve,reject)=>{
  const req=https.request(url,{method,headers,signal,agent:false,lookup:createPublicLookup(),timeout:15000},res=>resolve(res));
  req.on("error",reject);req.on("timeout",()=>req.destroy(Error("Debrid connection timed out.")));req.end(body);
 });
}
class RealDebridClient{
 #token;
 constructor({token,requestImpl=transport}){
  if(typeof token!=="string"||!/^[A-Za-z0-9._~-]{16,256}$/.test(token))throw Error("Enter a valid account API token.");
  this.#token=token;this.request=requestImpl;
 }
 close(){this.#token=null}
 async call(route,{method="GET",fields,signal}={}){
  if(!this.#token)throw Error("Debrid account is disconnected.");
  if(!["/user","/unrestrict/link"].includes(route))throw Error("Unsupported Debrid API operation.");
  const body=fields?new URLSearchParams(fields).toString():undefined,deadline=AbortSignal.timeout(15000);
  const combined=signal?AbortSignal.any([signal,deadline]):deadline;
  let response;
  try{
   response=await this.request(BASE+route,{method,body,signal:combined,headers:{Authorization:"Bearer "+this.#token,Accept:"application/json",...(body?{"Content-Type":"application/x-www-form-urlencoded","Content-Length":Buffer.byteLength(body)}:{})}});
   if(response.statusCode===401||response.statusCode===403)throw Error("Debrid account rejected the request. Check your account authorization.");
   if(response.statusCode===429)throw Error("Debrid rate limit reached; retry later.");
   if(response.statusCode<200||response.statusCode>=300)throw Error("Debrid API request failed (HTTP "+response.statusCode+").");
   if(Number(response.headers?.["content-length"])>MAX)throw Error("Debrid response exceeded its size limit.");
   const chunks=[];let n=0;for await(const b of response){combined.throwIfAborted();n+=b.length;if(n>MAX)throw Error("Debrid response exceeded its size limit.");chunks.push(b)}
   return JSON.parse(Buffer.concat(chunks,n).toString("utf8"));
  }catch(e){
   // Never expose API bodies, URLs or tokens in diagnostics.
   if(/^Debrid (?:account rejected|rate limit|API request failed|response exceeded)/.test(e.message))throw e;
   throw Error("Debrid request failed or was interrupted.");
  }finally{response?.destroy()}
 }
 async account(signal){
  const r=await this.call("/user",{signal});
  return {connected:true,username:String(r.username||"").slice(0,80),type:String(r.type||"").slice(0,40),expiration:typeof r.expiration==="string"?r.expiration.slice(0,50):null};
 }
 async resolveLink(link,{signal}={}){
  const r=await this.call("/unrestrict/link",{method:"POST",fields:{link:sourceUrl(link)},signal});
  const url=downloadUrl(r.download);
  const filename=sanitizeFilename(String(r.filename||"download").slice(0,240));
  if(!Number.isSafeInteger(r.filesize)||r.filesize<=0)throw Error("Debrid returned an invalid file size.");
  // This is a sensitive bearer-like URL, not safe for persistent history or logs.
  // The next integration must use the existing session vault and scoped DNS.
  return {url,filename,filesize:r.filesize,privateSession:true,provider:"real-debrid"};
 }
}
module.exports={RealDebridClient,sourceUrl,downloadUrl};

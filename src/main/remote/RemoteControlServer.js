"use strict";
const https=require("node:https"),{randomBytes,createHash,timingSafeEqual}=require("node:crypto");
const fs=require("node:fs"),path=require("node:path"),{verifyLan}=require("./lan-policy"),{validatePublicUrl}=require("../engine/public-transfer-policy");
const hash=value=>createHash("sha256").update(value).digest();
async function readSubmission(req){
 if(req.headers["transfer-encoding"]||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"]||""))throw Error("Invalid submission.");
 const size=Number(req.headers["content-length"]);if(!Number.isInteger(size)||size<2||size>8192)throw Error("Invalid submission.");
 let count=0;const chunks=[];
 for await(const chunk of req){count+=chunk.length;if(count>size)throw Error("Invalid submission.");chunks.push(chunk)}
 if(count!==size)throw Error("Invalid submission.");
 const data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
 if(!data||Object.keys(data).length!==1||typeof data.url!=="string"||data.url.length>4096)throw Error("Invalid submission.");
 const u=new URL(data.url);
 if(!["http:","https:"].includes(u.protocol)||u.username||u.password||u.hash)throw Error("Invalid submission.");
 return {url:u.href,startImmediately:true};
}
class RemoteControlServer{
 constructor({manager,key,cert,token,port=0,lan=null,expiresMs=60*60*1000}){
  if(!manager||typeof manager.getAll!=="function"||!key||!cert||typeof token!=="string"||!/^[A-Za-z0-9_-]{43,128}$/.test(token))throw Error("Manager, TLS credentials and a strong access token required.");
  this.lan=lan?verifyLan({...lan,cert}):null;this.address=this.lan?.address||"127.0.0.1";this.expires=this.lan?Date.now()+Math.min(3600000,expiresMs):Infinity;
  this.manager=manager;this.digest=hash(token);this.port=port;this.server=https.createServer({key,cert,minVersion:"TLSv1.2",maxHeaderSize:8192,requestTimeout:5000,headersTimeout:5000},(req,res)=>{void this.handle(req,res).catch(()=>this.reply(res,500,{error:"Request failed."}))});
  this.server.maxConnections=16;this.server.setTimeout(8000,socket=>socket.destroy());this.active=0;this.failures=0;this.blockUntil=0;this.accepting=false;
 }
 start(){return new Promise((resolve,reject)=>{this.server.once("error",reject);this.server.listen(this.port,this.address,()=>{this.server.removeListener("error",reject);this.accepting=true;resolve({address:this.address,port:this.server.address().port})})})}
 reply(res,status,data){if(res.headersSent||res.destroyed)return;res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'","Referrer-Policy":"no-referrer","Connection":"close"});res.end(JSON.stringify(data))}
 revoke(newToken){if(typeof newToken!=="string"||!/^[A-Za-z0-9_-]{43,128}$/.test(newToken))throw Error("Invalid replacement token.");this.digest=hash(newToken);this.failures=0;this.blockUntil=0}
 async handle(req,res){
  const host=this.address+":"+this.server.address().port;
  // Loopback only. Refuse DNS rebinding, cookies, cross-origin browser calls,
  // URL query credentials, and anything except the explicit API surface.
  if(!this.accepting||Date.now()>=this.expires||req.headers.host!==host||(this.lan&&req.socket.remoteAddress!==this.lan.peer)||(!this.lan&&req.headers.origin!==undefined)||(this.lan&&req.headers.origin!==undefined&&req.headers.origin!=="https://"+host)||req.headers.cookie!==undefined||req.url.includes("?")||req.url.includes("#"))return this.reply(res,403,{error:"Forbidden."});
  if(this.lan&&req.method==="GET"&&["/","/remote.js","/remote.css"].includes(req.url)){
   const asset=req.url==="/"?"remote.html":req.url.slice(1),type=asset.endsWith(".html")?"text/html":asset.endsWith(".js")?"application/javascript":"text/css";
   res.writeHead(200,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'","Referrer-Policy":"no-referrer","Connection":"close"});return res.end(fs.readFileSync(path.join(__dirname,asset)));
  }
  if(Date.now()<this.blockUntil)return this.reply(res,429,{error:"Temporarily locked."});
  const supplied=/^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(req.headers.authorization||"")?.[1];
  if(!supplied||!timingSafeEqual(hash(supplied),this.digest)){if(++this.failures>=5){this.blockUntil=Date.now()+30000;this.failures=0}return this.reply(res,401,{error:"Unauthorized."})}
  this.failures=0;
  if(this.active>=4)return this.reply(res,429,{error:"Busy."});
  if(!(req.method==="POST"&&req.url==="/v1/downloads")&&(req.headers["transfer-encoding"]||Number(req.headers["content-length"]||0)>0))return this.reply(res,400,{error:"Request bodies are not accepted."});
  this.active++;
  try{
   if(req.method==="GET"&&req.url==="/v1/downloads"){
    const visible=this.manager.getRemoteDownloads?.()??this.manager.getAll().filter(x=>!x.privateSession&&!x.sessionRequired).slice(0,500);
    const rows=visible.map(x=>({id:x.id,filename:String(x.filename||"download").slice(0,180),status:String(x.status),downloadedSize:Math.max(0,Number(x.downloadedSize)||0),totalSize:Math.max(0,Number(x.totalSize)||0),speed:Math.max(0,Number(x.speed)||0)}));
    return this.reply(res,200,{downloads:rows});
   }
   if(req.method==="POST"&&req.url==="/v1/downloads"){
    let input;try{input=await readSubmission(req);if(this.lan){input.url=validatePublicUrl(input.url,"phone-public");input.networkPolicy="phone-public"}}catch{return this.reply(res,400,{error:"Invalid HTTP(S) download submission."})}
    try{const id=await this.manager.addDownload(input);return this.reply(res,201,{id})}catch{return this.reply(res,409,{error:"Download could not be queued."})}
   }
   const match=/^\/v1\/downloads\/([a-f0-9-]{36})\/(pause|resume)$/i.exec(req.url);
   if(req.method==="POST"&&match){
    const item=typeof this.manager.findRemoteDownload==="function"?this.manager.findRemoteDownload(match[1]):this.manager.getAll().find(x=>x.id===match[1]&&!x.privateSession&&!x.sessionRequired);
    if(!item)return this.reply(res,404,{error:"Download not found."});
    const action=match[2];
    if(action==="resume"&&!["paused","queued"].includes(item.status)||action==="pause"&&!["queued","connecting","downloading","retrying"].includes(item.status))return this.reply(res,409,{error:"Action is unavailable for this download."});
    await this.manager[action](item.id);
    return this.reply(res,200,{ok:true});
   }
   return this.reply(res,404,{error:"Unknown operation."});
  }finally{this.active--}
 }
 async close(){this.accepting=false;this.digest=randomBytes(32);this.server.closeAllConnections?.();await new Promise(resolve=>this.server.close(()=>resolve()))}
}
module.exports={RemoteControlServer};

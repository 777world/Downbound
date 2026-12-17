"use strict";
const http=require("node:http"),https=require("node:https"),{randomBytes}=require("node:crypto"),{pipeline}=require("node:stream/promises"),{Transform}=require("node:stream");
const {createPublicLookup}=require("../engine/public-transfer-policy");
const MAX_SIZE=512*1024*1024,TTL=15*60*1000,MAX_GRANTS=32,MAX_ACTIVE=4;
const token=()=>randomBytes(32).toString("hex");
const isToken=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
function sourceUrl(value){
 try{const u=new URL(value);return u.protocol==="https:"&&/^(?:[a-z0-9-]+\.)*googlevideo\.com$/.test(u.hostname)&&u.pathname==="/videoplayback"&&!u.port&&!u.username&&!u.password&&!u.hash&&u.href.length<=8192?u.href:null;}catch{return null;}
}
function parseRange(value){
 if(value===undefined)return null;
 const m=typeof value==="string"&&/^bytes=(\d{1,12})-(\d{0,12})$/.exec(value);
 if(!m)return false;
 const start=Number(m[1]),end=m[2]?Number(m[2]):null;
 return start<MAX_SIZE&&(end===null||end>=start&&end<MAX_SIZE)?{start,end}:false;
}
function responseHeaders(status,headers,range,mime){
 const length=Number(headers["content-length"]);
 if(!/^\d+$/.test(String(headers["content-length"]))||!Number.isSafeInteger(length)||length<=0||length>MAX_SIZE||headers["content-encoding"]&&headers["content-encoding"]!=="identity"||String(headers["content-type"]).split(";")[0].trim().toLowerCase()!==mime)return null;
 const safe={"content-type":mime,"content-length":String(length),"accept-ranges":"bytes","cache-control":"no-store","x-content-type-options":"nosniff"};
 if(range){
  const m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(headers["content-range"]));
  if(status!==206||!m)return null;
  const [start,end,total]=m.slice(1).map(Number);
  if(![start,end,total].every(Number.isSafeInteger)||start!==range.start||end<start||end>=total||total>MAX_SIZE||end-start+1!==length||end!==(range.end===null?total-1:Math.min(range.end,total-1)))return null;
  safe["content-range"]="bytes "+start+"-"+end+"/"+total;
 }else if(status!==200||headers["content-range"])return null;
 return {safe,length};
}
function upstream(url,range,signal){
 return new Promise((resolve,reject)=>{
  const headers={Accept:"video/mp4,video/webm","Accept-Encoding":"identity"};
  if(range)headers.Range="bytes="+range.start+"-"+(range.end??"");
  const req=https.get(url,{headers,lookup:createPublicLookup(),agent:false,signal},resolve);
  req.on("error",reject);req.setTimeout(15000,()=>req.destroy(Error("Preview timeout")));
 });
}
async function createMediaPreview({open=upstream,now=Date.now}={}){
 const grants=new Map(),jobs=new Map(),active=new Set();let closed=false;
 function revoke(jobId){const id=jobs.get(jobId);if(!id)return;const g=grants.get(id);if(g)for(const c of g.active)c.abort();grants.delete(id);jobs.delete(jobId);}
 function sweep(){for(const [id,g] of grants)if(g.expires<=now())revoke(g.jobId);}
 const server=http.createServer({maxHeaderSize:4096,requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
  const reject=code=>{if(!res.headersSent)res.writeHead(code,{"cache-control":"no-store","content-length":"0"});res.end();};
  if(closed||req.socket.remoteAddress!=="127.0.0.1"||req.headers.host!=="127.0.0.1:"+server.address().port||req.url!=="/preview"||req.method!=="GET"||req.headers.origin||req.headers["sec-fetch-site"]||req.headers.cookie)return reject(404);
  sweep();
  const auth=req.headers.authorization,id=typeof auth==="string"&&auth.startsWith("Bearer ")?auth.slice(7):null;
  const g=isToken(id)?grants.get(id):null;
  if(!g)return reject(404);
  const range=parseRange(req.headers.range);
  if(range===false)return reject(416);
  if(active.size>=MAX_ACTIVE||g.active.size>=2)return reject(503);
  if(g.remaining<=0)return reject(410);
  const controller=new AbortController();active.add(controller);g.active.add(controller);
  const timer=setTimeout(()=>controller.abort(),Math.max(1,Math.min(120000,g.expires-now())));timer.unref?.();
  const abort=()=>controller.abort();res.on("close",abort);
  let remote;
  try{
   remote=await open(g.url,range,controller.signal);
   controller.signal.throwIfAborted();
   const meta=responseHeaders(remote.statusCode,remote.headers,range,g.mime);
   if(!meta||meta.length>g.remaining){remote.destroy();return reject(502);}
   g.remaining-=meta.length;
   let bytes=0;
   const limit=new Transform({transform(chunk,_enc,cb){bytes+=chunk.length;cb(bytes>meta.length?Error("Preview length mismatch"):null,chunk);},flush(cb){cb(bytes===meta.length?null:Error("Preview truncated"));}});
   res.writeHead(remote.statusCode,meta.safe);
   await pipeline(remote,limit,res,{signal:controller.signal});
  }catch{if(!res.headersSent)reject(502);else res.destroy();}
  finally{clearTimeout(timer);res.off("close",abort);remote?.destroy();active.delete(controller);g.active.delete(controller);}
 });
 server.maxConnections=16;server.keepAliveTimeout=1000;
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
 server.on("error",()=>{});
 return {
  issue(jobId,format){
   if(closed)return null;sweep();
   const url=sourceUrl(format?.previewUrl),mime=format?.ext==="mp4"?"video/mp4":format?.ext==="webm"?"video/webm":null;
   if(!url||!mime||format.group!=="video"||!format.hasVideo||!format.hasAudio||format.available===false||format.transfer||format.requiresDirectAnalysis||format.providerLiveRecording||(format.filesize!=null&&format.filesize>MAX_SIZE))return null;
   const existing=jobs.get(jobId),old=grants.get(existing);
   if(old&&old.url===url&&old.mime===mime)return {port:server.address().port,token:existing};
   revoke(jobId);if(grants.size>=MAX_GRANTS)return null;
   const id=token();grants.set(id,{jobId,url,mime,expires:now()+TTL,remaining:MAX_SIZE*2,active:new Set()});jobs.set(jobId,id);
   return {port:server.address().port,token:id};
  },
  revoke,
  async close(){if(closed)return;closed=true;for(const jobId of [...jobs.keys()])revoke(jobId);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 };
}
module.exports={createMediaPreview,sourceUrl,parseRange,responseHeaders,isToken,MAX_SIZE};
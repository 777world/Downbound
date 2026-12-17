"use strict";
const {randomUUID}=require("node:crypto");
const {isToken,parseRange}=require("./media-preview");
const SCHEME="downbound-preview";
function registerPreviewScheme(protocol){
 protocol.registerSchemesAsPrivileged([{scheme:SCHEME,privileges:{standard:true,secure:true,stream:true}}]);
}
function directLoopbackFetch(value,{headers,signal}){
 const http=require("node:http"),{Readable}=require("node:stream"),url=new URL(value);
 if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||!url.port||url.pathname!=="/preview"||url.username||url.password||url.search||url.hash)throw Error("Invalid preview endpoint");
 return new Promise((resolve,reject)=>{
  const req=http.get({hostname:"127.0.0.1",port:Number(url.port),path:"/preview",agent:false,headers,signal},res=>{
   const safe=new Headers();
   for(const k of ["content-type","content-length","content-range","accept-ranges","cache-control","x-content-type-options"]){const v=res.headers[k];if(typeof v==="string")safe.set(k,v);}
   if(![200,206].includes(res.statusCode)){res.destroy();resolve(new Response(null,{status:res.statusCode>=200&&res.statusCode<=599?res.statusCode:502}));return;}
   resolve(new Response(Readable.toWeb(res),{status:res.statusCode,headers:safe}));
  });
  req.on("error",reject);req.setTimeout(15000,()=>req.destroy(Error("Preview timeout")));
 });
}
function installDesktopPreview(protocol,{now=Date.now,fetchImpl=directLoopbackFetch}={}){
 const grants=new Map();let closed=false;
 const fail=status=>new Response(null,{status,headers:{"cache-control":"no-store"}});
 protocol.handle(SCHEME,async request=>{
  if(closed||request.method!=="GET")return fail(404);
  let url;try{url=new URL(request.url);}catch{return fail(404);}
  if(url.protocol!==SCHEME+":"||url.hostname!=="media"||url.port||url.username||url.password||url.search||url.hash)return fail(404);
  const g=grants.get(url.pathname.slice(1));if(!g||g.expires<=now())return fail(404);
  const range=request.headers.get("range");if(range!==null&&parseRange(range)===false)return fail(416);
  try{
   const headers={Authorization:"Bearer "+g.token};if(range!==null)headers.Range=range;
   const result=await fetchImpl("http://127.0.0.1:"+g.port+"/preview",{headers,redirect:"error",signal:AbortSignal.any([request.signal,g.controller.signal]),credentials:"omit"});
   if(![200,206].includes(result.status)){await result.body?.cancel();return fail(result.status===416?416:502);}
   const safe=new Headers();for(const k of ["content-type","content-length","content-range","accept-ranges","cache-control","x-content-type-options"]){const v=result.headers.get(k);if(v!==null)safe.set(k,v);}
   return new Response(result.body,{status:result.status,headers:safe});
  }catch{return fail(502);}
 });
 return {
  publish(ticket){
   if(closed||!Number.isInteger(ticket?.port)||ticket.port<1||ticket.port>65535||!isToken(ticket.token))return null;
   for(const [id,g] of grants)if(g.expires<=now()){g.controller.abort();grants.delete(id);}
   if(grants.size>=32)return null;
   const id=randomUUID();grants.set(id,{...ticket,expires:now()+15*60*1000,controller:new AbortController()});
   return SCHEME+"://media/"+id;
  },
  revoke(url){if(typeof url!=="string")return;const id=url.split("/").at(-1),g=grants.get(id);if(g){g.controller.abort();grants.delete(id);}},
  close(){if(closed)return;closed=true;for(const g of grants.values())g.controller.abort();grants.clear();protocol.unhandle(SCHEME);}
 };
}
module.exports={registerPreviewScheme,installDesktopPreview,SCHEME};
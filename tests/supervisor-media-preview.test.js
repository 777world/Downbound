"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{Readable}=require("node:stream"),{randomUUID}=require("node:crypto");
const {createMediaPreview,sourceUrl,parseRange,responseHeaders,MAX_SIZE}=require("../src/main/supervisor/media-preview"),{installDesktopPreview}=require("../src/main/supervisor/desktop-preview"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
const format={previewUrl:"https://r1.googlevideo.com/videoplayback?sig=secret",ext:"mp4",group:"video",hasVideo:true,hasAudio:true,available:true};
function fixtureResponse(data,status,headers){const stream=Readable.from([Buffer.from(data)]);stream.statusCode=status;stream.headers=headers;return stream;}
test("preview URL, byte range and response admission reject unsafe or ambiguous sources",()=>{
 for(const u of ["http://r1.googlevideo.com/videoplayback","https://googlevideo.com.evil.test/videoplayback","https://evilgooglevideo.com/videoplayback","https://user@googlevideo.com/videoplayback","https://googlevideo.com:444/videoplayback","https://googlevideo.com/other","https://googlevideo.com/videoplayback#fragment","https://127.0.0.1/videoplayback"])assert.equal(sourceUrl(u),null);
 assert.equal(sourceUrl(format.previewUrl),format.previewUrl);
 for(const r of ["bytes=0-1,2-3","bytes=-5","bytes=5-4","bytes=536870912-","items=0-1","bytes=0-999999999999"])assert.equal(parseRange(r),false);
 assert.deepEqual(parseRange("bytes=2-"),{start:2,end:null});
 const headers={"content-type":"video/mp4","content-length":"4","content-range":"bytes 2-5/6"},r=parseRange("bytes=2-");
 assert.equal(responseHeaders(206,headers,r,"video/mp4").length,4);
 for(const h of [{...headers,"content-range":"bytes 1-4/6"},{...headers,"content-range":"bytes 2-5/9999999999"},{...headers,"content-length":"3"},{...headers,"content-type":"text/html"},{...headers,"content-encoding":"gzip"}])assert.equal(responseHeaders(206,h,r,"video/mp4"),null);
 assert.equal(responseHeaders(302,headers,r,"video/mp4"),null);
 assert.equal(responseHeaders(200,headers,r,"video/mp4"),null);
});
test("loopback preview requires a private grant, validates ranges and expires/revokes",async()=>{
 let now=0,requests=0;
 const preview=await createMediaPreview({now:()=>now,open:async(url,range)=>{
  requests++;assert.equal(url,format.previewUrl);
  const body="abcdef",start=range?.start||0,end=range?Math.min(range.end??5,5):5;
  return fixtureResponse(body.slice(start,end+1),range?206:200,{"content-type":"video/mp4","content-length":String(end-start+1),...(range?{"content-range":"bytes "+start+"-"+end+"/6"}:{})});
 }});
 try{
 const job=randomUUID(),ticket=preview.issue(job,format);assert.ok(ticket);
 assert.deepEqual(preview.issue(job,format),ticket);
 for(const f of [{...format,hasAudio:false},{...format,filesize:MAX_SIZE+1},{...format,previewUrl:"https://evil.test/x"},{...format,transfer:{}}])assert.equal(preview.issue(randomUUID(),f),null);
 const url="http://127.0.0.1:"+ticket.port+"/preview",auth={Authorization:"Bearer "+ticket.token};
 for(const headers of [{},{Authorization:"Bearer "+"0".repeat(64)},{...auth,Origin:"https://evil.test"},{...auth,Cookie:"a=b"}])assert.equal((await fetch(url,{headers})).status,404);
 assert.equal((await fetch(url,{headers:{...auth,Range:"bytes=0-1,3-4"}})).status,416);
 assert.equal(requests,0);
 const response=await fetch(url,{headers:{...auth,Range:"bytes=2-4"}});assert.equal(response.status,206);assert.equal(await response.text(),"cde");assert.equal(response.headers.get("content-range"),"bytes 2-4/6");assert.equal(response.headers.get("cache-control"),"no-store");
 assert.equal(requests,1);preview.revoke(job);assert.equal((await fetch(url,{headers:auth})).status,404);
 const next=preview.issue(job,format);now=15*60*1000+1;assert.equal((await fetch(url,{headers:{Authorization:"Bearer "+next.token}})).status,404);
 }finally{await preview.close();}
});
test("desktop protocol never exposes ticket or redirects and rejects unknown opaque URLs",async()=>{
 let handler,calls=0,now=0;
 const protocol={handle(s,f){assert.equal(s,"downbound-preview");handler=f;},unhandle(){handler=null;}};
 const proxy=installDesktopPreview(protocol,{now:()=>now,fetchImpl:async(url,options)=>{calls++;assert.equal(url,"http://127.0.0.1:12345/preview");assert.equal(options.headers.Authorization,"Bearer "+"a".repeat(64));assert.equal(options.redirect,"error");return new Response("abc",{status:206,headers:{"content-type":"video/mp4","content-length":"3","content-range":"bytes 0-2/3","set-cookie":"secret","location":"https://evil.test/"}});}});
 try{
 assert.equal(proxy.publish({port:0,token:"a".repeat(64)}),null);
 const url=proxy.publish({port:12345,token:"a".repeat(64)});assert.match(url,/^downbound-preview:\/\/media\/[a-f0-9-]+$/);assert.ok(!url.includes("12345"));
 assert.equal((await handler(new Request(url+"?x=1"))).status,404);
 assert.equal((await handler(new Request(url,{method:"POST"}))).status,404);
 assert.equal((await handler(new Request(url,{headers:{Range:"bytes=-3"}}))).status,416);
 assert.equal(calls,0);
 const r=await handler(new Request(url,{headers:{Range:"bytes=0-2"}}));assert.equal(r.status,206);assert.equal(await r.text(),"abc");assert.equal(r.headers.get("location"),null);assert.equal(r.headers.get("set-cookie"),null);
 proxy.revoke(url);assert.equal((await handler(new Request(url))).status,404);
 const other=proxy.publish({port:12345,token:"a".repeat(64)});now=15*60*1000+1;assert.equal((await handler(new Request(other))).status,404);
 }finally{proxy.close();}
});
test("preview wire correlates tickets and rejects extra source fields",()=>{
 const args={epoch:randomUUID(),jobId:randomUUID()},req=parseRequest({v:1,id:1,op:"media.preview-ticket",args});
 const result={...args,ticket:{port:12345,token:"a".repeat(64)},formatId:"p1"};
 assert.deepEqual(parseReply({v:1,id:1,ok:true,result},req),result);
 for(const bad of [{...result,jobId:randomUUID()},{...result,ticket:{...result.ticket,url:format.previewUrl}},{...result,ticket:{...result.ticket,port:0}},{...result,ticket:null}])assert.throws(()=>parseReply({v:1,id:1,ok:true,result:bad},req),{code:"PROTOCOL_ERROR"});
});
test("reanalysis revokes previous preview and only publishes the opaque client URL",async()=>{
 const {createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{createDesktopMedia}=require("../src/main/supervisor/desktop-media");
 const source={...format,formatId:"p1",width:320,height:180,fps:15};
 const detector={async getFormats(){return {analysisId:"fixture",title:"Fixture",duration:3,formats:[source],tools:{ffmpeg:true}};},analysis(){return{providerId:"youtube",formats:[source]};}};
 const server=await createMediaPreview({open:async()=>{throw Error("No playback requested");}});
 const owner=createMediaAnalysis(detector,{preview:server});let seq=0,previous=null,revokes=0;
 const desktop=createDesktopMedia({epoch:owner.handle({op:"media.info",args:{}}).epoch,preview:{publish(ticket){previous=ticket;return "downbound-preview://media/"+randomUUID();},revoke(){revokes++;}},request:async(op,args)=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);}});
 try{
 const a=await desktop.analyze("https://www.youtube.com/watch?v=abcdefghijk","one");assert.equal(a.ok,true);assert.match(a.value.formats[0].previewUrl,/^downbound-preview:/);assert.ok(!JSON.stringify(a).includes("googlevideo.com"));
 const old=previous;assert.ok(old);
 const b=await desktop.analyze("https://www.youtube.com/watch?v=abcdefghijk","two");assert.equal(b.ok,true);assert.notEqual(previous.token,old.token);assert.ok(revokes>0);
 const denied=await fetch("http://127.0.0.1:"+old.port+"/preview",{headers:{Authorization:"Bearer "+old.token}});assert.equal(denied.status,404);
 await desktop.cancel("two");
 }finally{await owner.close();await server.close();}
});
test("revoking an active preview aborts its upstream stream",async()=>{
 const {PassThrough}=require("node:stream");let aborted=false,stream;
 const server=await createMediaPreview({open:async(_url,_range,signal)=>{
  stream=new PassThrough();stream.statusCode=200;stream.headers={"content-type":"video/mp4","content-length":"1000"};
  signal.addEventListener("abort",()=>{aborted=true;stream.destroy();},{once:true});stream.write(Buffer.from("abc"));return stream;
 }});
 try{
 const id=randomUUID(),ticket=server.issue(id,format);
 const res=await fetch("http://127.0.0.1:"+ticket.port+"/preview",{headers:{Authorization:"Bearer "+ticket.token}});
 assert.equal(res.status,200);const reader=res.body.getReader();const first=await reader.read();assert.equal(Buffer.from(first.value).toString(),"abc");
 server.revoke(id);await assert.rejects(reader.read());assert.equal(aborted,true);
 }finally{stream?.destroy();await server.close();}
});

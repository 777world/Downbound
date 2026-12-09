"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),http=require("node:http"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),{randomBytes,createHash}=require("node:crypto");
const {validatePublicUrl}=require("../src/main/engine/public-transfer-policy");
const httpModule=require("../src/main/engine/http");
const realRequest=httpModule.request;
const signed="https://server.download.real-debrid.com/d/fixture-secret/file.zip";
let origin;
httpModule.request=async (url,options)=>{
 assert.equal(validatePublicUrl(url,options.networkPolicy),signed);
 assert.equal(options.networkPolicy,"debrid-private");
 const {networkPolicy,...rest}=options;
 const result=await realRequest(origin+"/file.zip",rest);
 return {...result,url:signed};
};
const {ChunkDownloader}=require("../src/main/engine/ChunkDownloader");
test("private Debrid download through scoped transport fixture verifies exact size and checksum; size mismatch publishes nothing",{timeout:15000},async()=>{
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-debrid-transfer-")),bytes=randomBytes(2*1024*1024),sha=b=>createHash("sha256").update(b).digest("hex");
 let requests=0;const server=http.createServer((req,res)=>{requests++;const r=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range||"");const a=r?Number(r[1]):0,b=r?Math.min(bytes.length-1,Number(r[2])):bytes.length-1;res.setHeader("ETag",'"debrid-fixture"');res.setHeader("Accept-Ranges","bytes");res.setHeader("Content-Type","application/octet-stream");res.setHeader("Content-Length",b-a+1);if(r)res.writeHead(206,{"Content-Range":"bytes "+a+"-"+b+"/"+bytes.length});res.end(bytes.subarray(a,b+1))});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));origin="http://127.0.0.1:"+server.address().port;
 try{
  for(const valid of [true,false]){
   const out=path.join(folder,valid?"correct":"wrong");await fs.mkdir(out);
   const engine=new ChunkDownloader({id:valid?"correct":"wrong",url:signed,filename:"file.zip",savePath:out,tempPath:path.join(folder,"work-"+(valid?"correct":"wrong")),networkPolicy:"debrid-private",debridExpectedSize:bytes.length+(valid?0:1),connections:4});
   let failure,done;engine.on("error",(_,e)=>failure=e);engine.on("complete",(_,x)=>done=x);await engine.start();
   if(valid){assert.equal(engine.status,"completed",failure?.message);assert.equal(sha(await fs.readFile(done.filePath)),sha(bytes));}
   else{assert.equal(engine.status,"failed");assert.match(failure.message,/Private Debrid transfer failed/);assert.equal(failure.message.includes("fixture-secret"),false);assert.deepEqual(await fs.readdir(out),[]);}
  }
  console.log(JSON.stringify({bytes:bytes.length,requests,sha256:sha(bytes),mismatchedSizeRejected:true,fixtureTransport:true}));
 }finally{httpModule.request=realRequest;await new Promise(r=>server.close(r));await fs.rm(folder,{recursive:true,force:true})}
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),http=require("node:http"),https=require("node:https"),{fork,execFileSync}=require("node:child_process"),{randomBytes,createHash}=require("node:crypto");
const sha=b=>createHash("sha256").update(b).digest("hex");
test("headless CLI authenticates real HTTPS submissions, downloads exact bytes, persists and shuts down cleanly",{timeout:45000},async()=>{
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-headless-cli-")),profile=path.join(folder,"profile"),out=path.join(folder,"out"),config=path.join(folder,"config.json"),keyFile=path.join(folder,"key.pem"),certFile=path.join(folder,"cert.pem"),tokenFile=path.join(folder,"token"),token=randomBytes(32).toString("base64url");
 const payload=randomBytes(2*1024*1024);
 let child,log="",port;
 const origin=http.createServer((req,res)=>{if(req.url.endsWith(".sha256"))return res.end(sha(payload));const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range||"");const a=range?Number(range[1]):0,b=range?Math.min(payload.length-1,Number(range[2])):payload.length-1;res.setHeader("ETag",'"fixture-cli"');res.setHeader("Accept-Ranges","bytes");res.setHeader("Content-Type","application/octet-stream");res.setHeader("Content-Length",b-a+1);if(range)res.writeHead(206,{"Content-Range":"bytes "+a+"-"+b+"/"+payload.length});res.end(payload.subarray(a,b+1))});
 await new Promise(r=>origin.listen(0,"127.0.0.1",r));
 async function launch(){
  log="";port=undefined;
  child=fork((process.env.QA_HEADLESS_LAUNCHER||path.join(__dirname,"../src/main/remote/headless-cli.js")),[config],{silent:true,execArgv:[],...(process.env.QA_HEADLESS_EXE?{execPath:process.env.QA_HEADLESS_EXE,env:{...process.env,ELECTRON_RUN_AS_NODE:"1"}}:{})});
  child.stdout.on("data",b=>{log+=b;for(const l of log.split(/\r?\n/))try{const row=JSON.parse(l);if(row.ready)port=row.port}catch{}});
  child.stderr.on("data",b=>{log+=b});
  const end=Date.now()+15000;while(Date.now()<end&&!port&&child.exitCode===null)await new Promise(r=>setTimeout(r,30));
  assert.ok(port,"Headless CLI not ready: "+log);assert.equal(log.includes(token),false);
 }
 async function stop(){if(!child)return;const c=child;child=null;if(c.exitCode!==null)return;await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{c.kill();reject(Error("Headless stop timeout"))},12000);c.once("exit",code=>{clearTimeout(timeout);try{assert.equal(code,0);resolve()}catch(e){reject(e)}});c.send({type:"stop"})})}
 try{
  await fs.mkdir(out);
  execFileSync("C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost","-addext","subjectAltName=DNS:localhost,IP:127.0.0.1","-keyout",keyFile,"-out",certFile],{windowsHide:true,stdio:"ignore"});
  await fs.writeFile(tokenFile,token,{flag:"wx"});await fs.writeFile(config,JSON.stringify({profile,downloadPath:out,keyFile,certFile,tokenFile}));
  const cert=await fs.readFile(certFile);
  await launch();
  const call=(route,method="GET",value,auth=token,extra={})=>new Promise((resolve,reject)=>{const body=value===undefined?null:JSON.stringify(value),req=https.request({hostname:"127.0.0.1",servername:"localhost",port,path:route,method,ca:cert,headers:{Authorization:"Bearer "+auth,...(body?{"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}:{}),...extra}},res=>{let b="";res.on("data",c=>b+=c);res.on("end",()=>resolve({status:res.statusCode,body:JSON.parse(b)}))});req.on("error",reject);req.end(body)});
  const url="http://127.0.0.1:"+origin.address().port+"/fixture.bin";
  assert.equal((await call("/v1/downloads","POST",{url},"bad")).status,401);
  assert.equal((await call("/v1/downloads","POST",{url},token,{Origin:"https://evil.invalid"})).status,403);
  assert.equal((await call("/v1/downloads","POST",{url:"file:///C:/Windows/system.ini"})).status,400);
  assert.equal((await call("/v1/downloads","POST",{url,savePath:"C:\\Windows"})).status,400);
  const result=await call("/v1/downloads","POST",{url});assert.equal(result.status,201);
  let job;const end=Date.now()+15000;while(Date.now()<end){job=(await call("/v1/downloads")).body.downloads.find(x=>x.id===result.body.id);if(["completed","failed"].includes(job?.status))break;await new Promise(r=>setTimeout(r,40))}
  assert.equal(job.status,"completed",JSON.stringify(job));assert.equal(sha(await fs.readFile(path.join(out,job.filename))),sha(payload));
  assert.equal(Object.hasOwn(job,"url"),false);assert.equal(Object.hasOwn(job,"savePath"),false);
  await stop();await launch();assert.equal((await call("/v1/downloads")).body.downloads.find(x=>x.id===job.id).status,"completed");await stop();
  console.log(JSON.stringify({bytes:payload.length,sha256:sha(payload),restart:true,unauthorizedRejected:true,originRejected:true}));
 }finally{await stop().catch(()=>{});await new Promise(r=>origin.close(r));await fs.rm(folder,{recursive:true,force:true})}
});

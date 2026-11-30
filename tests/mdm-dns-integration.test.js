"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),http=require("node:http"),dgram=require("node:dgram"),{createHash}=require("node:crypto");
const {createServices}=require("../src/main/services"),{validateServers}=require("../src/main/engine/NetworkPolicy");
const root=path.resolve(__dirname,".."),hash=b=>createHash("sha256").update(b).digest("hex");
test("configured DNS is used by real transfer worker for probe, sidecar and file, with no global DNS changes",{timeout:45000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-dns-real-")),bytes=Buffer.alloc(2*1024*1024,53),queries=[],requests=[];
 let services;
 const dns=dgram.createSocket("udp4");
 dns.on("message",(msg,rinfo)=>{
  if(msg.length<17)return;
  let end=12,labels=[];
  while(end<msg.length&&msg[end]){const len=msg[end++];if(len>63||end+len>msg.length)return;labels.push(msg.subarray(end,end+len).toString("ascii"));end+=len}
  if(end+5>msg.length)return;
  end++;const type=msg.readUInt16BE(end);end+=4;const host=labels.join(".");
  queries.push({host,type});
  const eligible=host==="downbound-dns-fixture.invalid",answer=eligible&&type===1;
  const head=Buffer.alloc(12);head.writeUInt16BE(msg.readUInt16BE(0),0);head.writeUInt16BE(eligible?0x8180:0x8183,2);head.writeUInt16BE(1,4);head.writeUInt16BE(answer?1:0,6);
  const record=Buffer.from([0xc0,0x0c,0,1,0,1,0,0,0,30,0,4,127,0,0,1]);
  const response=Buffer.concat([head,msg.subarray(12,end),...(answer?[record]:[])]);
  dns.send(response,rinfo.port,rinfo.address);
 });
 await new Promise((r,j)=>{dns.once("error",j);dns.bind(0,"127.0.0.1",r)});
 const httpServer=http.createServer((req,res)=>{
  requests.push({path:req.url,host:req.headers.host});
  if(req.url==="/fixture.bin.sha256"){res.setHeader("Content-Type","text/plain");res.end(hash(bytes));return}
  if(req.url!=="/fixture.bin"){res.writeHead(404);res.end();return}
  const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range||"");
  const a=range?Number(range[1]):0,b=range?Math.min(bytes.length-1,Number(range[2])):bytes.length-1;
  res.setHeader("ETag",'"fixture-dns"');res.setHeader("Accept-Ranges","bytes");res.setHeader("Content-Type","application/octet-stream");res.setHeader("Content-Length",b-a+1);
  if(range)res.writeHead(206,{"Content-Range":"bytes "+a+"-"+b+"/"+bytes.length});
  res.end(bytes.subarray(a,b+1));
 });
 await new Promise(r=>httpServer.listen(0,"127.0.0.1",r));
 try{
  const sys=require("node:dns").getServers();
  services=await createServices({userDataPath:path.join(dir,"profile"),downloadPath:path.join(dir,"out"),binPath:path.join(root,"bin"),extensionPath:path.join(root,"dist-extension"),port:0});
  await services.settings.set("customDnsServers",["127.0.0.1:"+dns.address().port]);await services.settings.set("retryAttempts",0);
  const addr="http://downbound-dns-fixture.invalid:"+httpServer.address().port+"/fixture.bin";
  const id=await services.manager.addDownload({url:addr,filename:"fixture.bin",startImmediately:true});
  const until=Date.now()+20000;let job;
  while(Date.now()<until){job=services.manager.requireItem(id);if(["completed","failed"].includes(job.status))break;await new Promise(r=>setTimeout(r,50))}
  assert.equal(job.status,"completed",job.error);assert.equal(hash(await fs.readFile(job.filePath)),hash(bytes));
  assert.ok(queries.some(x=>x.host==="downbound-dns-fixture.invalid"&&x.type===1));
  assert.ok(requests.some(x=>x.path==="/fixture.bin.sha256"));assert.ok(requests.every(x=>x.host.startsWith("downbound-dns-fixture.invalid:")));
  const bad=await services.manager.addDownload({url:"http://unavailable-dns-fixture.invalid:"+httpServer.address().port+"/fixture.bin",filename:"unavailable.bin",startImmediately:true});
  const end=Date.now()+15000;let rejected;while(Date.now()<end){rejected=services.manager.requireItem(bad);if(rejected.status==="failed")break;await new Promise(r=>setTimeout(r,50))}
  assert.equal(rejected.status,"failed",rejected.error);assert.ok(queries.some(x=>x.host==="unavailable-dns-fixture.invalid"));
  assert.deepEqual(require("node:dns").getServers(),sys);
  console.log(JSON.stringify({bytes:bytes.length,queries,requests:requests.length,failedResolverClosed:true}));
 }finally{await services?.close();await new Promise(r=>httpServer.close(r));await new Promise(r=>dns.close(r));await fs.rm(dir,{recursive:true,force:true})}
});
test("DNS endpoint validation handles literal IPv4 and IPv6 with optional explicit ports",()=>{assert.deepEqual(validateServers(["1.1.1.1","[::1]:5353","127.0.0.1:5353"]),["1.1.1.1","[::1]:5353","127.0.0.1:5353"]);for(const value of ["example.org","1.1.1.1:0","1.1.1.1:65536","[1.1.1.1]:53","https://1.1.1.1"])assert.throws(()=>validateServers([value]),/literal/)});

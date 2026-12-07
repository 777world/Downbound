const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),os=require('node:os'),{createHash}=require('node:crypto');
const {DownloadEngine}=require('./DownloadEngine');
async function setup(t,handler){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'downbound-probe-reuse-'));
 const server=http.createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true})});
 return {url:'http://127.0.0.1:'+server.address().port,dir}
}
async function run(engine){let err;engine.on('error',(_,e)=>err=e);await engine.start();return err}
test('range-ignored complete response is consumed once, including independent sidecar verification',async t=>{
 const data=require('node:crypto').randomBytes(2*1024*1024+33),sha=createHash('sha256').update(data).digest('hex');let files=0,sidecars=0;
 const {url,dir}=await setup(t,(req,res)=>{
  if(req.url==='/file.bin.sha256'){sidecars++;res.end(sha);return}
  files++;if(files===1)assert.equal(req.headers.range,'bytes=0-0');res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':data.length,ETag:'"stable"'});res.end(data)
 });
 const d=new DownloadEngine({url:url+'/file.bin',filename:'file.bin',savePath:dir});
 assert.equal(await run(d),undefined);assert.equal(d.status,'completed');assert.equal(files,1);assert.equal(sidecars,1);assert.equal(d.sha256,sha);
 assert.deepEqual(await fs.readFile(path.join(dir,'file.bin')),data)
});
test('bad sidecar still prevents publication with the reused response',async t=>{
 const data=Buffer.from('real bytes');let files=0;
 const {url,dir}=await setup(t,(req,res)=>{
  if(req.url.endsWith('.sha256'))return res.end('0'.repeat(64));
  files++;res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':data.length,ETag:'"stable"'});res.end(data)
 });
 const d=new DownloadEngine({url:url+'/file.bin',savePath:dir,filename:'file.bin'});
 const err=await run(d);assert.equal(err.code,'CHECKSUM_MISMATCH');assert.equal(files,1);assert.deepEqual(await fs.readdir(dir),[])
});
test('retained response is released when preparation fails',async t=>{
 let closed;const closure=new Promise(r=>closed=r);
 const {url,dir}=await setup(t,(req,res)=>{
  if(req.url.endsWith('.sha256'))return res.writeHead(404).end();
  res.once('close',closed);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':10*1024*1024,ETag:'"stable"'});res.write(Buffer.alloc(64*1024));
 });
 const d=new DownloadEngine({url:url+'/file.bin',savePath:dir,filename:'file.bin'});
 d.prepare=async()=>{throw Error('fixture preparation failure')};
 assert.match((await run(d)).message,/fixture preparation failure/);
 await Promise.race([closure,new Promise((_,j)=>{const timer=setTimeout(()=>j(Error('response was not released')),1000);timer.unref()})]);
 assert.equal(d.initialFullResponse,null);
});

test('a closed retained body falls back to a fresh verified request',async t=>{
 const data=Buffer.from('fallback data'),sha=createHash('sha256').update(data).digest('hex');let files=0;
 const {url,dir}=await setup(t,(req,res)=>{
  if(req.url.endsWith('.sha256'))return res.end(sha);
  files++;res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':data.length,ETag:'"stable"'});res.end(data)
 });
 const d=new DownloadEngine({url:url+'/file.bin',savePath:dir,filename:'file.bin'});
 const prepare=d.prepare.bind(d);d.prepare=async info=>{await prepare(info);d.initialFullResponse?.destroy()};
 assert.equal(await run(d),undefined);assert.equal(files,2);assert.equal(d.initialFullResponse,null);
 assert.deepEqual(await fs.readFile(path.join(dir,'file.bin')),data)
});

for (const advertised of [false, true]) {
 test(`trusted SHA-256 ${advertised ? "checks an advertised sidecar" : "skips a guessed sidecar"}`, async t => {
  const data = Buffer.from("payload with independently verified checksum");
  const expectedSha256 = createHash("sha256").update(data).digest("hex");
  const requests = [];
  const {url,dir} = await setup(t,(req,res) => {
   requests.push(req.url);
   if (req.url === "/digest.sha256" || req.url === "/file.bin.sha256")
    return res.end("0".repeat(64));
   res.writeHead(200,{
    "Content-Type":"application/octet-stream",
    "Content-Length":data.length,
    ETag:'"stable"',
    ...(advertised ? {Link:'</digest.sha256>; rel="checksum"'} : {}),
   });
   res.end(data);
  });
  const engine = new DownloadEngine({url:url+"/file.bin",savePath:dir,filename:"file.bin",expectedSha256});
  const error = await run(engine);
  if (advertised) {
   assert.equal(error?.code,"CHECKSUM_MISMATCH");
   assert.deepEqual(requests,["/file.bin","/digest.sha256"]);
   assert.deepEqual(await fs.readdir(dir),[]);
  } else {
   assert.equal(error,undefined);
   assert.deepEqual(requests,["/file.bin"]);
   assert.deepEqual(await fs.readFile(path.join(dir,"file.bin")),data);
  }
 });
}

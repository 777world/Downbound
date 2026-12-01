'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{createHash}=require('node:crypto');
const {DownloadEngine}=require('./DownloadEngine');
const {DurablePartials}=require('./durable-partials');
const MB=1024**2, data=Buffer.alloc(10*MB,0x63),sha=createHash('sha256').update(data).digest('hex');
async function fixture(t,{ranges='none',hold=false}={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'downbound-single-checkpoint-'));let calls=0;
 const server=http.createServer((req,res)=>{
  calls++;
  res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':data.length,'Accept-Ranges':ranges,ETag:'"fixed-v1"','x-checksum-sha256':sha});
  if(hold&&calls===1)res.write(data.subarray(0,5*MB));else res.end(data);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true})});
 return {dir,url:'http://127.0.0.1:'+server.address().port+'/file.bin',calls:()=>calls};
}
function instrumentSync(t,{fail=false}={}){
 const open=fs.open;let calls=0;
 t.mock.method(fs,'open',async(file,...args)=>{
  const handle=await open(file,...args);
  if(String(file).endsWith('.part')){
   const sync=handle.sync.bind(handle);handle.sync=async()=>{calls++;if(fail)throw Error('injected disk flush failure');return sync()};
  }
  return handle;
 });
 return ()=>calls;
}
async function run(d){let error;d.on('error',(_,e)=>error=e);await d.start();return error}
test('explicitly non-resumable reused response flushes once before verified publication',async t=>{
 const f=await fixture(t),syncs=instrumentSync(t),d=new DownloadEngine({url:f.url,filename:'file.bin',savePath:f.dir});
 assert.equal(await run(d),undefined);assert.equal(d.status,'completed');assert.equal(d.resumable,false);assert.equal(syncs(),1);assert.equal(f.calls(),1);
 assert.equal(createHash('sha256').update(await fs.readFile(path.join(f.dir,'file.bin'))).digest('hex'),sha)
});
test('server claiming byte ranges keeps periodic durable checkpoints even when probe is ignored',async t=>{
 const f=await fixture(t,{ranges:'bytes'}),syncs=instrumentSync(t),d=new DownloadEngine({url:f.url,filename:'file.bin',savePath:f.dir});
 assert.equal(await run(d),undefined);assert.equal(d.status,'completed');assert.ok(syncs()>=3);
});
test('pause flushes the received prefix; explicitly non-resumable restart fetches complete file',async t=>{
 const f=await fixture(t,{hold:true}),syncs=instrumentSync(t),opts={url:f.url,filename:'file.bin',savePath:f.dir,id:'pause'};
 const d=new DownloadEngine(opts);d.on('error',()=>{});const task=d.start();
 const deadline=Date.now()+5000;
 while(Date.now()<deadline){if(d.partialPath&&(await fs.stat(d.partialPath).catch(()=>null))?.size>=5*MB)break;await new Promise(r=>setTimeout(r,10))}
 assert.equal((await fs.stat(d.partialPath)).size,5*MB);assert.equal(syncs(),0);
 assert.deepEqual((await DurablePartials.read(d.stateFile)).offsets,[0]);
 await d.pause();await task;assert.equal(d.status,'paused');assert.equal(syncs(),1);
 assert.deepEqual((await DurablePartials.read(d.stateFile)).offsets,[5*MB]);assert.equal(d.downloadedSize,5*MB);
 const d2=new DownloadEngine(opts);assert.equal(await run(d2),undefined);assert.equal(d2.status,'completed');assert.equal(syncs(),2);assert.equal(f.calls(),2);
 assert.equal(createHash('sha256').update(await fs.readFile(path.join(f.dir,'file.bin'))).digest('hex'),sha)
});
test('failed final disk flush cannot advance state or publish the file',async t=>{
 const f=await fixture(t),syncs=instrumentSync(t,{fail:true}),d=new DownloadEngine({url:f.url,filename:'file.bin',savePath:f.dir});
 const err=await run(d);assert.match(err.message,/injected disk flush failure/);assert.equal(d.status,'failed');assert.equal(syncs(),1);
 assert.deepEqual((await DurablePartials.read(d.stateFile)).offsets,[0]);await assert.rejects(fs.stat(path.join(f.dir,'file.bin')),{code:'ENOENT'});
});

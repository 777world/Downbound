"use strict";
const fs=require("node:fs"),fsp=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),http=require("node:http");
const {createHash}=require("node:crypto"),{spawn,execFileSync}=require("node:child_process"),{performance}=require("node:perf_hooks"),Module=require("node:module"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,".."),MiB=1048576,size=32*MiB,jobs=4,connections=8;
const block=Buffer.alloc(65536,83);
const h=createHash("sha256");for(let n=0;n<size/block.length;n++)h.update(block);const digest=h.digest("hex");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function worker(mode,delay,folder,...urls){
 const filename=path.join(root,"src/main/engine/durable-partials.js");
 {
   let source=fs.readFileSync(filename,"utf8");
   if(mode==="after"){const changed=source.replace("const POSITIONED_WRITE_BUFFER_BYTES = 4 * 1024 * 1024;","const POSITIONED_WRITE_BUFFER_BYTES = 1024 * 1024;");if(changed===source)throw Error("buffer benchmark anchor missing");source=changed;}
   const m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));require.cache[filename]=m;m._compile(source,filename);
 }
 const {ChunkDownloader}=require("../src/main/engine/ChunkDownloader");
 // Delayed writes exercise backpressure on the real filesystem. No fake bytes,
 // no altered checksum or checkpoint behavior; both variants get equal delays.
 const open=fsp.open.bind(fsp);
 if(delay)fsp.open=async(file,...args)=>{const handle=await open(file,...args);if(args[0]==="r+"){const writev=handle.writev.bind(handle);handle.writev=async(...values)=>{await sleep(delay);return writev(...values);};}return handle;};
 global.gc?.();const base=process.memoryUsage(),peak={...base};
 const sample=()=>{const m=process.memoryUsage();for(const k of ["rss","arrayBuffers","heapUsed","external"])peak[k]=Math.max(peak[k],m[k]);};
 const timer=setInterval(sample,5),started=performance.now(),cpu=process.cpuUsage();
 const engines=urls.map((url,i)=>new ChunkDownloader({id:"fixture-"+i,url,savePath:folder,tempPath:path.join(folder,"work"),filename:"fixture-"+i+".bin",filenameExplicit:true,connections,expectedSha256:digest}));
 try{
  await Promise.all(engines.map(async e=>{let error;e.on("error",(_id,err)=>{error=err;});await e.start();if(error)throw error;assert.equal(e.status,"completed");}));
  sample();const ms=performance.now()-started,c=process.cpuUsage(cpu);clearInterval(timer);
  // Independent reread, outside timed memory measurements.
  for(const e of engines){const p=path.join(folder,e.filename);assert.equal((await fsp.stat(p)).size,size);const hash=createHash("sha256");for await(const chunk of fs.createReadStream(p))hash.update(chunk);assert.equal(hash.digest("hex"),digest);}
  console.log(JSON.stringify({mode,delay,ms,cpuMs:(c.user+c.system)/1000,peakRssMiB:peak.rss/MiB,peakBufferDeltaMiB:(peak.arrayBuffers-base.arrayBuffers)/MiB,segments:engines.map(e=>e.segmentCount),verified:engines.length}));
 }finally{clearInterval(timer);fsp.open=open;}
}
async function fixture(){
 let active=0,peak=0;
 const servers=await Promise.all(Array.from({length:jobs},async()=>{const s=http.createServer((req,res)=>{
  let start=0,end=size-1;const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");
  if(range){start=Number(range[1]);end=range[2]?Math.min(Number(range[2]),end):end;}
  const headers={"Content-Length":end-start+1,"Content-Type":"application/octet-stream","Accept-Ranges":"bytes","ETag":'"fixture-v1"',"X-Checksum-Sha256":digest};
  if(range)headers["Content-Range"]="bytes "+start+"-"+end+"/"+size;
  res.writeHead(range?206:200,headers);if(req.method==="HEAD")return res.end();
  active++;peak=Math.max(active,peak);res.on("close",()=>active--);
  let remaining=end-start+1;
  function send(){if(res.destroyed)return;while(remaining>0){const n=Math.min(block.length,remaining);remaining-=n;if(!res.write(block.subarray(0,n))){res.once("drain",send);return;}}res.end();}send();
 });await new Promise(r=>s.listen(0,"127.0.0.1",r));return s;}));
 return {urls:servers.map(s=>"http://127.0.0.1:"+s.address().port+"/file.bin"),reset(){peak=active;},get peak(){return peak;},async close(){for(const s of servers)s.closeAllConnections();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));}};
}
async function run(mode,delay,f){
 const folder=await fsp.mkdtemp(path.join(os.tmpdir(),"downbound-worker-buffer-"));
 try{
  f.reset();
  const output=await new Promise((resolve,reject)=>{const p=spawn(process.execPath,["--expose-gc",__filename,"--worker",mode,String(delay),folder,...f.urls],{cwd:root,windowsHide:true});let out="",err="";p.stdout.on("data",d=>out+=d);p.stderr.on("data",d=>err+=d);const timer=setTimeout(()=>p.kill(),90000);p.on("error",reject);p.on("exit",code=>{clearTimeout(timer);code===0?resolve(out):reject(Error(err||out||"worker exit "+code));});});
  const row=JSON.parse(output.trim());row.peakServerRequests=f.peak;return row;
 }finally{await fsp.rm(folder,{recursive:true,force:true});}
}
async function main(){
 if(process.argv[2]==="--worker"){const [mode,delay,folder,...urls]=process.argv.slice(3);return worker(mode,Number(delay),folder,...urls);}
 const f=await fixture(),results=[];
 try{for(const delay of [0,10]){
  const trials={before:[],after:[]};
  for(let i=0;i<3;i++)for(const mode of i%2?["after","before"]:["before","after"]){const row=await run(mode,delay,f);trials[mode].push(row);console.log(JSON.stringify(row));}
  const summary=Object.fromEntries(Object.entries(trials).map(([mode,t])=>[mode,Object.fromEntries(["ms","cpuMs","peakRssMiB","peakBufferDeltaMiB","peakServerRequests"].map(k=>[k,t.map(x=>x[k]).sort((a,b)=>a-b)[1]]))]));
  results.push({delay,trials,summary});console.log(JSON.stringify({delay,summary}));
  if(process.argv[2])await fsp.writeFile(process.argv[2],JSON.stringify({jobs,size,connections,digest,results},null,2));
 }}finally{await f.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

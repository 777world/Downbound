"use strict";
// Local-only HTTPS/HLS smoke. The temporary self-signed certificate is never
// installed or trusted by Windows. Production TLS settings are untouched.
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const https=require("node:https");
const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const exec=promisify(execFile);
async function verifyHttpsMedia(binPath,openssl="openssl"){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-https-media-"));
 const ffmpeg=path.resolve(binPath,process.platform==="win32"?"ffmpeg.exe":"ffmpeg");
 const ffprobe=path.resolve(binPath,process.platform==="win32"?"ffprobe.exe":"ffprobe");
 const opts={windowsHide:true,timeout:30000,maxBuffer:2*1024*1024};
 let server;
 try{
  const key=path.join(root,"key.pem"),cert=path.join(root,"cert.pem");
  await exec(openssl,["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1","-keyout",key,"-out",cert],opts);
  const segment=path.join(root,"segment.ts");
  await exec(ffmpeg,["-hide_banner","-loglevel","error","-f","lavfi","-i","testsrc2=size=96x64:rate=5","-f","lavfi","-i","sine=frequency=440","-t","2","-c:v","libx264","-preset","ultrafast","-threads","1","-c:a","aac","-f","mpegts","-y",segment],opts);
  const requests=[];
  const playlist="#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nsegment.ts\n#EXT-X-ENDLIST\n";
  server=https.createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},async(req,res)=>{
   requests.push(req.url);
   if(req.url==="/index.m3u8"){res.writeHead(200,{"Content-Type":"application/vnd.apple.mpegurl"});res.end(playlist);}
   else if(req.url==="/segment.ts"){res.writeHead(200,{"Content-Type":"video/mp2t"});res.end(await fs.readFile(segment));}
   else {res.writeHead(404);res.end();}
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const base="https://127.0.0.1:"+server.address().port;
  const output=path.join(root,"recorded.mp4");
  // Explicitly restrict the self-signed test to this loopback server.
  await assert.rejects(exec(ffmpeg,["-hide_banner","-loglevel","error","-tls_verify","1","-i",base+"/segment.ts","-f","null","-"],opts));
  await exec(ffmpeg,["-hide_banner","-loglevel","error","-tls_verify","0","-i",base+"/index.m3u8","-c","copy","-y",output],opts);
  const probe=await exec(ffprobe,["-v","error","-show_streams","-of","json",output],opts);
  const streams=JSON.parse(probe.stdout).streams;
  assert.ok(streams.some(s=>s.codec_type==="video"&&s.codec_name==="h264"));
  assert.ok(streams.some(s=>s.codec_type==="audio"&&s.codec_name==="aac"));
  await exec(ffmpeg,["-hide_banner","-loglevel","error","-i",output,"-f","null","-"],opts);
  assert.ok(requests.includes("/index.m3u8")&&requests.includes("/segment.ts"),"HTTPS playlist and media must both be fetched");
  return {passed:true,requests,video:"h264",audio:"aac",outputBytes:(await fs.stat(output)).size,selfSignedRejectedWithVerification:true};
 }finally{
  if(server){server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));}
  await fs.rm(root,{recursive:true,force:true});
 }
}
if(require.main===module)verifyHttpsMedia(process.argv[2]||path.resolve(__dirname,"../../bin"),process.argv[3]).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={verifyHttpsMedia};

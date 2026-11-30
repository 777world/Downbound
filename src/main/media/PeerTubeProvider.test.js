"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const {EventEmitter}=require("node:events");
const {PeerTubeProvider,peerTubeIdentity}=require("./PeerTubeProvider");
const {MediaDetector}=require("./MediaDetector");
const {createHandlers}=require("../ipc-handlers");
const {validatePublicUrl,createPublicLookup}=require("../engine/public-transfer-policy");
const uuid="bf1f3fb5-b119-4f9f-9930-8e20e892b898",short="pAQiVCgv2CsLg79KKXUoMw";
const origin="https://video.example.com",page=origin+"/w/"+short;
const policy="peertube-public:video.example.com";
const direct=origin+"/download/web-videos/"+uuid+"-720.mp4";
const file={resolution:{id:720,label:"720p"},size:200000,fileDownloadUrl:direct,hasVideo:true,hasAudio:true};
const fixture={uuid,shortUUID:short,name:"Public video",description:"<p>Example</p>",duration:10,downloadEnabled:true,privacy:{id:1},isLive:false,
  tags:["open","video"],files:[file,{...file,fileDownloadUrl:"https://evil.example.com/download/web-videos/"+uuid+"-720.mp4"},
  {...file,fileDownloadUrl:direct+"?token=secret"},{...file,fileDownloadUrl:direct.replace("-720","-1080")},{...file,hasVideo:false}],
  streamingPlaylists:[{files:[{...file,fileDownloadUrl:origin+"/download/streaming-playlists/"+uuid+"-720.mp4"}]}]};
function response(data,statusCode=200,headers={}){
  const stream=Readable.from([Buffer.from(typeof data==="string"?data:JSON.stringify(data))]);
  Object.assign(stream,{statusCode,headers});return {response:stream};
}
test("PeerTube recognizes canonical video pages and scopes all transport to the exact HTTPS instance",()=>{
  assert.deepEqual(peerTubeIdentity(page),{origin,id:short,policy});
  assert.equal(peerTubeIdentity(origin+"/videos/watch/"+uuid).id,uuid);
  for(const url of ["http://video.example.com/w/"+short,"https://localhost/w/"+short,"https://127.0.0.1/w/"+short,
    "https://video.example.com:8443/w/"+short,"https://user@video.example.com/w/"+short,"https://example.local/w/"+short,origin+"/w/short"])
    assert.equal(peerTubeIdentity(url),null,url);
  assert.equal(validatePublicUrl(direct,policy),direct);
  for(const url of ["https://video.example.com.evil.org/clip.mp4","https://cdn.video.example.com/clip.mp4","http://video.example.com/clip.mp4","https://127.0.0.1/clip.mp4"])
    assert.throws(()=>validatePublicUrl(url,policy),/public/);
  assert.throws(()=>validatePublicUrl("https://127.0.0.1/file","peertube-public:127.0.0.1"),/public/);
});
test("PeerTube analysis uses the documented download URL, ignores cross-origin and tokenized files",async()=>{
  const provider=new PeerTubeProvider({requestImpl:async(url,options)=>{
    assert.equal(url,origin+"/api/v1/videos/"+short);
    assert.equal(options.networkPolicy,policy);
    assert.equal(options.sameOriginOnly,true);
    return response(fixture);
  }});
  const {result}=await provider.getFormats(page);
  assert.equal(result.title,"Public video");
  assert.equal(result.formats.length,1);
  assert.equal(result.formats[0].transfer.url,direct);
  assert.equal(result.formats[0].transfer.networkPolicy,policy);
  assert.equal(result.formats[0].hasAudio,true);
  assert.equal(result.directDownloadOnly,true);
});
test("PeerTube fails closed for disabled downloads, non-public videos, live videos and mismatched video IDs",async()=>{
  for(const [data,status,headers,expected] of [
    [{...fixture,downloadEnabled:false},200,{},/allow public/],
    [{...fixture,privacy:{id:2}},200,{},/allow public/],
    [{...fixture,isLive:true},200,{},/allow public/],
    [{...fixture,shortUUID:"different"},200,{},/different video/],
    [{...fixture,files:[]},200,{},/no supported/],
    [fixture,429,{},/429/],
    [fixture,200,{"content-length":"4000000"},/size limit/],
    ["x".repeat(3*1024*1024+1),200,{},/size limit/],
  ]){
    const provider=new PeerTubeProvider({requestImpl:async()=>response(data,status,headers)});
    await assert.rejects(provider.getFormats(page),expected);
  }
});
test("PeerTube direct selection keeps source URLs out of renderer analysis and retains the scoped policy",async()=>{
  const detector=new MediaDetector({wrapper:{}});
  detector.providers.byId.get("peertube").request=async()=>response(fixture);
  const info=await detector.getFormats(page);
  assert.equal(info.extractor,"PeerTube");
  assert.equal(JSON.stringify(info).includes(direct),false);
  const manager=new EventEmitter();manager.getAll=()=>[];
  let queued;manager.addDownload=async options=>{queued=options;return "id";};
  const handlers=createHandlers({services:{manager,settings:{},mediaDetector:detector,mediaTools:{}},desktop:null});
  const options={analysisId:info.analysisId,formatId:info.formats[0].formatId,queueId:"video-queue",url:"https://localhost/file"};
  assert.equal(await handlers["media:download"](options),"id");
  assert.equal(queued.url,direct);
  assert.equal(queued.networkPolicy,policy);
  assert.equal(queued.queueId,"video-queue");
  await assert.rejects(handlers["media:download"]({...options,segment:{start:0,end:2}}),/original public/);
  await assert.rejects(handlers["media:download"]({...options,formatId:"forged"}),/available/);
});

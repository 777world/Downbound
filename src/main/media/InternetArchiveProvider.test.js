"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { EventEmitter } = require("node:events");
const { InternetArchiveProvider, identifierFromUrl } = require("./InternetArchiveProvider");
const { MediaDetector } = require("./MediaDetector");
const { createHandlers } = require("../ipc-handlers");

const page = "https://archive.org/details/public-item";
const fixture = {
  metadata: { title:"Public &amp; verified", description:"<p>Example</p>", subject:["history","film"] },
  files:[
    {name:"folder/clip 720.mp4",height:"720",size:"1234",format:"MPEG4"},
    {name:"audio.mp3",size:"4321"},
    {name:"private.mp4",private:"true"},
    {name:"locked.mp4",drm:true},
    {name:"../escape.mp4"},
    {name:"folder\\escape.mp4"},
    {name:"not-media.exe"},
  ],
};
function response(data, statusCode=200, headers={}) {
  const stream = Readable.from([Buffer.from(typeof data === "string" ? data : JSON.stringify(data))]);
  Object.assign(stream,{statusCode,headers});
  return {response:stream};
}
test("archive provider recognizes exact public item pages only", () => {
  assert.equal(identifierFromUrl(page), "public-item");
  for(const url of ["http://archive.org/details/x", "https://archive.org.evil.test/details/x",
    "https://archive.org:8443/details/x", "https://archive.org/download/x/a.mp4",
    "https://archive.org/details/a%2Fb", "https://archive.org/details/%2e%2e",
    "https://user@archive.org/details/x"]) assert.equal(identifierFromUrl(url),null,url);
});

test("archive analysis keeps only public supported files and uses bounded public HTTPS transport", async () => {
  const provider = new InternetArchiveProvider({requestImpl:async (url, options) => {
    assert.equal(url,"https://archive.org/metadata/public-item");
    assert.equal(options.networkPolicy,"archive-public");
    assert.equal(options.sameOriginOnly,true);
    assert.equal(options.headers.Accept,"application/json");
    return response(fixture);
  }});
  const {result,tools} = await provider.getFormats(page);
  assert.equal(result.title,"Public & verified");
  assert.equal(result.formats.length,2);
  assert.equal(result.formats[0].transfer.url,"https://archive.org/download/public-item/folder/clip%20720.mp4");
  assert.equal(result.formats[0].filesize,1234);
  assert.equal(result.formats[0].audioUnknown,true);
  assert.equal(result.formats[1].group,"audio");
  assert.equal(result.directDownloadOnly,true);
  assert.deepEqual(tools,{ytdlp:false,ffmpeg:false});
});

test("archive provider fails closed on restricted, malformed, oversized and missing items", async () => {
  for(const [value,status,headers,expected] of [
    [{...fixture,metadata:{"access-restricted-item":"true"}},200,{},/restricted/],
    [{...fixture,is_dark:true},200,{},/restricted/],
    ["not JSON",200,{},/JSON/],
    [fixture,403,{},/403/],
    [fixture,429,{},/429/],
    [fixture,200,{"content-length":"4000000"},/size limit/],
    ["x".repeat(3*1024*1024+1),200,{},/size limit/],
    [{...fixture,files:[]},200,{},/no supported public/],
  ]) {
    const provider = new InternetArchiveProvider({requestImpl:async ()=>response(value,status,headers)});
    await assert.rejects(provider.getFormats(page),expected);
  }
});

test("archive selection queues only the server-derived file and preserves named queue policy", async () => {
  const detector = new MediaDetector({wrapper:{getFormats(){throw new Error("Unexpected extraction");}}});
  detector.providers.byId.get("internet-archive").request = async ()=>response(fixture);
  const info = await detector.getFormats(page);
  assert.equal(info.formats.length,2);
  assert.equal("transfer" in info.formats[0],false);
  assert.equal(info.extractor,"Internet Archive");
  const manager = new EventEmitter();
  manager.getAll = ()=>[];
  let queued;
  manager.addDownload=async options=>{queued=options;return "queued-id";};
  const handlers = createHandlers({services:{manager,settings:{},mediaDetector:detector,mediaTools:{}},desktop:null});
  const options={analysisId:info.analysisId,formatId:info.formats[0].formatId,queueId:"archive-queue",priority:"high",url:"https://127.0.0.1/secret",networkPolicy:undefined};
  assert.equal(await handlers["media:download"](options),"queued-id");
  assert.equal(queued.url,"https://archive.org/download/public-item/folder/clip%20720.mp4");
  assert.equal(queued.networkPolicy,"archive-public");
  assert.equal(queued.queueId,"archive-queue");
  assert.equal(queued.priority,"high");
  assert.equal(queued.filename,"clip 720.mp4");
  await assert.rejects(handlers["media:download"]({...options,segment:{start:0,end:2}}),/original public/);
  await assert.rejects(handlers["media:download"]({...options,subtitle:{languageId:"en"}}),/Subtitles/);
  await assert.rejects(handlers["media:download"]({...options,formatId:"forged"}),/available/);
});

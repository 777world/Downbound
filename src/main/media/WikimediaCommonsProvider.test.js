"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const {WikimediaCommonsProvider,originalUrl}=require("./WikimediaCommonsProvider");
const {MediaDetector}=require("./MediaDetector");
const {commonsFileTitle,classifyLink}=require("../../shared/link-intake.mjs");
const {validatePublicUrl}=require("../engine/public-transfer-policy");
const raw="https://commons.wikimedia.org/wiki/File:Example_video.webm";
const source="https://upload.wikimedia.org/wikipedia/commons/e/ec/Example_video.webm";
const page={ns:6,title:"File:Example video.webm",imagerepository:"local",imageinfo:[{url:source+"?utm_source=commons.wikimedia.org",mime:"video/webm",mediatype:"VIDEO",size:6000,width:853,height:480,duration:10,extmetadata:{LicenseShortName:{value:"CC BY 3.0"},Artist:{value:"<b>Example author</b>"},LicenseUrl:{value:"https://creativecommons.org/licenses/by/3.0"}}}]};
function response(p=page,status=200){
 const stream=Readable.from([Buffer.from(JSON.stringify({query:{pages:[p]}}))]);Object.assign(stream,{statusCode:status,headers:{}});return{response:stream};
}
test("Commons routes only original audio and video file pages, not arbitrary hosts or media directories",()=>{
 assert.equal(commonsFileTitle(raw),"File:Example video.webm");
 assert.equal(commonsFileTitle(raw.replace("File:","File%3A")),"File:Example video.webm");
 assert.equal(commonsFileTitle(raw.replace("Example_video","Example%7COther")) ,null);
 assert.throws(()=>validatePublicUrl("https://commons.wikimedia.org/wiki/File:Example.webm","commons-public"));
 assert.throws(()=>validatePublicUrl(source+"?token=x","commons-public"));
 assert.equal(classifyLink(raw).kind,"media");
 assert.equal(classifyLink(source).kind,"file");
 for(const url of [raw.replace("commons.wikimedia.org","evil.example"),raw.replace("https:","http:"),raw+"?token=secret",raw.replace(".webm",".jpg"),raw.replace("Example_video","%2Fsecret"),raw.replace("commons.wikimedia.org","user@commons.wikimedia.org")])assert.equal(commonsFileTitle(url),null);
 for(const url of [source.replace("upload.wikimedia.org","evil.example"),source.replace("Example_video","Another"),source.replace("/e/ec/","/f/ec/"),source.replace("/commons/","/commons/thumb/")])assert.throws(()=>originalUrl(url,page.title));
 assert.throws(()=>validatePublicUrl("https://localhost/x","commons-public"));
});
test("Commons provider uses official metadata and retains attribution but removes tracking query parameters",async()=>{
 const provider=new WikimediaCommonsProvider({requestImpl:async(url,opts)=>{
  assert.equal(new URL(url).origin,"https://commons.wikimedia.org");
  assert.equal(new URL(url).searchParams.get("titles"),page.title);
  assert.equal(opts.sameOriginOnly,true);assert.equal(opts.networkPolicy,"commons-public");
  return response();
 }});
 const {result}=await provider.getFormats(raw);
 assert.equal(result.formats[0].transfer.url,source);
 assert.equal(result.formats[0].transfer.networkPolicy,"commons-public");
 assert.match(result.description,/Example author/);assert.match(result.description,/CC BY 3.0/);
 assert.equal(result.directDownloadOnly,true);
});
test("Commons rejects missing files, mismatched title, unsupported MIME or missing license",async()=>{
 for(const changed of [{...page,missing:true},{...page,title:"File:Other.webm"},{...page,imagerepository:"shared"},{...page,imageinfo:[{...page.imageinfo[0],mime:"text/html"}]},{...page,imageinfo:[{...page.imageinfo[0],extmetadata:{}}]}]){
  const p=new WikimediaCommonsProvider({requestImpl:async()=>response(changed)});
  await assert.rejects(p.getFormats(raw));
 }
});
test("Commons routes direct plans through MediaDetector without exposing transfer URLs",async()=>{
 const detector=new MediaDetector({wrapper:{}});
 detector.providers.byId.get("wikimedia-commons").request=async()=>response();
 const analysis=await detector.getFormats(raw);
 assert.equal(analysis.extractor,"Wikimedia Commons");
 assert.equal(JSON.stringify(analysis.formats).includes(source),false);
 const selection=detector.selection({analysisId:analysis.analysisId,formatId:"commons-original"});
 assert.equal(selection.directTransfer.url,source);
 assert.equal(selection.directTransfer.networkPolicy,"commons-public");
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),WebSocket=require("ws");
const {vimeoOverlaySource}=require("../src/extension/site-downloads");
const {createServices}=require("../src/main/services");
const {CHROMIUM_ID}=require("../src/main/browser-integration/catalog");
const page="https://vimeo.com/12287016",embed="https://player.vimeo.com/video/12287016?h=abc123";
test("Vimeo overlay is scoped to an exact HTTPS document; never strips a privacy hash",()=>{
 for(const url of [page,embed,"https://vimeo.com/12287016/0123456789","https://vimeo.com/channels/staffpicks/12287016"])assert.equal(vimeoOverlaySource(url,url),url);
 for(const [url,source] of [[page,"https://vimeo.com/12287017"],[embed,page],[embed,embed.replace("abc123","other")],["https://vimeo.com.evil.test/12287016","https://vimeo.com.evil.test/12287016"],["https://vimeo.com/manage/videos/12287016","https://vimeo.com/manage/videos/12287016"],["http://vimeo.com/12287016","http://vimeo.com/12287016"]])assert.equal(vimeoOverlaySource(url,source),null);
});
test("Vimeo quick quality choice goes through the authenticated bridge, queues in background, rejects stale and live selections",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-vimeo-qa-"));
 let foregrounded=0;
 const services=await createServices({userDataPath:dir,downloadPath:dir,binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,startTransfers:false,onBrowserRequest:()=>foregrounded++});
 t.after(async()=>{await services.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:4})});
 if(!services.wsServer.status().port)await new Promise((r,j)=>{services.wsServer.server.once("listening",r);services.wsServer.server.once("error",j)});
 const client=new WebSocket("ws://127.0.0.1:"+services.wsServer.status().port);
 await new Promise((r,j)=>{client.once("open",r);client.once("error",j)});
 t.after(()=>client.terminate());
 const send=payload=>new Promise((resolve,reject)=>{const receive=raw=>{const x=JSON.parse(raw);if(x.type==="theme")return;clearTimeout(timer);client.off("message",receive);resolve(x)};const timer=setTimeout(()=>{client.off("message",receive);reject(Error("Bridge timeout"))},8000);client.on("message",receive);client.send(JSON.stringify(payload))});
 await send({type:"authenticate",token:services.identity.clientTokens.chrome});await send({type:"hello",browserId:"chrome",extensionId:CHROMIUM_ID});
 let live=false;
 services.mediaDetector.ytdlp.getFormats=async url=>({url,title:"Vimeo QA fixture",extractor:"Vimeo",duration:10,live,formats:[
 {formatId:"360",group:"video",height:360,width:640,quality:"360p",ext:"mp4",hasVideo:true,hasAudio:true},
 {formatId:"720",group:"video",height:720,width:1280,quality:"720p",ext:"mp4",hasVideo:true,hasAudio:true},
 {formatId:"audio",group:"audio",ext:"m4a",hasVideo:false,hasAudio:true}
 ]});
 services.mediaDetector.ytdlp.availability=async()=>({ffmpeg:true,ytdlp:true});
 for(const url of [page,embed]){
 const base={type:"download",kind:"media",url,page:url};
 const list=await send({...base,overlayFormats:true});assert.equal(list.success,true,list.error);assert.deepEqual(list.formats.map(f=>f.height),[720,360]);
 const wrong=await send({...base,page:"https://vimeo.com/12287017",overlayAnalysisId:list.analysisId,overlayFormatId:"360"});assert.equal(wrong.success,false);
 const selected=await send({...base,overlayAnalysisId:list.analysisId,overlayFormatId:"360"});assert.equal(selected.success,true,selected.error);assert.ok(selected.id);assert.equal(services.manager.requireItem(selected.id).url,url);
 }
 live=true;
 const blocked=await send({type:"download",kind:"media",url:page,page,overlayFormats:true});assert.equal(blocked.success,false);assert.match(blocked.error,/recording duration/);
 assert.equal(foregrounded,0);assert.equal(services.pendingBrowserRequests.length,0);
});

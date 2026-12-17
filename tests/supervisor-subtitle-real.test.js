"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs/promises"),{execFileSync}=require("node:child_process");
const {temporary,waitFor}=require("./helpers"),{mediaFixture}=require("./media-fixture"),{createServices}=require("../src/main/services"),{createMediaAnalysis}=require("../src/main/supervisor/media-analysis"),{createDesktopMedia}=require("../src/main/supervisor/desktop-media"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
test("real standalone SRT and full-video companion VTT via supervisor and existing manager",{timeout:45000},async t=>{
 const f=await mediaFixture(t);if(!f)return;
 const root=await temporary(t,"db-subtitle-real-"),url="https://www.youtube.com/watch?v=abcdefghijk",local=f.server.url+"/adaptive.mpd";
 const services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false});
 const wrapper=services.mediaDetector.ytdlp;
 wrapper.getFormats=async(input,opts)=>{assert.equal(input,url);return{...await f.wrapper.getFormats(local,opts),duration:3,subtitles:[{id:"manual:en",language:"en",name:"English",automatic:false,formats:["vtt"],sources:{vtt:f.server.url+"/subtitles.en.vtt"}}]};};
 wrapper.download=options=>{assert.equal(options.url,url);return f.wrapper.download({...options,url:local});};
 const admissions=[],add=services.manager.addMedia.bind(services.manager);
 services.manager.addMedia=async input=>{const id=await add(input);admissions.push(id);return id;};
 const owner=createMediaAnalysis(services.mediaDetector,{manager:services.manager,loadPoster:async()=>null});
 let seq=0,lost=false,queries=0;
 const send=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args}),r=parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);if(op==="media.subtitle-download"&&!lost){lost=true;throw Error("lost ack");}if(op==="media.download-status")queries++;return r;};
 try{
 const {epoch}=await send("media.info"),desktop=createDesktopMedia({epoch,request:send}),analysis=await desktop.analyze(url,"real");
 assert.equal(analysis.ok,true);assert.equal(analysis.value.subtitles.length,1);assert.ok(!JSON.stringify(analysis.value).includes(f.server.url));
 const opts={analysisId:analysis.value.analysisId,queueId:"default"};
 const standalone=await desktop.downloadSubtitle({...opts,languageId:"manual:en",format:"srt"});
 const video=await desktop.download({...opts,formatId:"v1",audioFormatId:"a1",subtitle:{languageId:"manual:en",format:"vtt",allowWithoutCaptions:false}});
 assert.equal(admissions.length,3);assert.equal(admissions[0],standalone);assert.equal(admissions[1],video);assert.ok(lost&&queries>0);
 const rows=[];
 for(const id of admissions){
  await waitFor(()=>["completed","failed"].includes(services.manager.requireItem(id).status),25000,"media completed");
  const item=services.manager.requireItem(id);assert.equal(item.status,"completed",JSON.stringify({status:item.status,error:item.error}));
  assert.equal((await desktop.progress(id)).status,"completed");rows.push(item);
 }
 const srt=await fs.readFile(rows[0].filePath,"utf8"),vtt=await fs.readFile(rows[2].filePath,"utf8");
 assert.match(srt,/00:00:00,000 --> 00:00:01,500/);assert.match(srt,/Downbound caption integration/);assert.match(vtt,/WEBVTT/);assert.match(vtt,/Real subtitle bytes/);
 const probe=JSON.parse(execFileSync(path.resolve("bin/ffprobe.exe"),["-v","error","-show_streams","-of","json",rows[1].filePath],{encoding:"utf8",windowsHide:true}));assert.ok(probe.streams.some(s=>s.codec_type==="video"));assert.ok(probe.streams.some(s=>s.codec_type==="audio"));
 t.diagnostic(JSON.stringify({admissions:admissions.length,srtBytes:Buffer.byteLength(srt),vttBytes:Buffer.byteLength(vtt),videoBytes:(await fs.stat(rows[1].filePath)).size,receiptQueries:queries}));
 }finally{await owner.close();await services.close();}
});
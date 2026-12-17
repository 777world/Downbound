"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers"),{startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{createNativeVault}=require("../src/main/supervisor/native-vault"),{createCompatibilityClient,channels}=require("../src/main/supervisor/compatibility"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime"),{createSupervisorHandlers}=require("../src/main/supervisor/desktop-ipc"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
const helper=path.resolve("bin/Downbound.Supervisor.exe");
test("original media and MEGA handlers through background protocol, protected keys and original full history",{skip:process.platform!=="win32",timeout:40000},async t=>{
 const root=await temporary(t),f=await fixtureServer(t,{size:1024*1024}),opts={profile:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false,compatibility:true,safeStorage:createNativeVault(helper,root)};
 let owner,desktop,seq=0,frames=0;
 const request=async(op,args={})=>{frames++;const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.runtime.handle(req)},req);};
 const key="TestOnlyKey0-NotARealMegaKey_abcdefghijklmn";
 try{
  owner=await startIsolatedOwner(opts);await owner.services.settings.set("autoStartDownloads",false);
  desktop=await createDesktopRuntime({request,compatibility:true,heartbeatMs:0});
  const h=createSupervisorHandlers({runtime:desktop,bootstrap:()=>({settings:{}})});
  const posts=[
   ["https://www.tiktok.com/@creator/video/7371234567890123456","https://v16.tiktokcdn-us.com/video.mp4?token=fixture"],
   ["https://www.instagram.com/reel/ABC123/","https://scontent.cdninstagram.com/video.mp4?token=fixture"],
   ["https://www.facebook.com/watch/?v=123456789012345","https://video.xx.fbcdn.net/video.mp4?token=fixture"]
  ];
  for(const [postUrl,streamUrl] of posts){
   const captureId=randomUUID();
   owner.services.mediaDetector.capture({captureBinding:"social-playback-v1",captureId,postUrl,streamUrl,thumbnailUrl:streamUrl.replace("video.mp4","poster.jpg"),mimeType:"video/mp4",sourceType:"progressive",title:"Fixture post",width:1280,height:720,active:true,source:"chrome"});
   const info=await h["media:get-formats"](postUrl,randomUUID());assert.equal(info.ok,true,postUrl);assert.ok(info.value.formats.length);
   const id=await h["media:download-thumbnail"]({analysisId:info.value.analysisId,thumbnailId:info.value.thumbnails[0].id});
   assert.equal(owner.services.manager.requireItem(id).status,"paused");
  }
  const id=await h["download:add"]({url:"https://mega.nz/file/vjRhRRxR#"+key,startImmediately:false});
  const item=owner.services.manager.requireItem(id);assert.equal(item.url,"https://mega.nz/file/vjRhRRxR");
  assert.equal(owner.services.manager.megaSourceUrl(item),"https://mega.nz/file/vjRhRRxR#"+key);
  const sealed=await fs.readFile(path.join(opts.profile,"mega-key-vault",id+".sealed"));assert.equal(sealed.includes(key),false);
  assert.equal((await h["download:get-all"]()).find(x=>x.id===id).url,item.url);
  assert.equal(JSON.stringify(await h["app:bootstrap"]()).includes(key),false);
  const file=await h["download:add"]({url:f.url+"/file.bin",filename:"compat.bin",startImmediately:true});
  await waitFor(()=>owner.services.manager.requireItem(file).status==="completed",10000);
  assert.equal(checksum(await fs.readFile(owner.services.manager.requireItem(file).filePath)),checksum(f.state.data));
  await desktop.close();desktop=null;await owner.close();owner=null;owner=await startIsolatedOwner(opts);
  assert.equal(owner.services.manager.megaSourceUrl(owner.services.manager.requireItem(id)),"https://mega.nz/file/vjRhRRxR#"+key);
  const client=createCompatibilityClient(request);assert.equal(JSON.stringify(await client.invoke("download:get-all")).includes(key),false);
  assert.throws(()=>parseRequest({v:1,id:1,op:"compat.begin",args:{id:randomUUID(),channel:"app:quit",bytes:2}}),{code:"INVALID_REQUEST"});
  const read=require("../src/main/supervisor/read-model").createReadModel(owner.services.manager);
  assert.throws(()=>read({v:1,id:1,op:"compat.begin",args:{id:randomUUID(),channel:"download:get-all",bytes:2}}),{code:"NOT_FOUND"});
  read.close?.();
  t.diagnostic(JSON.stringify({socialCaptures:posts.length,megaProtected:true,restartRestored:true,bytes:f.state.data.length,frames,compatibilityChannels:Object.keys(channels).length}));
 }finally{await desktop?.close();await owner?.close();}
});
test("native vault authenticates every chunk and rejects cross-profile reuse or reordered chunks",{skip:process.platform!=="win32"},async t=>{
 const root=await temporary(t),vault=createNativeVault(helper,root),plain="fixture ".repeat(1800),sealed=await vault.encryptStringAsync(plain);
 assert.equal((await vault.decryptStringAsync(sealed)).result,plain);assert.equal(sealed.includes(plain),false);
 await assert.rejects(createNativeVault(helper,root+"-other").decryptStringAsync(sealed));
 const record=JSON.parse(sealed.subarray(4));record.chunks.reverse();await assert.rejects(vault.decryptStringAsync(Buffer.concat([Buffer.from("DBV1"),Buffer.from(JSON.stringify(record))])));
});
"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID,createHash}=require("node:crypto");
const {createTorrentControl}=require("../src/main/supervisor/torrent-control"),{createDesktopTorrentAdmission}=require("../src/main/supervisor/desktop-torrent-admission"),{parseMetadata}=require("../src/main/supervisor/torrent-admission"),w=require("../src/main/supervisor/torrent-admission-wire"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol");
async function metadata(files=[["a.bin"],["b.bin"]]){
 const {default:bencode}=await import("bencode");
 return Buffer.from(bencode.encode({info:{name:"fixture","piece length":16384,pieces:Buffer.alloc(files.length*20),files:files.map(path=>({length:16384,path}))}}));
}
function setup(){
 const items=new Map(),admitted=[];
 const manager={items,async addTorrent(input){admitted.push(input);const id=randomUUID();items.set(id,{id,kind:"torrent",infoHash:input.infoHash});return id;}};
 const owner=createTorrentControl(manager,{enableAdmission:true});let seq=0;
 const request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:owner.handle(req)},req);};
 return {owner,request,admitted,manager};
}
test("validate raw path components before normalization, reject traversal and Windows aliases",async()=>{
 for(const files of [[["..","evil.bin"]],[["C:","a.bin"]],[["CON.txt"]],[["a.bin"],["A.BIN"]],[["a"],["a","b"]],[["a."],["b"]],[[".downbound-torrent-ready.json"]]])await assert.rejects(parseMetadata(await metadata(files)),/path|metadata/i);
 const p=await parseMetadata(await metadata());assert.equal(p.metadata.total,2);assert.equal(p.files[0].path,"fixture/a.bin");
});
test("staged upload rejects gaps, altered replay, wrong hashes and unapproved paths",async()=>{
 const x=setup(),bytes=await metadata(),{epoch}=await x.request("torrent.info"),job={epoch,jobId:randomUUID()},sha256=createHash("sha256").update(bytes).digest("hex");
 try{
 await x.request("torrent.admission-open",{...job,size:bytes.length,sha256});
 await assert.rejects(x.request("torrent.admission-chunk",{...job,offset:1,data:bytes.toString("base64")}),{code:"INVALID_REQUEST"});
 await x.request("torrent.admission-chunk",{...job,offset:0,data:bytes.toString("base64")});
 assert.equal((await x.request("torrent.admission-chunk",{...job,offset:0,data:bytes.toString("base64")})).next,bytes.length);
 await assert.rejects(x.request("torrent.admission-chunk",{...job,offset:0,data:"YQ=="}),{code:"INVALID_REQUEST"});
 await x.request("torrent.admission-seal",job);
 let r;for(let n=0;n<100;n++){r=await x.request("torrent.admission-seal",job);if(r.state!=="pending")break;await new Promise(r=>setTimeout(r,10));}assert.equal(r.state,"ready");
 const args={...job,commandId:randomUUID(),selection:w.encodeSelection(2,[2],{2:2}),startImmediately:false,prioritizeFirstLast:true,torrentOrder:"sequential",seedMinutes:0,destinationId:randomUUID()};
 await assert.rejects(x.request("torrent.admission-add",args),{code:"NOT_FOUND"});
 await assert.rejects(x.request("torrent.admission-add",{...args,destinationId:null,savePath:"C:\\private"}),{code:"INVALID_REQUEST"});
 await assert.rejects(x.request("torrent.admission-add",{...args,destinationId:null,selection:"AA=="}),{code:"INVALID_REQUEST"});
 assert.equal(x.admitted.length,0);
 const destinationId=x.owner.approveDestination("C:\\approved");
 const applied={...args,destinationId};await x.request("torrent.admission-add",applied);await new Promise(setImmediate);
 const receipt=await x.request("torrent.admission-status",{...job,commandId:args.commandId});assert.equal(receipt.state,"applied");assert.equal(x.admitted[0].savePath,"C:\\approved");assert.deepEqual(x.admitted[0].selectedFiles,[2]);assert.deepEqual(x.admitted[0].torrentPriorities,{2:2});
 assert.deepEqual(await x.request("torrent.admission-add",applied),receipt);assert.equal(x.admitted.length,1);
 await assert.rejects(x.request("torrent.admission-add",{...applied,seedMinutes:5}),{code:"INVALID_REQUEST"});
 const wrong={epoch,jobId:randomUUID()};await x.request("torrent.admission-open",{...wrong,size:bytes.length,sha256:"0".repeat(64)});await x.request("torrent.admission-chunk",{...wrong,offset:0,data:bytes.toString("base64")});await assert.rejects(x.request("torrent.admission-seal",wrong),{code:"INVALID_REQUEST"});await x.request("torrent.admission-release",wrong);
 }finally{await x.owner.close();}
});
test("desktop paginates metadata and recovers a lost add acknowledgement without duplicate admission",async()=>{
 const x=setup(),bytes=await metadata(Array.from({length:2000},(_,i)=>["file-"+i+".bin"]));let lost=false,pages=0,chunks=0;
 try{
 const {epoch}=await x.request("torrent.info"),desktop=createDesktopTorrentAdmission({epoch,readApprovedMetadata:async source=>{assert.equal(source,"approved.torrent");return bytes;},request:async(op,args)=>{const r=await x.request(op,args);if(op==="torrent.admission-page")pages++;if(op==="torrent.admission-chunk")chunks++;if(op==="torrent.admission-add"&&!lost){lost=true;throw Error("lost ack");}return r;}});
 const info=await desktop.inspect({torrent:"approved.torrent"});assert.equal(info.files.length,2000);assert.ok(pages>1&&chunks>1);assert.ok(!JSON.stringify(info).includes("torrentFileBase64"));
 const input={torrent:"approved.torrent",infoHash:info.infoHash,selectedFiles:[1,2000],torrentPriorities:{2000:2},startImmediately:false,prioritizeFirstLast:false,torrentOrder:"rarest",seedMinutes:0};
 await assert.rejects(desktop.add({...input,torrent:"other.torrent"}));await assert.rejects(desktop.add({...input,savePath:"C:\\unapproved"}));
 const id=await desktop.add(input);assert.ok(id&&lost);assert.equal(x.admitted.length,1);assert.deepEqual(x.admitted[0].selectedFiles,[1,2000]);assert.deepEqual(x.admitted[0].torrentPriorities,{2000:2});

 }finally{await x.owner.close();}
});

test("selection packs the maximum supported manifest within the control frame",()=>{
 const indices=Array.from({length:w.MAX_FILES},(_,i)=>i+1),priorities={1:2,[w.MAX_FILES]:1};
 const value=w.encodeSelection(w.MAX_FILES,indices,priorities);assert.equal(Buffer.from(value,"base64").length,2048);
 const decoded=w.decodeSelection(w.MAX_FILES,value);assert.deepEqual(decoded.selectedFiles,indices);assert.deepEqual(decoded.torrentPriorities,priorities);
 assert.throws(()=>w.encodeSelection(2,[1,1]));assert.equal(w.decodeSelection(1,"/w=="),null);
 const args={epoch:randomUUID(),jobId:randomUUID(),commandId:randomUUID(),selection:value,startImmediately:true,prioritizeFirstLast:false,torrentOrder:"rarest",seedMinutes:0,destinationId:null};
 assert.ok(parseRequest({v:1,id:1,op:"torrent.admission-add",args}));
});
test("admission is opt-in, expires abandoned uploads and rejects malformed piece hashes",async()=>{
 const {default:bencode}=await import("bencode"),bad=Buffer.from(bencode.encode({info:{name:"bad","piece length":16384,pieces:Buffer.alloc(19),length:16384}}));
 await assert.rejects(parseMetadata(bad));
 const manager={items:new Map()};let now=0;
 const disabled=createTorrentControl(manager),enabled=createTorrentControl(manager,{enableAdmission:true,now:()=>now});
 const args={epoch:enabled.handle({op:"torrent.info",args:{}}).epoch,jobId:randomUUID(),size:1,sha256:"0".repeat(64)};
 try{
 assert.throws(()=>disabled.handle({op:"torrent.admission-open",args:{...args,epoch:disabled.handle({op:"torrent.info",args:{}}).epoch}}),{code:"NOT_FOUND"});
 enabled.handle({op:"torrent.admission-open",args});
 now=600001;
 assert.throws(()=>enabled.handle({op:"torrent.admission-chunk",args:{epoch:args.epoch,jobId:args.jobId,offset:0,data:"YQ=="}}),{code:"NOT_FOUND"});
 }finally{await disabled.close();await enabled.close();}
});

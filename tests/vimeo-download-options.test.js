"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {vimeoPageId,vimeoDownloadLink,visibleVimeoOptions}=require("../src/extension/site-downloads");
const page="https://vimeo.com/12287016";
const link="https://player.vimeo.com/progressive_redirect/download/12287016/container/example/file.mp4?expires="+(Math.floor(Date.now()/1000)+600)+"&signature=fixture";
test("Vimeo official file links require exact page identity, valid HTTPS and a current expiry",()=>{
 assert.equal(vimeoPageId(page),"12287016");
 assert.equal(vimeoDownloadLink(link,page),link);
 for(const bad of [link.replace("12287016","12287017"),link.replace("player.vimeo.com","player.vimeo.com.evil.test"),link.replace("/download/","/playback/"),link.replace("https:","http:"),link.replace("player.vimeo.com","user@player.vimeo.com"),link.replace("player.vimeo.com","player.vimeo.com:8443"),link.replace(/expires=\d+/,"expires=1"),link.replace("&signature=fixture","")])assert.equal(vimeoDownloadLink(bad,page),null);
 assert.equal(vimeoDownloadLink(link,"https://evil.test/12287016"),null);
 assert.equal(vimeoPageId("https://vimeo.com/channels/12287016"),null);
 const unlisted="https://vimeo.com/12287016/0123456789";
 assert.equal(vimeoPageId(unlisted),"12287016");
 assert.equal(vimeoDownloadLink(link,unlisted),link);
 assert.equal(vimeoDownloadLink(link,"https://vimeo.com/12287017/0123456789"),null);
 assert.equal(vimeoPageId("https://vimeo.com/12287016/settings"),null);
 assert.equal(vimeoPageId("https://vimeo.com/12287016/0123456789/extra"),null);
});
test("Vimeo menu only exposes visible, currently offered and post-matching links",()=>{
 const node=(href,hidden=false)=>({href,isConnected:true,closest:()=>hidden?{}:null,getBoundingClientRect:()=>({width:40,height:40}),parentElement:{innerText:"240p 44.63MB"},getAttribute:()=>null});
 const good=node(link),hidden=node(link.replace("file.mp4","hidden.mp4"),true),wrong=node(link.replace("12287016","12287017")),duplicate=node(link);
 const dialog={...node(""),querySelectorAll:()=>[good,hidden,wrong,duplicate]};
 const doc={defaultView:{getComputedStyle:()=>({display:"block",visibility:"visible",opacity:"1"})},querySelectorAll:()=>[dialog]};
 assert.deepEqual(visibleVimeoOptions(doc,page),[{url:link,label:"240p 44.63MB"}]);
 dialog.closest=()=>({});
 assert.deepEqual(visibleVimeoOptions(doc,page),[]);
});

test("Vimeo explicit channel, group, showcase and owner video routes bind the same offered video",()=>{
 for(const route of ["/channels/staffpicks/12287016","/groups/film/videos/12287016","/showcase/987/video/12287016","/manage/videos/12287016"]){assert.equal(vimeoPageId("https://vimeo.com"+route),"12287016");assert.equal(vimeoDownloadLink(link,"https://vimeo.com"+route),link);}
 for(const route of ["/channels/12287016","/showcase/12287016","/manage/videos/12287016/privacy","/groups/film/videos/12287017"])assert.equal(vimeoDownloadLink(link,"https://vimeo.com"+route),null);
 for(const suffix of ["&expires=1","&signature=other"])assert.equal(vimeoDownloadLink(link+suffix,page),null);
});

test("original media containers and visible owner menu links are recognized without admitting hidden links",()=>{
 const original=link.replace("file.mp4","original.mxf"), wrong=link.replace("file.mp4","program.exe");
 const make=(href,visible=true)=>({href,isConnected:true,closest:()=>null,checkVisibility:()=>visible,getBoundingClientRect:()=>({width:40,height:40}),parentElement:{innerText:"Original"},getAttribute:()=>null});
 const menu={...make(""),querySelectorAll:()=>[make(original),make(link,false),make(wrong)]};
 const doc={defaultView:{getComputedStyle:()=>({display:"block",visibility:"visible",opacity:"1"})},querySelectorAll:selector=>{assert.match(selector,/role="menu"/);assert.match(selector,/dialog\[open\]/);return [menu]}};
 assert.equal(vimeoDownloadLink(wrong,page),null);
 assert.deepEqual(visibleVimeoOptions(doc,"https://vimeo.com/manage/videos/12287016"),[{url:original,label:"Original"}]);
});

test("Vimeo selection is revalidated after asynchronous menu refresh against the exact original non-private tab",async()=>{
 const {verifyVimeoSelection}=require("../src/extension/site-downloads");
 const original={id:7,url:page,incognito:false};
 const offered={items:[{url:link}]};
 const mock=(states,result=offered)=>({get:async()=>states.shift(),sendMessage:async(id,message,options)=>{assert.equal(id,7);assert.equal(message.type,"downbound:vimeo-options");assert.equal(options.frameId,0);return result}});
 assert.equal(await verifyVimeoSelection(mock([original,original]),original,link),link);
 for(const latest of [{...original,url:page+"?changed=1"},{...original,incognito:true},{...original,id:8},null]){
  assert.equal(await verifyVimeoSelection(mock([original,latest]),original,link),null);
 }
 assert.equal(await verifyVimeoSelection(mock([original,original],{items:[]}),original,link),null);
 assert.equal(await verifyVimeoSelection(mock([original,original]),original,link.replace(/expires=\d+/,"expires=1")),null);
 assert.equal(await verifyVimeoSelection(mock([original,original]),{...original,incognito:true},link),null);
});

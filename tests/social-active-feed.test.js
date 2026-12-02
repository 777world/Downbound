"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const links=require("../src/extension/social-links");
const viewport={width:1200,height:900};
function videoFixture({site="tiktok",id="7653601301460159764",tag="new_NEW_TT_Multimedia_1_active",paused=false,opacity="0",top=20,left=200,width=500,height=800,wrapperHeight=height,wrapperOpacity="1",pageUrl}={}){
 const page=pageUrl||(site==="tiktok"?"https://www.tiktok.com/foryou":site==="instagram"?"https://www.instagram.com/reels/":"https://www.facebook.com/reels/");
 const root={style:{display:"block",visibility:"visible",opacity:"1"},parentElement:null};
 const wrapper={id:"xgwrapper-0-"+id,style:{display:"block",visibility:"visible",opacity:wrapperOpacity},parentElement:root,
  getAttribute(name){return name==="tt-tag"?tag:null},
  getBoundingClientRect(){return{left,top,right:left+width,bottom:top+wrapperHeight,width,height:wrapperHeight}},
  querySelectorAll(selector){return selector==="video"?[v]:[]}};
 const v={isConnected:true,ended:false,readyState:4,paused,currentSrc:"blob:https://www.tiktok.com/"+id,src:"",style:{display:"block",visibility:"visible",opacity},parentElement:wrapper,
  closest(selector){return selector.includes("xgwrapper")||selector.includes("xgplayer-container")?wrapper:null},
  getBoundingClientRect(){return{left,top,right:left+width,bottom:top+height,width,height}}};
 return{page,video:v,wrapper};
}
test("TikTok active transparent video is selected from its visible wrapper, not its paused visible backup",()=>{
 const active=videoFixture({id:"7689979977240022292",tag:"new_NEW_TT_Multimedia_1_active",paused:false,opacity:"0",top:16,wrapperHeight:0});
 const backup=videoFixture({id:"7653601301460159764",tag:"new_NEW_TT_Multimedia_2_backup",paused:true,opacity:"1",top:884});
 assert.equal(links.socialPlayerVisibleArea(active.video,active.page,viewport),500*800);
 assert.equal(links.activeSocialFeedVideo([active.video,backup.video],active.page,viewport),active.video);
 assert.equal(links.tiktokFeedPlayerId(active.video,active.page),"7689979977240022292");
});
test("TikTok explicit active player tag wins when multiple videos are playing",()=>{
 const active=videoFixture({id:"7689979977240022292",tag:"new_NEW_TT_Multimedia_1_active_hitPreload",paused:false,opacity:"0",width:420,height:680});
 const other=videoFixture({id:"7653601301460159764",tag:"new_NEW_TT_Multimedia_2_backup",paused:false,opacity:"1",width:600,height:800});
 assert.equal(links.activeSocialFeedVideo([other.video,active.video],active.page,viewport),active.video);
});
test("TikTok falls back only to a clearly dominant player and rejects ambiguous peers",()=>{
 const large=videoFixture({id:"7689979977240022292",tag:"player",paused:false,width:600,height:800});
 const small=videoFixture({id:"7653601301460159764",tag:"backup",paused:false,width:300,height:250,top:20});
 assert.equal(links.activeSocialFeedVideo([small.video,large.video],large.page,viewport),large.video);
 const equal=videoFixture({id:"7687164616815709470",tag:"player",paused:false,width:600,height:800});
 assert.equal(links.activeSocialFeedVideo([large.video,equal.video],large.page,viewport),null);
});
test("TikTok paused feed selection requires one active wrapper; hidden wrappers never qualify",()=>{
 const active=videoFixture({tag:"player_active",paused:true,opacity:"0"});
 const backup=videoFixture({id:"7653601301460159764",tag:"player_backup",paused:true,opacity:"1",top:884});
 assert.equal(links.activeSocialFeedVideo([active.video,backup.video],active.page,viewport),null);
 assert.equal(links.activeSocialFeedVideo([active.video,backup.video],active.page,{...viewport,allowPaused:true}),active.video);
 active.wrapper.style.opacity="0";
 assert.equal(links.activeSocialFeedVideo([active.video],active.page,{...viewport,allowPaused:true}),null);
});
test("unbound TikTok video may show manual-paste UI but never gains post identity",()=>{
 const item=videoFixture({id:"7653601301460159764"});
 item.video.closest=()=>null;
 assert.equal(links.socialPlayerVisibleArea(item.video,item.page,viewport),500*800);
 assert.equal(links.activeSocialFeedVideo([item.video],item.page,viewport),item.video);
 assert.equal(links.tiktokFeedPlayerId(item.video,item.page),null);
 assert.equal(links.postForMediaElement(item.video,item.page),null);
});
test("Instagram and Facebook select a unique or clearly dominant playing feed video",()=>{
 for(const site of ["instagram","facebook"]){
  const dominant=videoFixture({site,id:"post-a",paused:false,opacity:"1",width:700,height:800});
  const neighbour=videoFixture({site,id:"post-b",paused:false,opacity:"1",width:280,height:250,left:900});
  assert.equal(links.activeSocialFeedVideo([neighbour.video,dominant.video],dominant.page,viewport),dominant.video);
  const equal=videoFixture({site,id:"post-c",paused:false,opacity:"1",width:700,height:800,left:0});
  assert.equal(links.activeSocialFeedVideo([dominant.video,equal.video],dominant.page,viewport),null);
  assert.equal(links.activeSocialFeedVideo([dominant.video],dominant.page,viewport),dominant.video);
 }
});
test("a paused Instagram preview is not treated as active playback",()=>{
 const paused=videoFixture({site:"instagram",paused:true,opacity:"1"});
 assert.equal(links.activeSocialFeedVideo([paused.video],paused.page,viewport),null);
 assert.equal(links.activeSocialFeedVideo([paused.video],paused.page,{...viewport,allowPaused:true}),paused.video);
});

test("a direct Instagram reel route selects its dominant paused reel over the previous preloaded video",()=>{
 const pageUrl="https://www.instagram.com/reel/DfXLmo5zg-5/";
 const previous=videoFixture({site:"instagram",pageUrl,paused:true,opacity:"1",width:452,height:806,top:-707});
 const selected=videoFixture({site:"instagram",pageUrl,paused:true,opacity:"1",width:452,height:806,top:133});
 assert.equal(links.activeSocialFeedVideo([previous.video,selected.video],pageUrl,{...viewport,allowPaused:true}),selected.video);
 const equal=videoFixture({site:"instagram",pageUrl,paused:true,opacity:"1",width:452,height:806,top:133});
 assert.equal(links.activeSocialFeedVideo([selected.video,equal.video],pageUrl,{...viewport,allowPaused:true}),null);
});

test("Facebook worker-owned MediaSourceHandle is a player identity, never a source URL",()=>{
 const url="https://www.facebook.com/reel/2202394560311119/";
 const item=videoFixture({site:"facebook",pageUrl:url,paused:false,opacity:"1"});
 const v=item.video;v.currentSrc="";v.src="";
 const handle={[Symbol.toStringTag]:"MediaSourceHandle"};v.srcObject=handle;
 v.ownerDocument={querySelectorAll:()=>[v]};
 assert.equal(links.socialPlayerSourceIdentity(v,url),handle);
 assert.equal(links.activeSocialFeedVideo([v],url,viewport),v);
 assert.equal(links.postForMediaElement(v,url),"https://www.facebook.com/watch/?v=2202394560311119");
 assert.equal(links.socialPlayerSourceIdentity(v,"https://www.instagram.com/reels/"),null);
 v.mediaKeys={};assert.equal(links.activeSocialFeedVideo([v],url,viewport),null);delete v.mediaKeys;
 v.srcObject={[Symbol.toStringTag]:"MediaStream"};assert.equal(links.activeSocialFeedVideo([v],url,viewport),null);
 v.srcObject=handle;assert.equal(links.activeSocialFeedVideo([v],"https://www.facebook.com/reels/",viewport),null);
});


test("Facebook exact paused worker player remains selected when a small neighbour is playing",()=>{
 const url="https://www.facebook.com/reel/2202394560311119/";
 const a=videoFixture({site:"facebook",pageUrl:url,paused:true,opacity:"1",width:500,height:800});
 const b=videoFixture({site:"facebook",pageUrl:url,paused:false,opacity:"1",width:120,height:100,left:1000});
 a.video.currentSrc="";a.video.src="";a.video.srcObject={[Symbol.toStringTag]:"MediaSourceHandle"};
 // Explicit card identity on the neighbour prevents a stale route match.
 b.video.closest=selector=>selector==="a[href]"?{href:"https://www.facebook.com/reel/1234567890/"}:null;
 const doc={querySelectorAll:()=>[a.video,b.video],defaultView:{innerWidth:1200,innerHeight:900}};
 a.video.ownerDocument=b.video.ownerDocument=doc;
 assert.equal(links.postForMediaElement(a.video,url),"https://www.facebook.com/watch/?v=2202394560311119");
 assert.equal(links.activeSocialFeedVideo([b.video,a.video],url,{...viewport,allowPaused:true}),a.video);
 a.video.mediaKeys={};assert.equal(links.activeSocialFeedVideo([b.video,a.video],url,{...viewport,allowPaused:true}),null);
});

test("Facebook exact route permits a unique paused opaque player but not an ambiguous pair",()=>{
 const url="https://www.facebook.com/reel/2202394560311119/";
 const a=videoFixture({site:"facebook",pageUrl:url,paused:true,opacity:"1"});
 const b=videoFixture({site:"facebook",pageUrl:url,paused:true,opacity:"1"});
 for(const item of [a,b]){item.video.currentSrc="";item.video.src="";item.video.srcObject={[Symbol.toStringTag]:"MediaSourceHandle"};}
 a.video.ownerDocument={querySelectorAll:()=>[a.video],defaultView:{innerWidth:1200,innerHeight:900}};
 assert.equal(links.activeSocialFeedVideo([a.video],url,{...viewport,allowPaused:true}),a.video);
 const doc={querySelectorAll:()=>[a.video,b.video],defaultView:{innerWidth:1200,innerHeight:900}};
 a.video.ownerDocument=b.video.ownerDocument=doc;
 assert.equal(links.activeSocialFeedVideo([a.video,b.video],url,{...viewport,allowPaused:true}),null);
});

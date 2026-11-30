"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {redditPostId,redditPostManifest,redditManifest}=require("../src/extension/site-downloads");
const page="https://www.reddit.com/r/example/comments/abc123/title/";
const dash="https://v.redd.it/media123/DASHPlaylist.mpd",hls="https://v.redd.it/media123/HLSPlaylist.m3u8";
function fixture({src=dash,extra=[],postId="t3_abc123",permalink=page,hidden=false,multiple=false}={}){
 const card={getAttribute:key=>({id:postId,permalink}[key]||null)};
 const player={isConnected:true,closest:s=>s==="shreddit-post"?card:hidden?{}:null,getBoundingClientRect:()=>({width:400,height:300,right:400,bottom:300,top:0,left:0}),getAttribute:key=>key==="src"?src:null,querySelectorAll:()=>extra.map(value=>({getAttribute:()=>value})),contains:()=>false};
 card.querySelectorAll=()=>multiple?[player,{...player}]:[player];
 return {querySelectorAll:()=>[card],defaultView:{innerWidth:900,innerHeight:700,getComputedStyle:()=>({display:"block",visibility:"visible",opacity:"1"})}};
}
test("Reddit post picker accepts only the matching visible post's explicitly declared manifest",()=>{
 assert.equal(redditPostId(page),"abc123");
 assert.equal(redditPostManifest(fixture(),page),dash);
 assert.equal(redditPostManifest(fixture({src:hls,extra:[dash]}),page),dash);
 assert.equal(redditPostManifest(fixture({src:hls}),page),hls);
 for(const options of [{postId:"t3_other"},{permalink:"https://reddit.com/comments/other/"},{hidden:true},{multiple:true},{extra:[dash.replace("media123","other123")]},{src:"https://v.redd.it/media123/DASH_720.mp4"},{src:dash.replace("v.redd.it","v.redd.it.evil.test")}])assert.equal(redditPostManifest(fixture(options),page),null);
 assert.equal(redditPostManifest(fixture(),"https://reddit.com/r/example/"),null);
 assert.equal(redditManifest("https://v.redd.it:8443/media123/DASHPlaylist.mpd"),null);
 assert.equal(redditManifest("https://user@v.redd.it/media123/DASHPlaylist.mpd"),null);
});

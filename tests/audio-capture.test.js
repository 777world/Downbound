const test=require("node:test"),assert=require("node:assert/strict");
const {validatePlaybackSelection}=require("../src/extension/social-links");
const {PlaybackCapture}=require("../src/main/media/PlaybackCapture");
test("explicit audio policy survives validated capture and selection; old clients remain compatible",()=>{
 const post="https://www.tiktok.com/@fixture/video/7680286085120855317",url="https://v16.tiktokcdn.com/fixture.mp4";
 const base={captureBinding:"social-playback-v1",captureId:"12345678-1234-1234-1234-123456789abc",postUrl:post,streamUrl:url,mimeType:"video/mp4",active:true};
 for(const value of [true,false,undefined,"true"]){
 const input={...base,requirePlaybackAudio:value};
 const validated=validatePlaybackSelection(input,post);
 assert.equal(validated.requirePlaybackAudio,typeof value==="boolean"?value:undefined);
 const store=new PlaybackCapture();
 assert.ok(store.record({...validated,source:"fixture",pageUrl:post}));
 assert.equal(store.resolve(post,base.captureId,"fixture").requirePlaybackAudio,typeof value==="boolean"?value:undefined);
 }
});

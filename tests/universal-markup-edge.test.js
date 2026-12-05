"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const {parseMarkup}=require("../src/main/media/UniversalMediaProvider");
const page="https://media.example.org/catalog/index.html";
test("static discovery resolves links against the first public HTML base even when declared later",()=>{
 const r=parseMarkup('<video src="clip.mp4"></video><base href="/assets/"><base href="/wrong/"><audio src="track.mp3"></audio><a rel="next" href="more.html">Next</a>',page);
 assert.deepEqual(r.items.map(x=>x.url),["https://media.example.org/assets/clip.mp4","https://media.example.org/assets/track.mp3"]);
 assert.equal(r.next,"https://media.example.org/assets/more.html");
});
test("nested inert templates do not expose fake media or base elements",()=>{
 const r=parseMarkup('<template><template><video src="/fake1.mp4"></video></template><base href="/wrong/"><video src="/fake2.mp4"></video></template><video src="real.mp4"></video>',page);
 assert.deepEqual(r.items.map(x=>x.url),["https://media.example.org/catalog/real.mp4"]);
});
test("an unsafe base cannot silently remap relative media to an unrelated public URL",()=>{
 const r=parseMarkup('<base href="http://127.0.0.1/"><video src="fake.mp4"></video><video src="https://media.example.org/real.mp4"></video>',page);
 assert.deepEqual(r.items.map(x=>x.url),["https://media.example.org/real.mp4"]);
});
test("cross-origin base permits explicit public resources but never cross-origin pagination",()=>{
 const r=parseMarkup('<base href="https://cdn.example.org/media/"><video src="clip.mp4"></video><a rel="next" href="next.html">Next</a>',page);
 assert.deepEqual(r.items.map(x=>x.url),["https://cdn.example.org/media/clip.mp4"]);
 assert.equal(r.next,null);
});
test("untyped WebM in audio elements is discoverable as audio, not video",()=>{
 const r=parseMarkup('<audio src="/clip.webm"></audio><audio><source src="/sound.webm"></audio><video src="/video.webm"></video>',"https://example.org/");
 assert.deepEqual(r.items.map(x=>[x.url,x.group,x.mime]),[["https://example.org/clip.webm","audio","audio/webm"],["https://example.org/sound.webm","audio","audio/webm"],["https://example.org/video.webm","video","video/webm"]]);
});
test("lazy media attributes and social metadata expose public progressive and adaptive sources",()=>{
 const r=parseMarkup('<video data-src="https://cdn.example.net/episode.mp4?sig=one"></video><audio><source data-lazy-src="/track.mp3"></audio><meta property="og:video" content="https://stream.example.net/live/master.m3u8?sig=two"><meta property="og:video:type" content="application/vnd.apple.mpegurl"><meta property="og:title" content="Episode 1180">',page);
 assert.equal(r.title,"Episode 1180");
 assert.deepEqual(r.items.map(item=>[item.url,item.group,item.stream||item.ext]),[["https://cdn.example.net/episode.mp4?sig=one","video","mp4"],["https://media.example.org/track.mp3","audio","mp3"],["https://stream.example.net/live/master.m3u8?sig=two","video","hls"]]);
});
test("JSON-LD and recognized player hydration are parsed as inert bounded data",()=>{
 const r=parseMarkup('<script>window.secret="<video src=\\"https://bad.example/fake.mp4\\">"</script><script type="application/ld+json">{"@type":"VideoObject","name":"Episode","contentUrl":"https://cdn.example.net/video?token=one","encodingFormat":"video/mp4"}</script><script id="player-config" type="application/json">{"player":{"sources":[{"src":"https://cdn.example.net/master?token=two","type":"application/vnd.apple.mpegurl"}]}}</script>',page);
 assert.deepEqual(r.items.map(item=>[item.url,item.stream||item.ext]),[["https://cdn.example.net/video?token=one","mp4"],["https://cdn.example.net/master?token=two","hls"]]);
});
test("legitimate embedded player references are bounded and fetched without page credentials",async()=>{
 const calls=[];const provider=new (require("../src/main/media/UniversalMediaProvider").UniversalMediaProvider)({requestImpl:async(url,options)=>{
  calls.push({url,options});
  const body=url===page?'<iframe title="Episode player" src="https://player.example.net/embed/1180"></iframe>':'<video src="https://cdn.example.net/episode.mp4"></video>';
  const response=Readable.from([Buffer.from(body)]);response.statusCode=200;response.headers={"content-type":"text/html","content-length":String(Buffer.byteLength(body))};return {response,url};
 }});
 const {result}=await provider.getFormats(page);
 assert.equal(calls.length,2);assert.equal(calls[1].url,"https://player.example.net/embed/1180");
 // Embedded players may redirect across validated public origins and receive
 // only the parent page as referrer (sent origin-only by the HTTP layer).
 assert.equal(calls[0].options.sameOriginOnly,true);assert.equal(calls[1].options.sameOriginOnly,false);
 assert.equal(calls[1].options.referer,page);assert.equal(calls[1].options.networkPolicy,"universal-public");
 assert.deepEqual(calls[1].options.headers,{Accept:"*/*"});
 assert.equal(result.formats.length,1);assert.match(result.formats[0].quality,/Embedded player/);
});
test("lazy embedded-player references are collected within the fixed frame limit",()=>{
 const frames=Array.from({length:12},(_,i)=>'<iframe title="Episode player" data-src="https://player.example.net/watch/'+i+'"></iframe>').join("");
 const r=parseMarkup(frames,page);
 assert.equal(r.embeds.length,8);assert.equal(r.embeds[0],"https://player.example.net/watch/0");
});

"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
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

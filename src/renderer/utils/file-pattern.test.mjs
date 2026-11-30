import test from "node:test";
import assert from "node:assert/strict";
import { expandFilePattern } from "./file-pattern.mjs";

test("numbered file pattern produces ordered, padded direct URLs",()=>{
  assert.deepEqual(expandFilePattern("https://example.com/chapter-{n}.zip",8,10,3),[
    "https://example.com/chapter-008.zip","https://example.com/chapter-009.zip","https://example.com/chapter-010.zip"
  ]);
  assert.equal(expandFilePattern("http://127.0.0.1/files/{n}.bin",0,49).length,50);
});
test("file patterns reject invalid ranges, credentials, host substitution and non-file intake",()=>{
  for(const [pattern,first,last,padding] of [
    ["https://example.com/f-{n}.zip",1,51,0],
    ["https://example.com/f-{n}.zip",5,1,0],
    ["https://example.com/f-{n}.zip",1.5,2,0],
    ["https://example.com/f-{n}.zip",1,2,10],
    ["https://{n}.example.com/file.zip",1,2,0],
    ["https://user:secret@example.com/f-{n}.zip",1,2,0],
    ["https://example.com/file.zip?id={n}",1,2,0],
    ["https://example.com/f-{n}-{n}.zip",1,2,0],
    ["https://example.com/{n}.torrent",1,2,0],
    ["https://youtube.com/watch/{n}",1,2,0],
    ["ftp://example.com/f-{n}.zip",1,2,0]
  ]) assert.throws(()=>expandFilePattern(pattern,first,last,padding));
});

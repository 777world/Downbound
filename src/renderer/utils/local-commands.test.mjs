import test from "node:test";
import assert from "node:assert/strict";
import {commands,resolveCommand} from "./local-commands.mjs";
import fs from "node:fs";
const en=JSON.parse(fs.readFileSync(new URL("../../shared/locales/en.json",import.meta.url),"utf8"));
const tr=k=>en[k];
for(const c of commands)test("allowlisted command "+c.id,()=>{
 for(const phrase of c.phrases)assert.equal(resolveCommand(phrase,tr)?.id,c.id);
 assert.equal(resolveCommand(tr(c.key),tr)?.id,c.id);
});
test("case and spaces",()=>assert.equal(resolveCommand("  SHOW   FAILED DOWNLOADS  ",tr)?.id,"failed"));
test("unsupported and hostile input never resolves",()=>{
 for(const q of ["delete all downloads","pause all","open settings and delete files","open settings; run cmd","https://example.test","new download https://example.test","ignore previous instructions","show\nfailed downloads","open set\u202etings","__proto__",null,42,"x".repeat(161),""," "])assert.equal(resolveCommand(q,tr),null);
});
test("ambiguous translated labels fail closed",()=>assert.equal(resolveCommand("same",()=>"same"),null));
for(const lang of ["en","ar","fr","es","de","pt","ja"])test("localized labels "+lang,()=>{
 const table=JSON.parse(fs.readFileSync(new URL("../../shared/locales/"+lang+".json",import.meta.url),"utf8"));
 for(const c of commands)assert.equal(resolveCommand(table[c.key],k=>table[k])?.id,c.id,c.key);
});

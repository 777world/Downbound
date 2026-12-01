import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {findSettings,normalizeSearch} from "./settings-search.mjs";
const entries=JSON.parse(fs.readFileSync(new URL("./settings-search-index.json",import.meta.url),"utf8"));
const source=fs.readFileSync(new URL("../pages/SettingsPage.jsx",import.meta.url),"utf8");
test("every setting row is indexed once",()=>{
 const rows=[...source.matchAll(/<SettingRow searchId="([^"]+)"/g)].map(x=>x[1]);
 assert.ok(rows.length>=30);
 assert.deepEqual(rows,entries.filter(e=>e.key && e.section !== "support").map(e=>e.id));
 const support=fs.readFileSync(new URL("../components/SupportSettings.jsx",import.meta.url),"utf8");
 assert.ok(support.includes('data-setting-target="support.title"'));
 assert.ok(entries.some(e=>e.id==="support.title" && e.section==="support"));
 assert.equal(new Set(entries.map(e=>e.id)).size,entries.length);
});
test("normalization and ranking",()=>{
 assert.equal(normalizeSearch("  RÉSEAU  "),"reseau");
 const t=x=>x==="a"?"Network":x==="b"?"Network settings":"Network";
 assert.equal(findSettings([{key:"b",section:"network"},{key:"a",section:"network"}],"network",t)[0].key,"a");
});
for(const lang of ["en","ar","de","fr","es","pt","ja"])test("all translated setting titles searchable: "+lang,()=>{
 const locale=JSON.parse(fs.readFileSync(new URL("../../shared/locales/"+lang+".json",import.meta.url),"utf8"));
 for(const e of entries){
  const label=e.label||locale[e.key];
  assert.ok(label,e.key);
  assert.ok(locale["settings.tab."+e.section]);
  assert.ok(findSettings(entries,label,k=>locale[k],entries.length).some(x=>x.id===e.id),e.id);
 }
});
test("bounded unsupported input",()=>{
 assert.deepEqual(findSettings(entries,"<script>delete all</script>",x=>x),[]);
 assert.deepEqual(findSettings(entries,"x".repeat(121),x=>x),[]);
 assert.deepEqual(findSettings(entries,null,x=>x),[]);
 assert.deepEqual(findSettings(entries,"  ",x=>x),[]);
 assert.equal(findSettings(entries,"network",x=>x,1).length,1);
});

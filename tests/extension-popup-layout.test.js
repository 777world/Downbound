const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const popup = fs.readFileSync(path.resolve(__dirname,"../src/extension/popup.html"),"utf8");
const builder = fs.readFileSync(path.resolve(__dirname,"../scripts/build-extension.js"),"utf8");
test("extension UI preserves all the existing bridge control IDs", () => {
  const ids=["status","reconnect","download-form","url","kind","send","tab","automatic-capture",
    "capture-site-row","capture-site","keep-site","cookie-site","cookie-privacy",
    "include-site-cookies","overlay-settings","hide-overlay","download-social","detected-section",
    "detected","browser","pairing","pair","message"];
  for(const id of ids) assert.match(popup,new RegExp('id="' + id + '"'),id);
});
test("extension preserves capture, media, images and settings and adds scoped live activity", () => {
  for(const name of ["activity","capture","media","images","settings"]) {
    assert.match(popup,new RegExp('data-view="' + name + '"'));
    assert.match(popup,new RegExp('id="view-' + name + '"'));
  }
  assert.doesNotMatch(popup,/data-view="downloads"|id="recent-downloads"|id="view-downloads"/);
  assert.match(popup,/id="extension-enabled"/);
  assert.doesNotMatch(popup,/AV® Engine|engine-coming-soon/);
  assert.match(popup,/popup-enhancements\.js/);
  assert.match(builder,/"popup-enhancements\.js"/);
  assert.doesNotMatch(builder,/recent-downloads\.js/);
  assert.match(builder,/popup-activity\.js/);
  assert.match(popup,/id="activity-list"/);
});

test("popup code no longer adds or manages a recent-downloads list", () => {
  const enhancements = fs.readFileSync(path.resolve(__dirname,"../src/extension/popup-enhancements.js"),"utf8");
  assert.doesNotMatch(popup,/recent-downloads|clear-recent/);
  assert.doesNotMatch(enhancements,/recent-downloads|download-remove|downloads\.erase/);
});

test("image and media controls ship in both extension families with working scripts",()=>{
 for(const name of ["scan-images","image-search","image-min","image-format","select-images","clear-images","image-grid","save-images","refresh-media","media-search","media-kind"])
   assert.match(popup,new RegExp('id="'+name+'"'),name);
 for(const file of ["image-collection.js","image-gallery.js","icons/wordmark-black.png"])
   assert.ok(builder.includes('"'+file+'"'),file);
 for(const file of ["manifest.json","manifest-firefox.json"]){
   const manifest=JSON.parse(fs.readFileSync(path.resolve(__dirname,"../src/extension",file),"utf8"));
   assert.ok(manifest.content_scripts.some(s=>s.js.includes("image-collection.js")&&s.js.includes("content.js")));
 }
});

test("popup uses navigation as the section label, without repeated page headings",()=>{
  assert.doesNotMatch(popup,/<h1\b|class="capture-note"|class="control-heading"|class="assistant-workspaces"/);
  assert.match(popup,/<label for="url">URL<\/label>/);
  assert.match(popup,/<label for="kind">TYPE<\/label>/);
  assert.match(popup,/id="cookie-privacy"[^>]*>[^<]*Matching site cookies/);
  assert.match(popup,/Never share your recovery key/);
  const ids=[...popup.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(new Set(ids).size,ids.length,"no duplicate control IDs");
});

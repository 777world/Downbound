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
test("extension provides capture, media, images and settings views without a recent-downloads panel", () => {
  for(const name of ["capture","media","images","settings"]) {
    assert.match(popup,new RegExp('data-view="' + name + '"'));
    assert.match(popup,new RegExp('id="view-' + name + '"'));
  }
  assert.doesNotMatch(popup,/data-view="downloads"|id="recent-downloads"|id="view-downloads"/);
  assert.match(popup,/id="extension-enabled"/);
  assert.doesNotMatch(popup,/AV® Engine|engine-coming-soon/);
  assert.match(popup,/popup-enhancements\.js/);
  assert.match(builder,/"popup-enhancements\.js"/);
  assert.doesNotMatch(builder,/recent-downloads\.js/);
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

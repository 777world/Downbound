"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { EventEmitter } = require("node:events");
const { createHandlers } = require("./ipc-handlers");

test("download tag IPC is registered, allowlisted, and forwards operations", async () => {
  const calls = [];
  const tags = [
    { id: "tag-one", name: "Work" },
  ];
  const downloadTags = {
    list: () => tags,
    create: (name) => { calls.push(["create", name]); return tags[0]; },
    rename: (id, name) => { calls.push(["rename", id, name]); return { id, name }; },
    delete: (id) => { calls.push(["delete", id]); return true; },
    assign: (ids, tagIds) => { calls.push(["assign", ids, tagIds]); return 2; },
    unassign: (ids, tagIds) => { calls.push(["unassign", ids, tagIds]); return 1; },
  };
  const manager = new EventEmitter();
  manager.getAll = () => [];
  manager.requireItem = (id) => ({ id });
  const handlers = createHandlers({
    services: {
      manager,
      settings: { get: () => "chrome", getAll: () => ({}) },
      mediaDetector: {},
      mediaTools: {},
      downloadTags,
      pendingBrowserRequests: [],
    },
    desktop: null,
  });

  assert.deepEqual(handlers["download-tags:list"](), tags);
  assert.equal(handlers["download-tags:create"]({ name: "Work" }).id, "tag-one");
  assert.deepEqual(handlers["download-tags:rename"]({ id: "tag-one", name: "Projects" }), { id: "tag-one", name: "Projects" });
  assert.equal(handlers["download-tags:delete"]("tag-one"), true);
  assert.equal(handlers["download-tags:assign"]({ downloadIds: ["a", "b"], tagIds: ["tag-one"] }), 2);
  assert.equal(handlers["download-tags:unassign"]({ downloadIds: ["a"], tagIds: ["tag-one"] }), 1);
  assert.deepEqual(calls, [
    ["create", "Work"],
    ["rename", "tag-one", "Projects"],
    ["delete", "tag-one"],
    ["assign", ["a", "b"], ["tag-one"]],
    ["unassign", ["a"], ["tag-one"]],
  ]);

  const preload = fs.readFileSync(path.join(__dirname, "preload.js"), "utf8");
  for (const channel of [
    "list", "create", "rename", "delete", "assign", "unassign", "export", "import",
  ]) assert.match(preload, new RegExp(`"download-tags:${channel}"`));
  await assert.rejects(handlers["download-tags:export"](), /installed Downbound desktop/);
  await assert.rejects(handlers["download-tags:import"](), /installed Downbound desktop/);
});
test("download queue IPC is registered, allowlisted, and forwards operations", async () => {
  const calls = [];
  const downloadQueues = {
    list: () => [{ id: "default", name: "Default" }],
    create: (name) => { calls.push(["create", name]); return { id: "new", name }; },
    rename: (id, name) => { calls.push(["rename", id, name]); return { id, name }; },
    updateSettings: (id, settings) => { calls.push(["update", id, settings]); return { id, settings }; },
    delete: (id) => { calls.push(["delete", id]); return { deleted: true, moved: 1 }; },
    moveDownloads: (ids, queueId) => { calls.push(["move", ids, queueId]); return ids.length; },
    pause: async (id) => { calls.push(["pause", id]); return { paused: 1 }; },
    resume: async (id) => { calls.push(["resume", id]); return { resumed: 1 }; },
    startNext: (id) => { calls.push(["start-next", id]); return true; },
  };
  const manager = new EventEmitter();
  manager.getAll = () => [];
  manager.requireItem = (id) => ({ id });
  const handlers = createHandlers({
    services: {
      manager,
      settings: { get: () => "chrome", getAll: () => ({}) },
      mediaDetector: {},
      mediaTools: {},
      downloadQueues,
      pendingBrowserRequests: [],
    },
    desktop: null,
  });

  assert.deepEqual(handlers["download-queues:list"](), [{ id: "default", name: "Default" }]);
  assert.deepEqual(handlers["download-queues:create"]({ name: "Archive" }), { id: "new", name: "Archive" });
  assert.deepEqual(handlers["download-queues:rename"]({ id: "new", name: "Records" }), { id: "new", name: "Records" });
  assert.deepEqual(handlers["download-queues:update"]({ id: "new", settings: { priority: 2 } }), { id: "new", settings: { priority: 2 } });
  assert.deepEqual(handlers["download-queues:delete"]("new"), { deleted: true, moved: 1 });
  assert.equal(handlers["download-queues:move"]({ downloadIds: ["a"], queueId: "new" }), 1);
  assert.deepEqual(await handlers["download-queues:pause"]("new"), { paused: 1 });
  assert.deepEqual(await handlers["download-queues:resume"]("new"), { resumed: 1 });
  assert.equal(handlers["download-queues:start-next"]("new"), true);
  assert.deepEqual(calls, [
    ["create", "Archive"],
    ["rename", "new", "Records"],
    ["update", "new", { priority: 2 }],
    ["delete", "new"],
    ["move", ["a"], "new"],
    ["pause", "new"],
    ["resume", "new"],
    ["start-next", "new"],
  ]);

  const preload = fs.readFileSync(path.join(__dirname, "preload.js"), "utf8");
  for (const channel of [
    "list", "create", "rename", "update", "delete", "move", "pause", "resume", "start-next",
  ]) assert.match(preload, new RegExp('"download-queues:' + channel + '"'));
});
test("media IPC preserves selected queues for media, companions, captures, subtitles, thumbnails and previews", async () => {
  const submitted = [];
  const preview = [];
  const manager = new EventEmitter();
  manager.addMedia = async (options) => { submitted.push(["media", options]); return "main-id"; };
  manager.addDownload = async (options) => { submitted.push(["file", options]); return "file-id"; };
  manager.getAll = () => [];
  manager.requireItem = (id) => ({ id });
  manager.queueSettingsFor = (id) => ({ defaultDownloadPath: `C:/Queues/${id}` });
  manager.previewDestination = (options, settings) => { preview.push({ options, settings }); return { folder: settings.defaultDownloadPath }; };
  const mediaDetector = {
    selection: () => ({ url: "https://media.example/video", media: { title: "Clip", type: "video", audioOnly: false } }),
    subtitleSelection: () => ({ url: "https://media.example/captions", media: { title: "Captions", type: "subtitle" } }),
    thumbnailSelection: () => ({ url: "https://media.example/thumb.jpg", filename: "thumb.jpg" }),
    capturedSelection: () => ({ url: "https://media.example/captured.mp4", filename: "captured.mp4" }),
  };
  const handlers = createHandlers({
    services: {
      manager,
      settings: { get: () => true, getAll: () => ({}) },
      mediaDetector,
      mediaTools: {},
      downloadTags: {},
      downloadQueues: {},
      pendingBrowserRequests: [],
    },
    desktop: null,
  });

  assert.equal(await handlers["media:download"]({
    queueId: "queue-media",
    analysisId: "analysis-one",
    formatId: "format-one",
    subtitle: { languageId: "en", format: "vtt" },
  }), "main-id");
  assert.deepEqual(submitted.slice(0, 2).map(([, options]) => options.queueId), ["queue-media", "queue-media"]);

  await handlers["media:download-captured"]({
    queueId: "queue-captured",
    pageUrl: "https://social.example/post",
    captureId: "capture-one",
  });
  await handlers["media:download-subtitle"]({ queueId: "queue-subtitle", analysisId: "a" });
  await handlers["media:download-thumbnail"]({ queueId: "queue-thumbnail", analysisId: "a" });
  assert.deepEqual(submitted.slice(2).map(([, options]) => options.queueId), [
    "queue-captured", "queue-subtitle", "queue-thumbnail",
  ]);

  assert.deepEqual(handlers["download:destination"]({ queueId: "queue-preview", kind: "file" }), {
    folder: "C:/Queues/queue-preview",
  });
  assert.equal(preview[0].settings.defaultDownloadPath, "C:/Queues/queue-preview");
});
test("media metadata export uses an analyzed record and a user-selected JSON destination", async (t) => {
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "downbound-metadata-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "metadata.json");
  const manager = new EventEmitter();
  manager.getAll = () => [];
  let dialogs = 0, canceled = true;
  const desktop = {
    app: new EventEmitter(),
    mainWindow: () => null,
    dialog: { async showSaveDialog(_window, options) {
      dialogs++;
      assert.match(options.defaultPath, /\.metadata\.json$/);
      return { canceled, filePath: target };
    }},
  };
  const analysis = {
    title: "Example / clip", description: "Line one\nLine two", tags: ["one", "two"],
    extractor: "YouTube", duration: 120, originalUrl: "https://example.com/watch?token=secret",
    thumbnails: [{ url: "https://cdn.example/secret" }],
    formats: [{ formatId: "signed", ext: "mp4", quality: "720p", url: "https://cdn.example/secret" }],
    subtitles: [{ language: "en", name: "English", automatic: false, sources: { vtt: "https://cdn.example/secret" } }],
    cookies: "secret", headers: { Authorization: "secret" },
  };
  const handlers = createHandlers({ services: {
    manager, settings: {}, mediaTools: {},
    mediaDetector: { analysis(id) { if(id !== "valid") throw new Error("Expired analysis"); return analysis; }},
  }, desktop });
  await assert.rejects(handlers["media:export-metadata"]({analysisId: "expired"}), /Expired analysis/);
  assert.equal(dialogs, 0);
  assert.equal(await handlers["media:export-metadata"]({analysisId: "valid", path: "ignored"}), false);
  assert.equal(fs.existsSync(target), false);
  canceled = false;
  assert.equal(await handlers["media:export-metadata"]({analysisId: "valid", path: "ignored"}), true);
  const raw = fs.readFileSync(target, "utf8");
  const data = JSON.parse(raw);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.title, analysis.title);
  assert.equal(data.description, analysis.description);
  assert.deepEqual(data.tags, analysis.tags);
  assert.equal(data.durationSeconds, 120);
  assert.equal(data.sourceOrigin, "https://example.com");
  assert.deepEqual(data.formats, [{ extension: "mp4", quality: "720p" }]);
  assert.deepEqual(data.subtitles, [{ language: "en", name: "English", automatic: false }]);
  assert.doesNotMatch(raw, /secret|signed|Authorization|token=/);
  assert.match(fs.readFileSync(path.join(__dirname, "preload.js"), "utf8"), /"media:export-metadata"/);
});

test("batch metadata export is ordered, bounded, desktop-only and excludes expired analyses and raw secrets", async t=>{
  const dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"downbound-batch-meta-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,"batch.json");
  const manager=new EventEmitter();manager.getAll=()=>[];
  const analyses=new Map([
    ["a",{title:"First",originalUrl:"https://example.com/a?token=secret",headers:{Authorization:"secret"}}],
    ["expired",{title:"Expired"}],
    ["b",{title:"Second",description:"مرحبا",formats:[{ext:"mp4",quality:"720p",url:"https://secret.example"}]}]
  ]);
  const mediaDetector={analyses,analysis(id){if(id==="expired"||!analyses.has(id))throw new Error("Expired analysis");return analyses.get(id);}};
  let dialogs=0,canceled=true;
  const services={manager,settings:{},mediaTools:{},mediaDetector};
  const desktop={app:new EventEmitter(),mainWindow:()=>null,dialog:{async showSaveDialog(_,opts){dialogs++;assert.equal(opts.defaultPath,"Downbound-batch.metadata.json");return {canceled,filePath:file};}}};
  const handlers=createHandlers({services,desktop});
  const preview=createHandlers({services,desktop:null});
  assert.throws(()=>preview["media:recent-metadata"](),/desktop/);
  assert.throws(()=>preview["media:export-metadata-batch"]({analysisIds:["a"]}),/desktop/);
  assert.deepEqual(handlers["media:recent-metadata"]().map(r=>r.analysisId),["b","a"]);
  for(const analysisIds of [[],["a","a"],Array.from({length:21},(_,i)=>String(i)),["a","expired"]])
    await assert.rejects(handlers["media:export-metadata-batch"]({analysisIds}));
  assert.equal(dialogs,0);
  assert.equal(await handlers["media:export-metadata-batch"]({analysisIds:["b","a"]}),false);
  assert.equal(fs.existsSync(file),false);
  canceled=false;
  assert.equal(await handlers["media:export-metadata-batch"]({analysisIds:["b","a"],path:"ignored"}),true);
  const raw=fs.readFileSync(file,"utf8"),data=JSON.parse(raw);
  assert.equal(data.schemaVersion,1);
  assert.deepEqual(data.items.map(item=>item.title),["Second","First"]);
  assert.equal(data.items[0].description,"مرحبا");
  assert.doesNotMatch(raw,/secret|Authorization|token=/);
  const preload=fs.readFileSync(path.join(__dirname,"preload.js"),"utf8");
  assert.match(preload,/"media:recent-metadata"/);
  assert.match(preload,/"media:export-metadata-batch"/);
});

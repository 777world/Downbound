const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Database } = require("../src/main/database/database");
const { SettingsRepo } = require("../src/main/database/settings-repo");
const { SettingsService } = require("../src/main/settings/SettingsService");
const { validateSetting } = require("../src/main/settings/schema");
const { DownloadsRepo } = require("../src/main/database/downloads-repo");
test("settings return validated defaults, execute behavioral hooks, persist through DB reopen and reset", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-settings-"));
  let db = new Database(dir);
  await db.initialize();
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const changes = [];
  let service = new SettingsService({
    repo: new SettingsRepo(db),
    downloadPath: dir,
    onChange: (k, v) => changes.push([k, v]),
  });
  assert.equal(service.get("maxConcurrentDownloads"), 12);
  // Direct downloads identify as a browser unless the user opts out.
  assert.equal(service.get("identifyAsDownbound"), false);
  await assert.rejects(service.set("identifyAsDownbound", "yes"), /on or off/);
  // The Windows certificate store is trusted unless the user opts out.
  assert.equal(service.get("trustSystemCertificates"), true);
  await assert.rejects(service.set("trustSystemCertificates", "yes"), /on or off/);
  await service.set("maxConcurrentDownloads", 5);
  await service.set("theme", "midnight");
  await service.set("defaultDownloadPath", path.join(dir, "new-folder"));
  assert.equal(changes.length, 3);
  await assert.rejects(service.set("maxConcurrentDownloads", 0), /between/);
  await assert.rejects(service.set("notifications", "true"), /on or off/);
  await assert.rejects(service.set("arbitraryCode", "value"), /Unknown/);
  db.close();
  db = new Database(dir);
  await db.initialize();
  service = new SettingsService({
    repo: new SettingsRepo(db),
    downloadPath: dir,
  });
  assert.equal(service.get("theme"), "midnight");
  assert.equal(service.get("maxConcurrentDownloads"), 5);
  await service.reset();
  assert.equal(service.get("maxConcurrentDownloads"), 12);
});
test("all displayed preference types reject malformed values", () => {
  for (const [key, value] of [
    ["requestTimeoutSeconds", 1],
    ["speedLimit", -1],
    ["retryAttempts", 1.5],
    ["theme", "unsupported"],
    ["defaultDownloadPath", "relative"],
    ["preferredBrowser", "unknown"],
    ["language", "xx"],
  ])
    assert.throws(() => validateSetting(key, value));
  assert.equal(validateSetting("browserIntegrationEnabled", false), false);
  assert.equal(validateSetting("autoDownloadSocialMedia", false), false);
  assert.throws(() => validateSetting("autoDownloadSocialMedia", "yes"));
  assert.equal(validateSetting("language", "ar"), "ar");
  assert.deepEqual(
    require("../src/main/settings/schema").defaults("/downloads").vpnKillSwitch,
    { enabled: false, interfaceLuid: "", interfaceGuid: "", interfaceName: "" },
  );
  assert.equal(
    validateSetting("vpnKillSwitch", {
      enabled: true,
      interfaceLuid: "1689399632855040",
      interfaceGuid: "{2B276DBD-5AAE-41FF-86FC-2CD6FA5217A4}",
      interfaceName: "WireGuard",
    }).enabled,
    true,
  );
  for (const invalid of [
    { enabled: true, interfaceLuid: "0", interfaceGuid: "bad", interfaceName: "VPN" },
    { enabled: true, interfaceLuid: "123", interfaceGuid: "", interfaceName: "VPN" },
    { enabled: "yes", interfaceLuid: "123", interfaceGuid: "2b276dbd-5aae-41ff-86fc-2cd6fa5217a4", interfaceName: "VPN" },
    { enabled: false, interfaceLuid: "1; DROP", interfaceGuid: "", interfaceName: "" },
    { enabled: false, interfaceLuid: "", interfaceGuid: "", interfaceName: "", extra: true },
  ]) assert.throws(() => validateSetting("vpnKillSwitch", invalid));
});
test("v1 SQLite database is migrated without losing history or settings", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-migrate-"));
  const Native = require("better-sqlite3");
  const legacy = new Native(path.join(dir, "downbound.db"));
  legacy.exec(
    `CREATE TABLE downloads(id TEXT PRIMARY KEY,url TEXT NOT NULL,filename TEXT NOT NULL,savePath TEXT NOT NULL,status TEXT NOT NULL,totalSize INTEGER DEFAULT 0,downloadedSize INTEGER DEFAULT 0,speed REAL DEFAULT 0,mimeType TEXT,category TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL,error TEXT,headers TEXT,kind TEXT DEFAULT 'file');CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);INSERT INTO downloads(id,url,filename,savePath,status,createdAt,updatedAt)VALUES('legacy','https://example.test/f','f','/tmp','completed','2025-01-01','2025-01-01');INSERT INTO settings VALUES('theme','"dark"')`,
  );
  legacy.close();
  const db = new Database(dir);
  await db.initialize();
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const repo = new DownloadsRepo(db);
  assert.equal(repo.get("legacy").status, "completed");
  assert.equal(repo.get("legacy").filePath, path.join("/tmp", "f"));
  repo.save({
    ...repo.get("legacy"),
    filePath: path.join(dir, "f"),
    filenameExplicit: true,
  });
  assert.equal(repo.get("legacy").filenameExplicit, true);
  assert.equal(
    new SettingsService({ repo: new SettingsRepo(db), downloadPath: dir }).get(
      "theme",
    ),
    "graphite",
  );
  assert.equal(db.db.pragma("user_version", { simple: true }), 4);
});

test("animation mode validates, persists and preserves legacy reduced-motion preference", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-motion-"));
  const db = new Database(dir);
  await db.initialize();
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const repo = new SettingsRepo(db);
  repo.set("reduceMotion", true);
  let service = new SettingsService({ repo, downloadPath: dir });
  assert.equal(service.get("animationMode"), "reduced");
  await service.set("animationMode", "disabled");
  service = new SettingsService({ repo, downloadPath: dir });
  assert.equal(service.get("animationMode"), "disabled");
  await assert.rejects(service.set("animationMode", "unknown"), /supported/);
});

test("named numbered-file presets persist in SQLite and reject invalid or credential-bearing patterns",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-presets-"));
  let db=new Database(dir);await db.initialize();
  t.after(async()=>{db.close();await fs.rm(dir,{recursive:true,force:true});});
  let service=new SettingsService({repo:new SettingsRepo(db),downloadPath:dir});
  const preset={id:"30bf915c-97c5-40f2-87b4-7d7cb044a63a",name:"Chapters",pattern:"https://example.com/chapter-{n}.zip",first:8,last:10,padding:3};
  assert.deepEqual(service.get("filePatternPresets"),[]);
  await service.set("filePatternPresets",[preset]);
  for(const list of [[{...preset,pattern:"https://user:secret@example.com/{n}.zip"}],[{...preset,pattern:"https://example.com/{n}.zip?token=private"}],[{...preset,last:100}], [{...preset,pattern:"https://youtube.com/watch/{n}"}],[{...preset,headers:{Cookie:"secret"}}],[preset,{...preset,id:"30bf915c-97c5-40f2-87b4-7d7cb044a63b",name:"CHAPTERS"}],Array.from({length:21},()=>preset)])
    await assert.rejects(service.set("filePatternPresets",list));
  db.close();db=new Database(dir);await db.initialize();
  service=new SettingsService({repo:new SettingsRepo(db),downloadPath:dir});
  assert.deepEqual(service.get("filePatternPresets"),[preset]);
  await service.set("filePatternPresets",[{...preset,last:11}]);
  assert.equal(service.get("filePatternPresets")[0].last,11);
  await service.set("filePatternPresets",[]);
  assert.deepEqual(service.get("filePatternPresets"),[]);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { NativeMessagingHost } = require("./NativeMessagingHost");
test("native host uses a real executable launcher and standard manifest fields, not unsupported args", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-host-manifest-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const host = new NativeMessagingHost({
    userDataPath: dir,
    home: dir,
    platform: "linux",
    appPath: process.execPath,
    token: "a".repeat(64),
    isPackaged: false,
  });
  const result = await host.register("chrome");
  const manifest = JSON.parse(await fs.readFile(result.path, "utf8"));
  const bridgeConfig = JSON.parse(
    await fs.readFile(path.join(host.base, "bridge-config.json"), "utf8"),
  );
  assert.equal(
    bridgeConfig.desktopExitMarker,
    path.join(host.base, "desktop-exit.json"),
  );
  assert.ok(manifest.path.endsWith("downbound-native-host"));
  assert.equal(manifest.args, undefined);
  assert.deepEqual(manifest.allowed_origins, [
    "chrome-extension://oocncjjghijimkajhmdjcgdffkfojpbg/",
  ]);
  assert.match(await fs.readFile(manifest.path, "utf8"), /--config/);
  assert.equal((await host.check("chrome")).registered, true);
  const firefox = await host.register("firefox");
  const fm = JSON.parse(await fs.readFile(firefox.path, "utf8"));
  assert.deepEqual(fm.allowed_extensions, ["downbound@downbound.app"]);
  assert.equal(fm.allowed_origins, undefined);
  await host.unregisterAll();
  assert.equal((await host.check("chrome")).registered, false);
});

test("Windows registration writes both registry views and browser-specific plus compatibility keys", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-host-windows-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "Downbound.NativeHost.exe"), "MZfixture");
  const calls = [];
  const host = new NativeMessagingHost({
    userDataPath: dir,
    platform: "win32",
    appPath: "C:\\Downbound\\Downbound.exe",
    binPath: bin,
    token: "b".repeat(64),
    registryViews: ["64", "32"],
    run: async (command, args) => {
      calls.push({ command, args });
      return { stdout: "" };
    },
  });
  const result = await host.register("brave");
  const manifest = JSON.parse(await fs.readFile(result.path, "utf8"));
  assert.equal(manifest.name, "com.downbound.native");
  assert.deepEqual(
    calls.map(({ args }) => args.at(-1)).sort(),
    ["/reg:32", "/reg:32", "/reg:64", "/reg:64"],
  );
  assert.ok(
    calls.some(({ args }) =>
      args[1].includes("BraveSoftware\\Brave-Browser\\NativeMessagingHosts"),
    ),
  );
  assert.ok(
    calls.some(({ args }) =>
      args[1].includes("Google\\Chrome\\NativeMessagingHosts"),
    ),
  );
});

test("partial Windows registry-view registration is diagnosed instead of reported healthy", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-host-partial-registry-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "Downbound.NativeHost.exe"), "MZfixture");
  const host = new NativeMessagingHost({
    userDataPath: dir,
    platform: "win32",
    appPath: "C:\\Downbound\\Downbound.exe",
    binPath: bin,
    token: "c".repeat(64),
    registryViews: ["64", "32"],
    run: async (_command, args) => {
      if (args.includes("/reg:32")) throw new Error("simulated denied view");
      return { stdout: "" };
    },
  });
  await assert.rejects(
    host.register("chrome"),
    /registration is incomplete.*32-bit.*denied view/i,
  );
});

test("Windows unregister reports owned registry entries it could not remove", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-host-unregister-registry-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const host = new NativeMessagingHost({
    userDataPath: dir,
    platform: "win32",
    registryViews: ["64", "32"],
    run: async (_command, args) => {
      if (args[0] === "query")
        return {
          stdout: `    (Default)    REG_SZ    ${host.manifestFile("chrome")}
`,
        };
      if (args[0] === "delete") throw new Error("simulated registry lock");
      return { stdout: "" };
    },
  });
  const result = await host.unregisterAll();
  assert.equal(result.removed, false);
  assert.ok(result.errors.length > 0);
  assert.match(result.errors[0], /registry lock/i);
});

test("Windows bridge cleanup removes legacy helper files while preserving unrelated files and registrations", async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-legacy-bridge-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const old = path.join(root, "native-messaging");
  await fs.mkdir(old);
  await fs.writeFile(path.join(old, "Downbound.NativeHost.exe"), "old helper");
  await fs.writeFile(path.join(old, "unrelated.txt"), "keep");
  const removed = [];
  const host = new NativeMessagingHost({
    userDataPath: root,
    platform: "win32",
    registryViews: ["64"],
    run: async (_command, args) => {
      if (args[0] === "delete") removed.push(args[1]);
      const owner = args[1].includes("Google\\Chrome")
        ? path.join(old, "com.downbound.native.chromium.json")
        : path.join(old, "other-app.json");
      return { stdout: `    (Default)    REG_SZ    ${owner}\r\n` };
    },
  });
  assert.equal(path.basename(host.base), "Downbound Browser Bridge");
  assert.equal((await host.unregisterAll()).removed, true);
  assert.deepEqual(
    [...new Set(removed)],
    [
      "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.downbound.native",
    ],
  );
  await assert.rejects(fs.access(path.join(old, "Downbound.NativeHost.exe")), {
    code: "ENOENT",
  });
  assert.equal(
    await fs.readFile(path.join(old, "unrelated.txt"), "utf8"),
    "keep",
  );
});

test("installed NSIS bridge uses the packaged launcher, migrates duplicate only after both manifests, and preserves credentials", async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-installed-native-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const appData=path.join(root,"roaming"), userDataPath=path.join(appData,"downbound");
  const appPath=path.join(root,"install","Downbound.exe");
  const binPath=path.join(path.dirname(appPath),"resources","bin");
  await fs.mkdir(binPath,{recursive:true});
  await fs.writeFile(path.join(path.dirname(binPath),"downbound-github-updates"),"nsis-github");
  const packaged=path.join(binPath,"Downbound.NativeHost.exe");
  await fs.writeFile(packaged,"packaged helper");
  const token="f".repeat(64);
  const registry=new Map();
  const host=new NativeMessagingHost({appData,userDataPath,appPath,binPath,isPackaged:true,platform:"win32",token,registryViews:["64"],
    run:async(_,args)=>{
      const key=args[1]+args.at(-1);
      if(args[0]==="add") registry.set(key,args[args.indexOf("/d")+1]);
      else if(args[0]==="query"){if(!registry.has(key))throw Error("absent");return {stdout:"REG_SZ "+registry.get(key)};}
      else if(args[0]==="delete") registry.delete(key);
      return {stdout:""};
    }});
  host.sourceHost=path.join(root,"native-host.js");await fs.writeFile(host.sourceHost,"");
  await fs.mkdir(host.base,{recursive:true});
  const duplicate=path.join(host.base,"Downbound.NativeHost.exe");
  await fs.writeFile(duplicate,"old copy");
  await fs.writeFile(path.join(host.base,"unrelated.txt"),"keep");
  const chrome=await host.register("chrome");
  assert.equal(chrome.hostPath,packaged);
  await assert.rejects(host.removeRedundantWindowsLauncher(),/ENOENT/);
  assert.equal(await fs.readFile(duplicate,"utf8"),"old copy");
  await host.register("firefox");
  assert.equal((await host.check("chrome")).registered,true);
  await host.removeRedundantWindowsLauncher();
  await assert.rejects(fs.access(duplicate),/ENOENT/);
  assert.equal(await fs.readFile(packaged,"utf8"),"packaged helper");
  assert.equal(await fs.readFile(path.join(host.base,"unrelated.txt"),"utf8"),"keep");
  assert.equal(JSON.parse(await fs.readFile(path.join(host.base,"bridge-config.json"),"utf8")).token,token);
  const portable=new NativeMessagingHost({appData,userDataPath,appPath,binPath,isPackaged:false,platform:"win32",token});
  assert.equal(portable.installedLauncher,null);
  const migrated=new NativeMessagingHost({appData,userDataPath:path.join(appData,"previous-profile"),appPath,binPath,isPackaged:true,platform:"win32",token});
  assert.equal(migrated.installedLauncher,null);
  assert.equal((await host.unregisterAll()).removed,true);
  assert.equal(registry.size,0);
  assert.equal(await fs.readFile(packaged,"utf8"),"packaged helper");
});

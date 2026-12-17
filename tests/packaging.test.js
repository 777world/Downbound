const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const ejs = require("ejs");
const { temporary } = require("./helpers");
const verify = require("../scripts/verify-package");
const customizeMsi = require("../scripts/windows/customize-msi");

test("Windows packaging fails closed when required runtime resources are absent", async (t) => {
  const root = await temporary(t);
  await assert.rejects(
    verify({ packager: { projectDir: root }, electronPlatformName: "win32" }),
    /Required packaged resource missing/,
  );
  const config = await fs.readFile("electron-builder.yml", "utf8");
  assert.match(config, /^  - src\/shared\/\*\*\/\*$/m);
});
test("Windows packages exclude local native build output and its machine paths", async () => {
  const config = await fs.readFile("electron-builder.yml", "utf8");
  for (const pattern of [
    "!node_modules/better-sqlite3/build/**/*",
    "!node_modules/better-sqlite3/deps/**/*",
    "!node_modules/better-sqlite3/prebuilds/**/*",
    "node_modules/better-sqlite3/prebuilds/win32-x64.node",
    "!node_modules/web-streams-polyfill/**/*",
    "node_modules/web-streams-polyfill/dist/ponyfill.es2018.js",
    "!node_modules/**/*.map",
    "!node_modules/bufferutil/**/*",
    "!node_modules/utf-8-validate/**/*",
  ])
    assert.ok(
      config.includes(pattern),
      `Missing package exclusion: ${pattern}`,
    );
});
test("Windows packaging rejects existing but checksum-invalid tools", async (t) => {
  const root = await temporary(t);
  for (const file of [
    "src/main/browser-integration/native-host.js",
    "src/main/browser-integration/DesktopExitMarker.js",
    "src/shared/themes.json",
    "src/extension/social-links.js",
    "src/extension/site-downloads.js",
    "node_modules/ws/index.js",
    "node_modules/ws/package.json",
    "dist-renderer/index.html",
    "dist-renderer/fonts/OFL-Cairo.txt",
    "dist-renderer/fonts/OFL-Inter.txt",
    "node_modules/utp-native/prebuilds/win32-x64/node.napi.node",
    "dist-extension/chromium/manifest.json",
    "dist-extension/chromium/social-hydration-main.js",
    "dist-extension/firefox/manifest.json",
    "bin/ffmpeg.exe",
    "bin/ffprobe.exe",
    "bin/Downbound.NativeHost.exe",
    "bin/Downbound.SparseFile.exe",
    "bin/Downbound.NetworkGuard.exe",
    "bin/Downbound.Supervisor.exe",
    "bin/FFmpeg-LICENSE.txt",
    "bin/FFmpeg-SOURCE.txt",
    "assets/icon.ico",
    "assets/installerHeader.bmp",
    "assets/installerSidebar.bmp",
  ]) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(
      path.join(root, file),
      "deliberately invalid unit-test input",
    );
  }
  await fs.mkdir(path.join(root, "dist-renderer", "assets"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(root, "dist-renderer", "assets", "Cairo-Variable-test.ttf"),
    "fixture",
  );
  await fs.writeFile(
    path.join(root, "dist-renderer", "assets", "Inter-Variable-test.ttf"),
    "fixture",
  );
  await assert.rejects(
    verify({ packager: { projectDir: root }, electronPlatformName: "win32" }),
    /checksum mismatch/,
  );
});
test("real electron-builder MSI template gets safe shortcut components, OS check and real native hooks", async (t) => {
  const root = await temporary(t),
    filename = path.join(root, "project.wxs");
  const appBuilderRoot = path.resolve(
    path.dirname(require.resolve("app-builder-lib")),
    "..",
  );
  const template = (
    await fs.readFile(
      path.join(appBuilderRoot, "templates/msi/template.xml"),
      "utf8",
    )
  )
    .replace(/{{/g, "<%")
    .replace(/}}/g, "%>")
    .replace(/\${([^}]+)}/g, "<%=$1%>");
  const xml = ejs.render(template, {
    wixNamespace: "http://wixtoolset.org/schemas/v4/wxs",
    productName: "Downbound",
    upgradeCode: "A76CA441-1688-4E23-AE86-D70D12758488",
    version: "2.0.0.1",
    manufacturer: "Downbound",
    compressionLevel: "high",
    iconPath: "icon.ico",
    iconId: "DownboundIcon.exe",
    installationDirectoryWixName: "Downbound",
    isRunAfterFinish: false,
    isAssisted: true,
    isPerMachine: false,
    isCreateDesktopShortcut: true,
    isCreateStartMenuShortcut: true,
    programFilesId: "ProgramFiles64Folder",
    menuCategory: null,
    companyDirectories: [],
    componentGroupDirectoryAttribute: ' Directory="APPLICATIONFOLDER"',
    files:
      '<Component><File Id="mainExecutable" Source="Downbound.exe"><Shortcut Id="desktopShortcut" Directory="DesktopFolder" Name="Downbound" Advertise="yes" Icon="DownboundIcon.exe"/></File></Component>',
    dirs: "",
  });
  await fs.writeFile(filename, xml);
  await customizeMsi(filename);
  const result = await fs.readFile(filename, "utf8");
  assert.match(result, /http:\/\/wixtoolset.org\/schemas\/v4\/wxs/);
  assert.match(
    result,
    /DOWNBOUND_WINDOWS_BUILD &gt;= 10240|DOWNBOUND_WINDOWS_BUILD >= 10240/,
  );
  assert.match(
    result,
    /<Component Id="OptionalDesktopShortcut"[^>]*>[\s\S]*?<Condition>DOWNBOUND_DESKTOP_SHORTCUT=1<\/Condition>/,
  );
  assert.match(
    result,
    /<File Id="mainExecutable" Source="Downbound.exe"><\/File>/,
  );
  assert.match(result, /--setup-browser-hosts --quiet/);
  assert.match(
    result,
    /Id="DownboundPrepareBrowsers"[^>]*Return="ignore"/,
    "repairable browser provisioning must not roll back the MSI product",
  );
  assert.doesNotMatch(result, /Id="DownboundPrepareBrowsers"[^>]*Return="check"/);
  assert.match(result, /--unregister-browser-hosts --quiet/);
  assert.match(
    result,
    /Dialog="InstallScopeDlg" Control="Next" Event="NewDialog" Value="InstallDirDlg"/,
  );
  assert.equal(
    (result.match(/<Shortcut Id="desktopShortcut"/g) || []).length,
    1,
  );
});
test("checked-in Chromium public key derives the allowlisted extension ID", async () => {
  const manifest = JSON.parse(
    await fs.readFile("src/extension/manifest.json", "utf8"),
  );
  const id = createHash("sha256")
    .update(Buffer.from(manifest.key, "base64"))
    .digest("hex")
    .slice(0, 32)
    .split("")
    .map((char) => String.fromCharCode(97 + parseInt(char, 16)))
    .join("");
  assert.equal(
    id,
    require("../src/main/browser-integration/catalog").CHROMIUM_ID,
  );
  assert.ok(manifest.permissions.includes("nativeMessaging"));
});

test("afterPack verifies the real SQLite N-API layout and torrent binary; missing payloads fail closed", async (t) => {
  const afterPack = require("../scripts/verify-installed-resources");
  const root = await temporary(t),
    resources = path.join(root, "resources");
  const localeDir = path.join(root, "locales");
  await fs.mkdir(localeDir, { recursive: true });
  for (const locale of [
    "en-US.pak",
    "en-GB.pak",
    "ar.pak",
    "fr.pak",
    "es.pak",
    "de.pak",
    "pt-BR.pak",
    "ja.pak",
  ])
    await fs.writeFile(path.join(localeDir, locale), "locale fixture");
  const files = [
    "bin/ffmpeg.exe",
    "bin/ffprobe.exe",
    "bin/Downbound.NativeHost.exe",
    "bin/Downbound.SparseFile.exe",
    "bin/Downbound.NetworkGuard.exe",
    "bin/Downbound.Supervisor.exe",
    "bin/FFmpeg-LICENSE.txt",
    "bin/FFmpeg-SOURCE.txt",
    "supervisor-icon.ico",
    "native-host/native-host.js",
    "native-host/DesktopExitMarker.js",
    "native-host/node_modules/ws/index.js",
    "native-host/node_modules/ws/lib/websocket.js",
    "extension/chromium/manifest.json",
    "extension/firefox/manifest.json",
    "app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node",
    "app.asar.unpacked/node_modules/node-datachannel/build/Release/node_datachannel.node",
    "app.asar.unpacked/node_modules/utp-native/prebuilds/win32-x64/node.napi.node",
  ];
  await fs.mkdir(resources, { recursive: true });
  const asarRoot = path.join(root, "asar-input");
  // Production afterPack verifies window icon and both theme-aware tray files.
  await fs.mkdir(path.join(asarRoot, "assets"), { recursive: true });
  for (const file of ["icon.png", "tray-icon.png"]) {
    await fs.writeFile(path.join(asarRoot, "assets", file), "brand test fixture");
  }
  await fs.mkdir(path.join(asarRoot, "dist-renderer", "assets"), {
    recursive: true,
  });
  await fs.mkdir(path.join(asarRoot, "dist-renderer"), { recursive: true });
  await fs.mkdir(path.join(asarRoot, "dist-renderer", "fonts"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(asarRoot, "dist-renderer", "index.html"),
    '<link rel="stylesheet" href="assets/index-test.css">',
  );
  await fs.writeFile(
    path.join(asarRoot, "dist-renderer", "assets", "index-test.css"),
    'src:url("./Cairo-Variable-test.ttf")',
  );
  await fs.writeFile(
    path.join(asarRoot, "dist-renderer", "assets", "Cairo-Variable-test.ttf"),
    "font fixture",
  );
  await fs.writeFile(
    path.join(asarRoot, "dist-renderer", "fonts", "OFL-Cairo.txt"),
    "license fixture",
  );
  // The Windows package keeps the one native SQLite ABI it needs and the
  // only Web Streams polyfill file loaded by the production dependency graph.
  for (const [relative, contents] of [
    ["src/extension/social-links.js", "runtime fixture"],
    ["src/extension/site-downloads.js", "runtime fixture"],
    ["src/main/media/MediaDetector.js", "runtime fixture"],
    ["node_modules/better-sqlite3/prebuilds/win32-x64.node", "native fixture"],
    ["node_modules/better-sqlite3/LICENSE", "MIT fixture"],
    ["node_modules/web-streams-polyfill/package.json", "{}"],
    ["node_modules/web-streams-polyfill/LICENSE", "MIT fixture"],
    [
      "node_modules/web-streams-polyfill/dist/ponyfill.es2018.js",
      "runtime fixture",
    ],
  ]) {
    const target = path.join(asarRoot, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, contents);
  }
  await require("@electron/asar").createPackage(
    asarRoot,
    path.join(resources, "app.asar"),
  );
  // Structural fixtures only. Real executable loading is a separate installed
  // Windows gate; a two-byte MZ fixture does not establish PE validity.
  for (const file of files) {
    const target = path.join(resources, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(
      target,
      file.endsWith(".exe") ? "MZunit-fixture" : "structural unit fixture",
    );
  }
  const context = { electronPlatformName: "win32", appOutDir: root };
  // The production hook verifies the exact source-built FFmpeg bytes when present.
  // Exercise that real branch in hosted CI; the other resources remain structural fixtures.
  const projectRoot = path.resolve(__dirname, "..");
  const sourceBuild = await require("../scripts/ffmpeg/verify-build").verifyFfmpegBuild({ root: projectRoot });
  if (sourceBuild) {
    for (const file of ["ffmpeg.exe", "ffprobe.exe", "FFmpeg-BUILD.json", "FFmpeg-x264-LICENSE.txt", "FFmpeg-x265-LICENSE.txt", "FFmpeg-LICENSE.txt", "FFmpeg-SOURCE.txt"]) {
      await fs.copyFile(path.join(projectRoot, "bin", file), path.join(resources, "bin", file));
    }
    await afterPack(context);
    for (const file of ["FFmpeg-BUILD.json", "FFmpeg-x264-LICENSE.txt", "FFmpeg-x265-LICENSE.txt"]) {
      const target = path.join(resources, "bin", file);
      await fs.rm(target);
      await assert.rejects(afterPack(context), /Packaged FFmpeg source provenance or license file is missing/);
      await fs.copyFile(path.join(projectRoot, "bin", file), target);
    }
    const manifestPath = path.join(resources, "bin", "FFmpeg-BUILD.json");
    const modified = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    modified.sources.correspondingSourceSha256 = "0".repeat(64);
    await fs.writeFile(manifestPath, JSON.stringify(modified));
    await assert.rejects(afterPack(context), /Packaged FFmpeg source provenance does not match/);
    await fs.copyFile(path.join(projectRoot, "bin", "FFmpeg-BUILD.json"), manifestPath);
    const binary = path.join(resources, "bin", "ffmpeg.exe");
    await fs.appendFile(binary, "tampered");
    await assert.rejects(afterPack(context), /Packaged ffmpeg\.exe differs from the source-verified build/);
    await fs.copyFile(path.join(projectRoot, "bin", "ffmpeg.exe"), binary);
  }
  await afterPack(context);
  // Regression for the startup failure: the actual packaged module is required.
  const omitted=path.join(asarRoot,"src/extension/site-downloads.js");
  const original=await fs.readFile(omitted);
  await fs.rm(omitted);
  await require("@electron/asar").createPackage(asarRoot,path.join(resources,"app.asar"));
  await assert.rejects(afterPack(context), /runtime dependency missing: src\/extension\/site-downloads\.js/);
  await fs.writeFile(omitted,original);
  await require("@electron/asar").createPackage(asarRoot,path.join(resources,"app.asar"));
  await fs.rm(path.join(localeDir, "ar.pak"));
  await assert.rejects(
    afterPack(context),
    /do not cover Downbound's ar interface language/,
  );
  await fs.writeFile(path.join(localeDir, "ar.pak"), "locale fixture");
  for (const file of ["bin/Downbound.NetworkGuard.exe", ...files.slice(-3)]) {
    const target = path.join(resources, file),
      body = await fs.readFile(target);
    await fs.rm(target);
    await assert.rejects(afterPack(context), /Packaged resource missing/);
    await fs.writeFile(target, body);
  }
  await fs.writeFile(
    path.join(resources, "bin/Downbound.NativeHost.exe"),
    "invalid header",
  );
  await assert.rejects(afterPack(context), /Not a real Windows executable/);
});

test("release checksums stream file contents and exclude their own output", async (t) => {
  const { writeChecksums } = require("../scripts/checksums");
  const dir = await temporary(t);
  const content = Buffer.alloc(1024 * 1024, 42);
  await fs.writeFile(path.join(dir, "Downbound Setup.exe"), content);
  await fs.writeFile(path.join(dir, "SHA256SUMS.txt"), "old data");
  await fs.mkdir(path.join(dir, "folder"));
  const expected = createHash("sha256").update(content).digest("hex");
  const lines = await writeChecksums(dir);
  assert.deepEqual(lines, [`${expected}  Downbound Setup.exe`]);
  assert.equal(
    await fs.readFile(path.join(dir, "SHA256SUMS.txt"), "utf8"),
    lines[0] + "\n",
  );
});

test("the release packages the NSIS Setup EXE and verifies the installed application", async () => {
  const version = require("../package.json").version;
  assert.equal(require("../package-lock.json").version, version);
  for (const file of [
    "src/extension/manifest.json",
    "src/extension/manifest-firefox.json",
  ]) {
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(manifest.version, version.replace(/-rc\.(\d+)$/, ".$1"));
  }
  const config = await fs.readFile("electron-builder.yml", "utf8");
  assert.match(config, /- target: nsis\s+arch: \[x64\]/);
  assert.doesNotMatch(config, /- target: (portable|msi)/);
  const installTest = await fs.readFile("scripts/windows/test-installers.ps1", "utf8");
  assert.match(installTest, /Self-Test \$installedExe 'exe-first-install'/);
  assert.match(installTest, /Wait-ProductRemoved \$installedExe/);
  assert.doesNotMatch(installTest, /portable-first-launch|Installing the actual MSI package/);
  const assembly = await fs.readFile("scripts/windows/assemble-release.ps1", "utf8");
  assert.doesNotMatch(assembly, /Downbound Setup\.msi|Windows-test-evidence\.zip/);
  assert.match(assembly, /portable-release-report\.json/);
  assert.match(assembly, /release-assets\/Downbound\.Portable\.exe/);
  assert.match(assembly, /release-assets\/Downbound\.Setup\.exe/);
  assert.match(assembly, /node scripts\/write-update-metadata\.js release-assets/);
});

test("Windows packages carry the GitHub updater feed metadata used by the NSIS channel", async () => {
  const config = await fs.readFile("electron-builder.yml", "utf8");
  assert.match(config, /owner: 777world\s+repo: Downbound\s+releaseType: release/);
  assert.doesNotMatch(config, /^publish: null\s*$/m);
  assert.match(config, /downbound-github-updates/);
});

test("update metadata names the public installer and uses its exact bytes", async (t) => {
  const { updateMetadata, installerName } = require("../scripts/write-update-metadata");
  const { verifyReleaseAssets } = require("../scripts/verify-release-assets");
  const { parseUpdateInfo } = require("electron-updater/out/providers/Provider");
  const dir = await temporary(t);
  const installer = Buffer.from("fixture installer");
  await fs.writeFile(path.join(dir, installerName), installer);
  const digest = createHash("sha512").update(installer).digest("base64");
  const contents = await updateMetadata(dir, "2.6.1");
  const metadata = parseUpdateInfo(contents, "latest.yml", new URL("https://github.com/777world/Downbound/releases/download/v2.6.1/latest.yml"));
  assert.equal(metadata.version, "2.6.1");
  assert.deepEqual(metadata.files, [{ url: installerName, sha512: digest, size: installer.length }]);
  await fs.writeFile(path.join(dir, "latest.yml"), contents);
  const asset = (name, bytes) => ({
    name,
    label: name,
    state: "uploaded",
    digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  });
  const source = "verified-source";
  const tag = "v2.6.1";
  const release = {
    tag_name: tag,
    target_commitish: source,
    draft: true,
    prerelease: false,
    assets: [asset(installerName, installer), asset("latest.yml", contents)],
  };
  assert.equal(await verifyReleaseAssets(release, dir, { source, tag }), 2);
  assert.equal(await verifyReleaseAssets({ ...release, tag_name: "downbound", body: "Build version: 2.6.1" }, dir, { source, tag: "downbound" }), 2);
  await assert.rejects(verifyReleaseAssets({ ...release, tag_name: "downbound", body: "No version" }, dir, { source, tag: "downbound" }), /valid build version/);
  release.assets[0].name = "Downbound-Setup.exe";
  await assert.rejects(verifyReleaseAssets(release, dir, { source, tag }), /public update path/);
  await assert.rejects(updateMetadata(dir, "2.6.1-beta.1"));
});

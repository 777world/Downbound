const fs = require("node:fs/promises");
const path = require("node:path");
module.exports = async (context) => {
  if (context.electronPlatformName !== "win32") return;
  const resources = path.join(context.appOutDir, "resources");
  const packagedLocales = await fs.readdir(
    path.join(context.appOutDir, "locales"),
  );
  const localeNames = packagedLocales
    .filter((file) => file.toLowerCase().endsWith(".pak"))
    .map((file) => path.basename(file, ".pak").toLowerCase());
  for (const { code } of require("../src/shared/languages.json")) {
    const language = code.toLowerCase().replaceAll("_", "-");
    const hasMatchingChromiumLocale = localeNames.some(
      (locale) =>
        locale === language ||
        locale.startsWith(`${language}-`) ||
        language.startsWith(`${locale}-`),
    );
    if (!hasMatchingChromiumLocale)
      throw new Error(
        `Packaged Electron locales do not cover Downbound's ${code} interface language`,
      );
  }
  let updaterConfig;
  try {
    updaterConfig = await fs.readFile(
      path.join(resources, "app-update.yml"),
      "utf8",
    );
  } catch (error) {
    // MSI-only and portable-only builds do not produce updater metadata.
    // When NSIS is among the requested targets, electron-builder adds it and
    // the generated owner/repository must match the public release feed.
    if (error.code !== "ENOENT") throw error;
  }
  if (
    updaterConfig &&
    (!/^provider:\s*github\s*$/m.test(updaterConfig) ||
      !/^owner:\s*777world\s*$/m.test(updaterConfig) ||
      !/^repo:\s*Downbound\s*$/m.test(updaterConfig))
  )
    throw new Error(
      "Packaged updater configuration does not point to the public 777world/Downbound release feed",
    );
  const asar = require("@electron/asar");
  const appAsar = path.join(resources, "app.asar");
  asar.uncache(appAsar);
  const packagedFiles = asar
    .listPackage(appAsar)
    .map((file) =>
      file
        .replaceAll("\\", "/")
        .split("/")
        .filter(Boolean)
        .join("/"),
    );
  const compilerOutput = /^node_modules\/(?:ssh2\/lib\/protocol\/crypto|cpu-features)\/build\/.*\.(?:iobj|ipdb|lib|exp|obj|pdb|ilk)$/i;
  if (packagedFiles.some(file => compilerOutput.test(file)))
    throw new Error("Packaged native compiler intermediates are not runtime dependencies");
  const requiredRuntimeFiles = [
    "node_modules/better-sqlite3/prebuilds/win32-x64.node",
    "node_modules/web-streams-polyfill/dist/ponyfill.es2018.js",
    "src/extension/social-links.js",
    "src/extension/site-downloads.js",
    "src/main/media/MediaDetector.js",
  ];
  for (const file of requiredRuntimeFiles) {
    if (!packagedFiles.includes(file))
      throw new Error(`Packaged production runtime dependency missing: ${file}`);
  }
  if (
    packagedFiles.some((file) =>
      file.startsWith("node_modules/better-sqlite3/deps/"),
    )
  )
    throw new Error("Packaged SQLite build sources are not needed at runtime");
  const sqlitePrebuilds = packagedFiles.filter((file) =>
    file.startsWith("node_modules/better-sqlite3/prebuilds/"),
  );
  if (
    sqlitePrebuilds.some(
      (file) =>
        file !== "node_modules/better-sqlite3/prebuilds/win32-x64.node",
    )
  )
    throw new Error("Packaged SQLite contains prebuilds for other platforms");
  if (
    packagedFiles.some(
      (file) => file.startsWith("node_modules/") && file.endsWith(".map"),
    )
  )
    throw new Error("Packaged production dependencies contain source maps");
  for (const bundledAsset of ["assets/icon.png", "assets/tray-icon.png"]) {
    try {
      await asar.extractFile(appAsar, bundledAsset.replaceAll("/", path.sep));
    } catch {
      throw new Error("Packaged official Downbound icon/tray is missing: " + bundledAsset);
    }
  }
  for (const file of [path.join("dist-renderer", "fonts", "OFL-Cairo.txt")]) {
    try {
      await asar.extractFile(appAsar, file);
    } catch {
      throw new Error(`Packaged resource missing from app.asar: ${file}`);
    }
  }
  const rendererContents = await asar.extractFile(
    appAsar,
    path.join("dist-renderer", "index.html"),
  );
  const cssFile = rendererContents
    .toString("utf8")
    .match(/assets\/index-[^"']+\.css/);
  if (!cssFile) throw new Error("Packaged renderer stylesheet is missing");
  const cssContents = await asar.extractFile(
    appAsar,
    path.join("dist-renderer", cssFile[0].replaceAll("/", path.sep)),
  );
  const fontName = cssContents
    .toString("utf8")
    .match(/Cairo-Variable-[^"')]+\.ttf/);
  if (!fontName)
    throw new Error("Packaged Cairo font reference is missing from renderer");
  await asar.extractFile(
    appAsar,
    path.join("dist-renderer", "assets", fontName[0]),
  );
  for (const file of [
    "bin/ffmpeg.exe",
    "bin/ffprobe.exe",
    "bin/Downbound.NativeHost.exe",
    "bin/Downbound.SparseFile.exe",
    "bin/Downbound.NetworkGuard.exe",
    "bin/Downbound.Supervisor.exe",
    "supervisor-icon.ico",
    "bin/FFmpeg-LICENSE.txt",
    "bin/FFmpeg-SOURCE.txt",
    "native-host/native-host.js",
    "native-host/DesktopExitMarker.js",
    "native-host/node_modules/ws/index.js",
    "native-host/node_modules/ws/lib/websocket.js",
    "extension/chromium/manifest.json",
    "extension/firefox/manifest.json",
    "app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node",
    "app.asar.unpacked/node_modules/node-datachannel/build/Release/node_datachannel.node",
    "app.asar.unpacked/node_modules/utp-native/prebuilds/win32-x64/node.napi.node",
  ])
    await fs.access(path.join(resources, file)).catch(() => {
      throw new Error(`Packaged resource missing: ${file}`);
    });
  const sourceBuild = await require("./ffmpeg/verify-build").verifyFfmpegBuild({
    root: path.resolve(__dirname, ".."),
  });
  if (sourceBuild) {
    for (const file of [
      "bin/FFmpeg-BUILD.json",
      "bin/FFmpeg-x264-LICENSE.txt",
      "bin/FFmpeg-x265-LICENSE.txt",
    ]) {
      await fs.access(path.join(resources, file)).catch(() => {
        throw new Error(`Packaged FFmpeg source provenance or license file is missing: ${file}`);
      });
    }
    const packagedBuild = JSON.parse(
      await fs.readFile(path.join(resources, "bin", "FFmpeg-BUILD.json"), "utf8"),
    );
    if (packagedBuild.sources?.correspondingSourceSha256 !== sourceBuild.sources.correspondingSourceSha256)
      throw new Error("Packaged FFmpeg source provenance does not match the tested build.");
    for (const [name, expected] of [["ffmpeg.exe", sourceBuild.ffmpeg.sha256], ["ffprobe.exe", sourceBuild.ffprobe.sha256]]) {
      const actual = require("node:crypto").createHash("sha256")
        .update(await fs.readFile(path.join(resources, "bin", name)))
        .digest("hex");
      if (actual !== expected) throw new Error(`Packaged ${name} differs from the source-verified build.`);
    }
  }
  for (const file of [
    "ffmpeg.exe",
    "ffprobe.exe",
    "Downbound.NativeHost.exe",
    "Downbound.SparseFile.exe",
    "Downbound.NetworkGuard.exe",
    "Downbound.Supervisor.exe",
  ]) {
    const handle = await fs.open(path.join(resources, "bin", file), "r");
    try {
      const prefix = Buffer.alloc(2);
      await handle.read(prefix, 0, 2, 0);
      if (prefix.toString() !== "MZ")
        throw new Error(`Not a real Windows executable: ${file}`);
    } finally {
      await handle.close();
    }
  }
};

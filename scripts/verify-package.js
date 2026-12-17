const fs = require("node:fs/promises");
const path = require("node:path");
module.exports = async (context) => {
  const root = context.packager.projectDir;
  const platform = context.electronPlatformName;
  const { verifyFfmpegBuild } = require("./ffmpeg/verify-build");
  if (platform === "win32" && context.packager.platformSpecificBuildOptions?.signAndEditExecutable === false)
    throw new Error("Windows builds must retain executable resource editing; use signExecutable:false to disable signing only.");
  const required = [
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
    "dist-extension/chromium/manifest.json",
    "dist-extension/chromium/social-hydration-main.js",
    "dist-extension/firefox/manifest.json",
  ];
  if (platform === "win32")
    required.push(
      "assets/icon.ico",
      "assets/installerHeader.bmp",
      "assets/installerSidebar.bmp",
      "bin/ffmpeg.exe",
      "bin/ffprobe.exe",
      "bin/Downbound.NativeHost.exe",
      "bin/Downbound.SparseFile.exe",
      "bin/Downbound.NetworkGuard.exe",
      "bin/Downbound.Supervisor.exe",
      "bin/FFmpeg-LICENSE.txt",
      "bin/FFmpeg-SOURCE.txt",
      "node_modules/utp-native/prebuilds/win32-x64/node.napi.node",
    );
  else if (platform === "linux")
    required.push("bin/ffmpeg", "bin/ffprobe");
  else required.push("bin/ffmpeg", "bin/ffprobe");
  for (const file of required)
    await fs.access(path.join(root, file)).catch(() => {
      throw new Error(
        `Required packaged resource missing: ${file}. Run npm run prepare:tools and build the renderer/extensions first.`,
      );
    });
  const rendererFiles = await fs.readdir(
    path.join(root, "dist-renderer", "assets"),
  );
  if (!rendererFiles.some((file) => /^Cairo-Variable-.*\.ttf$/i.test(file)))
    throw new Error("Required packaged resource missing: bundled Cairo font");
  if (!rendererFiles.some((file) => /^Inter-Variable-.*\.ttf$/i.test(file)))
    throw new Error("Required packaged resource missing: bundled Inter font");
  if (platform === "win32") {
    const { createHash } = require("node:crypto");
    const tools = require("../src/shared/tools-manifest.json");
    const sourceBuild = await verifyFfmpegBuild({ root });
    if (sourceBuild) {
      for (const file of [
        "bin/FFmpeg-BUILD.json",
        "bin/FFmpeg-x264-LICENSE.txt",
        "bin/FFmpeg-x265-LICENSE.txt",
      ]) {
        await fs.access(path.join(root, file)).catch(() => {
          throw new Error(`Refusing Windows packaging: required FFmpeg provenance or license file is missing: ${file}.`);
        });
      }
    }
    for (const item of [
      ...tools.ffmpeg.assets["win32-x64"],
    ]) {
      const filename = item.output || item.name;
      const hash = createHash("sha256")
        .update(await fs.readFile(path.join(root, "bin", filename)))
        .digest("hex");
      const expected = sourceBuild
        ? (filename === "ffmpeg.exe" ? sourceBuild.ffmpeg.sha256 : sourceBuild.ffprobe.sha256)
        : item.sha256;
      if (hash !== expected)
        throw new Error(
          `Refusing Windows packaging: checksum mismatch for ${filename}.`,
        );
    }
    // Run only after the executable's pinned digest has been checked.
    // The Windows release builder itself is Windows-only.
    if (process.platform === "win32") {
      const { verifyLiveRecordingProtocols } = require("./ffmpeg/verify-live-protocols");
      await verifyLiveRecordingProtocols(path.join(root, "bin"));
    }
  }
};

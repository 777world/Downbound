const { prepareFfmpeg } = require("./download-tools");
(async () => {
  await prepareFfmpeg();
  console.log(
    "Prepared verified FFmpeg tools. yt-dlp is installed on demand from Settings or Media Studio.",
  );
  if (process.platform === "win32")
    require("node:child_process").execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        require("node:path").join(__dirname, "windows/build-native-host.ps1"),
      ],
      { stdio: "inherit" },
    );
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");

const scripts = {
  queue: "scripts/test-queue-ui.js",
  full: "scripts/test-ui.js",
};
const script = scripts[process.argv[2]];
if (!script) {
  console.error("Choose queue or full.");
  process.exit(1);
}

const root = path.resolve(__dirname, "..");
process.chdir(root);
process.env.DOWNBOUND_WEB_PREVIEW = "1";
process.env.DOWNBOUND_UI_RUN_ID = randomUUID().replaceAll("-", "");
process.env.DOWNBOUND_UI_DATA_ROOT = path.join(os.tmpdir(), "downbound-ui", process.env.DOWNBOUND_UI_RUN_ID);
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(path.join(root, ".playwright"))) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(root, ".playwright");
}

(async () => {
  const cleanup = [];
  let server;
  delete process.env.DOWNBOUND_UI_MEDIA_FIXTURE;
  try {
    if (process.argv[2] === "full") {
      const { mediaFixture } = require("../tests/media-fixture");
      const media = await mediaFixture({
        after: fn => cleanup.push(fn),
        skip: reason => { throw new Error(reason); },
      });
      process.env.DOWNBOUND_UI_MEDIA_FIXTURE = media.server.url + "/watch.html";
    }
    const { build, preview } = await import("vite");
    // Serve a production-compiled renderer from this run's isolated directory.
    // Do not overwrite dist-renderer or ship the test bridge in the application.
    const outDir = path.join(process.env.DOWNBOUND_UI_DATA_ROOT, "renderer");
    await build({build:{outDir,emptyOutDir:false}});
    server = await preview({build:{outDir},preview:{host:"127.0.0.1",port:0,strictPort:false}});
    const port = server.httpServer.address().port;
    const env = { ...process.env, DOWNBOUND_UI_COMPILED:"1", DOWNBOUND_PREVIEW_URL: "http://127.0.0.1:" + port };
    process.exitCode = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script], { env, stdio: "inherit" });
      child.once("error", reject);
      child.once("exit", code => resolve(code ?? 1));
    });
  } finally {
    try {
      await server?.close();
    } finally {
      for (const fn of cleanup.reverse()) await fn();
      delete process.env.DOWNBOUND_UI_MEDIA_FIXTURE;
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { startFaultServer } = require("./helpers/fault-server");
const { runDownload } = require("../src/main/cli/download");
const { parseCommand } = require("../src/main/cli/arguments");
const {
  lockDestination,
  resolveDestination,
} = require("../src/main/cli/workspace");
const entry = path.resolve(__dirname, "../src/main/cli/main.js");
const exec = promisify(execFile);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const fixtureDigest = (size) => {
  const payload = Buffer.alloc(size);
  for (let index = 0; index < size; index++) payload[index] = index % 251;
  return sha256(payload);
};

async function command(args) {
  try {
    const { stdout, stderr } = await exec(
      process.execPath,
      [entry, ...args, "--json"],
      { timeout: 20000, windowsHide: true },
    );
    assert.equal(stderr, "");
    return {
      code: 0,
      rows: stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line)),
    };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return {
      code: error.code,
      rows: error.stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line)),
    };
  }
}

async function destination(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-terminal-"));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  return { dir, output: path.join(dir, "test payload") };
}

test("CLI makes a real transfer, verifies SHA-256 and preserves the exact output filename", async (t) => {
  const { dir, output } = await destination(t);
  const origin = await startFaultServer(t, {
    size: 2 * 1024 * 1024,
    contentType: "application/zip",
  });
  const url = origin.url + "/data.zip?private=fixture-secret";
  const expected = fixtureDigest(2 * 1024 * 1024);
  const result = await command([
    "get",
    url,
    "--output",
    output,
    "--sha256",
    expected,
    "--connections",
    "2",
  ]);
  assert.equal(result.code, 0);
  assert.equal(result.rows.at(-1).event, "completed");
  assert.equal(result.rows.at(-1).downloadedBytes, 2 * 1024 * 1024);
  assert.equal(sha256(await fs.readFile(output)), expected);
  assert.deepEqual(await fs.readdir(dir), [path.basename(output)]);
  assert.doesNotMatch(JSON.stringify(result.rows), /fixture-secret/);
  const requests = origin.state.requests;
  const collision = await command(["get", url, "--output", output]);
  assert.equal(collision.rows.at(-1).code, "DESTINATION_EXISTS");
  assert.equal(origin.state.requests, requests);
  assert.equal(
    (await command(["inspect", "--output", output])).rows.at(-1).state,
    "present",
  );
});

test(
  "CLI holds a destination lock, checkpoints an interruption and resumes from disk",
  { timeout: 15000 },
  async (t) => {
    const { dir, output } = await destination(t);
    const size = 4 * 1024 * 1024;
    const origin = await startFaultServer(t, {
      size,
      perConnectionBytesPerSecond: 256 * 1024,
    });
    const url = origin.url + "/data.bin?private=fixture-secret";
    const expected = fixtureDigest(size);
    const args = [
      url,
      "--output",
      output,
      "--sha256",
      expected,
      "--connections",
      "2",
    ];
    const controller = new AbortController();
    let seenProgress;
    const receiving = new Promise((resolve) => {
      seenProgress = resolve;
    });
    const first = runDownload(
      parseCommand(["get", ...args]),
      controller.signal,
      (update) => {
        if (update.downloadedBytes >= 1024 * 1024) seenProgress();
      },
    );
    try {
      await Promise.race([
        receiving,
        first.then(() => {
          throw new Error("Expected an active transfer");
        }),
      ]);
      const competing = await command(["get", ...args]);
      assert.equal(competing.rows.at(-1).code, "DESTINATION_BUSY");
      controller.abort();
      const paused = await first;
      assert.equal(paused.event, "paused");
      assert.ok(paused.downloadedBytes > 0 && paused.downloadedBytes < size);
      const [work] = await fs.readdir(dir);
      const entries = await fs.readdir(path.join(dir, work));
      assert.equal(entries.includes("writer.lock"), false);
      const checkpoint = await fs.readFile(
        path.join(
          dir,
          work,
          entries.find((name) => name.endsWith(".json")),
        ),
        "utf8",
      );
      assert.doesNotMatch(checkpoint, /fixture-secret/);
      assert.equal(
        (await command(["inspect", "--output", output])).rows.at(-1)
          .downloadedBytes,
        paused.downloadedBytes,
      );
      // Keep the same resource identity while removing the artificial rate limit.
      origin.settings.perConnectionBytesPerSecond = 0;
      const sentBeforeResume = origin.state.bytesWritten;
      const resumed = await command(["resume", ...args]);
      assert.equal(resumed.rows.at(-1).event, "completed");
      assert.equal(sha256(await fs.readFile(output)), expected);
      assert.ok(
        origin.state.bytesWritten - sentBeforeResume < size,
        "resumed transfer must retain saved bytes",
      );
    } finally {
      controller.abort();
      await Promise.allSettled([first]);
    }
  },
);

test("CLI returns structured validation and integrity errors without echoing the source URL", async (t) => {
  const { dir, output } = await destination(t);
  const invalid = await command([
    "get",
    "https://user:secret@example.org/file",
    "--output",
    output,
  ]);
  assert.equal(invalid.code, 2);
  assert.equal(invalid.rows.at(-1).code, "USAGE");
  assert.doesNotMatch(JSON.stringify(invalid.rows), /secret|example\.org/);
  const origin = await startFaultServer(t, { size: 256 * 1024 });
  const failed = await command([
    "get",
    origin.url + "/file.bin?secret=token",
    "--output",
    output,
    "--sha256",
    "0".repeat(64),
  ]);
  assert.equal(failed.code, 1);
  assert.equal(failed.rows.at(-1).code, "CHECKSUM_MISMATCH");
  assert.doesNotMatch(JSON.stringify(failed.rows), /token|127\.0\.0\.1/);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("CLI acquires the lock when a previous writer removes the empty workspace during handoff", async (t) => {
  const { dir, output } = await destination(t);
  const workspace = await resolveDestination(output);
  const open = fs.open;
  let attempts = 0;
  t.mock.method(fs, "open", async (file, ...args) => {
    if (file === workspace.lock && ++attempts === 1)
      await fs.rmdir(workspace.work);
    return open(file, ...args);
  });
  const release = await lockDestination(workspace);
  try {
    assert.equal(attempts, 2);
    assert.equal(
      await fs.readFile(workspace.lock, "utf8"),
      String(process.pid),
    );
  } finally {
    await release();
  }
  assert.deepEqual(await fs.readdir(dir), []);
});

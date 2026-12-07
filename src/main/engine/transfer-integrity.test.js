const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { publishFile, validateRepresentation } = require("./transfer-integrity");

const originalChecksum = "a".repeat(64);
const originalDigest = `sha-256=:${Buffer.from(originalChecksum, "hex").toString("base64")}:`;

function response(headers = {}, statusCode = 206) {
  return {
    headers,
    statusCode,
    destroyed: false,
    destroy() {
      this.destroyed = true;
    },
  };
}

test("a range response cannot omit the checksum used to identify its source", () => {
  const range = response();
  assert.throws(
    () =>
      validateRepresentation(range, {
        etag: null,
        sha256: originalChecksum,
        responseChecksum: true,
      }),
    (error) => error.code === "SOURCE_CHANGED",
  );
  assert.equal(range.destroyed, true);
});

test("a range response with the matching representation digest is accepted", () => {
  const range = response({ "repr-digest": originalDigest });
  assert.doesNotThrow(() =>
    validateRepresentation(range, {
      etag: null,
      sha256: originalChecksum,
      responseChecksum: true,
    }),
  );
  assert.equal(range.destroyed, false);
});

test("a range response with a changed representation digest is rejected", () => {
  const changedChecksum = "b".repeat(64);
  const changedDigest = `sha-256=:${Buffer.from(changedChecksum, "hex").toString("base64")}:`;
  const range = response({ "repr-digest": changedDigest });
  assert.throws(
    () =>
      validateRepresentation(range, {
        etag: null,
        sha256: originalChecksum,
        responseChecksum: true,
      }),
    (error) => error.code === "SOURCE_CHANGED",
  );
  assert.equal(range.destroyed, true);
});

test("file publication copies when hard links are unavailable", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-publish-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source.bin");
  const target = path.join(directory, "published.bin");
  const bytes = Buffer.from("verified output bytes");
  await fs.writeFile(source, bytes);
  t.mock.method(fs, "link", async () => {
    throw Object.assign(new Error("hard links are denied"), { code: "EPERM" });
  });

  await publishFile(source, target, "hardlink-denied");

  assert.deepEqual(await fs.readFile(target), bytes);
  assert.deepEqual(await fs.readFile(source), bytes);
});

test("exclusive fallback preserves a destination created during publication", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-publish-race-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source.bin");
  const target = path.join(directory, "published.bin");
  await fs.writeFile(source, "new output");
  t.mock.method(fs, "link", async () => {
    await fs.writeFile(target, "existing output");
    throw Object.assign(new Error("hard links are unavailable"), {
      code: "EPERM",
    });
  });

  await assert.rejects(publishFile(source, target, "destination-race"), {
    code: "EEXIST",
  });
  assert.equal(await fs.readFile(target, "utf8"), "existing output");
});

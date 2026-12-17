const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { publishFile, validateRepresentation, verifyChecksum } = require("./transfer-integrity");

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

test("checksum verification handles empty files, buffer boundaries and final short reads", async (t) => {
  const { createHash } = require("node:crypto");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-hash-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "input.bin");
  for (const size of [0, 1, 1024 * 1024, 1024 * 1024 + 17, 3 * 1024 * 1024 + 9]) {
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < size; i++) bytes[i] = i % 251;
    await fs.writeFile(file, bytes);
    const hash = createHash("sha256").update(bytes).digest("hex");
    await verifyChecksum(file, hash);
    await assert.rejects(verifyChecksum(file, "0".repeat(64)), { code: "CHECKSUM_MISMATCH" });
  }
});

test("checksum verification aborts before opening a file and skips absent digests", async () => {
  const missing = path.join(os.tmpdir(), "downbound-missing-" + require("node:crypto").randomUUID());
  const signal = AbortSignal.abort(new Error("cancelled"));
  await assert.rejects(verifyChecksum(missing, "a".repeat(64), signal), { name: "AbortError", code: "ABORT_ERR" });
  await verifyChecksum(missing, null, signal);
});

test("short reads use one buffer, and cancellation during a read closes the handle", async (t) => {
  const { createHash } = require("node:crypto");
  const bytes = Buffer.from("short-read fixture");
  const expected = createHash("sha256").update(bytes).digest("hex");
  let offset = 0, closes = 0, firstBuffer;
  const controller = new AbortController();
  let abortDuringRead = false;
  t.mock.method(fs, "open", async () => ({
    async read(buffer, start, length, position) {
      assert.equal(start, 0);
      assert.equal(position, null);
      assert.equal(length, buffer.length);
      if (!firstBuffer) firstBuffer = buffer;
      else assert.equal(buffer, firstBuffer);
      const count = Math.min(3, bytes.length - offset);
      bytes.copy(buffer, 0, offset, offset + count);
      offset += count;
      if (abortDuringRead) controller.abort();
      return { bytesRead: count, buffer };
    },
    async close() { closes++; },
  }));
  await verifyChecksum("fixture", expected);
  assert.equal(closes, 1);
  offset = 0; firstBuffer = undefined; abortDuringRead = true;
  await assert.rejects(verifyChecksum("fixture", expected, controller.signal), { code: "ABORT_ERR" });
  assert.equal(closes, 2);
});

test("publication rejects non-regular sources before creating an output", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-publish-directory-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, "folder");
  const target = path.join(dir, "output");
  await fs.mkdir(source);
  await assert.rejects(publishFile(source,target,"directory"), {code:"UNSAFE_SOURCE"});
  await assert.rejects(fs.lstat(target), {code:"ENOENT"});
});

test("exclusive copy refuses a replaced source before opening the destination", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-publish-source-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir,"source.bin"), target = path.join(dir,"output.bin");
  await fs.writeFile(source,"verified");
  const open = fs.open.bind(fs);
  t.mock.method(fs,"open",async(file,...args)=>{
    if(file===source){
      await fs.rename(source,source+".original");
      await fs.writeFile(source,"untrusted replacement");
    }
    return open(file,...args);
  });
  await assert.rejects(publishFile(source,target,"swapped",{copy:true}),{code:"SOURCE_CHANGED"});
  await assert.rejects(fs.lstat(target),{code:"ENOENT"});
  assert.equal(await fs.readFile(source+".original","utf8"),"verified");
});

test("copy flushes the original handle and preserves a substituted destination", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-publish-output-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir,"source.bin"), target = path.join(dir,"output.bin");
  await fs.writeFile(source,"verified bytes");
  const open = fs.open.bind(fs);
  let reopened = false;
  t.mock.method(fs,"open",async(file,...args)=>{
    if(file===target && args[0]!=="wx") reopened=true;
    const handle=await open(file,...args);
    if(file===target && args[0]==="wx"){
      const sync=handle.sync.bind(handle);
      handle.sync=async()=>{
        await sync();
        await fs.rename(target,target+".original");
        await fs.writeFile(target,"independent file");
      };
    }
    return handle;
  });
  await assert.rejects(publishFile(source,target,"output-swapped",{copy:true}),{code:"OUTPUT_CHANGED"});
  assert.equal(reopened,false);
  assert.equal(await fs.readFile(target,"utf8"),"independent file");
  assert.equal(await fs.readFile(target+".original","utf8"),"verified bytes");
});

test("exclusive copy handles short writes and cleans a failed partial without deleting its source", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-publish-short-write-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir,"source.bin"), target = path.join(dir,"output.bin");
  const bytes=Buffer.from("a known exact payload");
  await fs.writeFile(source,bytes);
  const open=fs.open.bind(fs);
  let fail=false;
  t.mock.method(fs,"open",async(file,...args)=>{
    const handle=await open(file,...args);
    if(file===target && args[0]==="wx"){
      const write=handle.write.bind(handle);
      handle.write=async(buffer,offset,length,position)=>{
        if(fail && offset>0)throw Object.assign(Error("fixture disk full"),{code:"ENOSPC"});
        return write(buffer,offset,Math.min(3,length),position);
      };
    }
    return handle;
  });
  await publishFile(source,target,"short",{copy:true});
  assert.deepEqual(await fs.readFile(target),bytes);
  await fs.unlink(target);
  fail=true;
  await assert.rejects(publishFile(source,target,"failed",{copy:true}),{code:"ENOSPC"});
  await assert.rejects(fs.lstat(target),{code:"ENOENT"});
  assert.deepEqual(await fs.readFile(source),bytes);
});

test("publication reports hard-link and copy progress up to the final size", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-publish-progress-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, "source.bin");
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 17, 5);
  await fs.writeFile(source, bytes);
  const hardlinkEvents = [];
  const linked = path.join(dir, "linked.bin");
  await publishFile(source, linked, "hardlink-progress", {
    onProgress: (copied, size) => hardlinkEvents.push([copied, size]),
  });
  assert.deepEqual(hardlinkEvents, [[bytes.length, bytes.length]]);

  const copyEvents = [];
  const copied = path.join(dir, "copied.bin");
  await publishFile(source, copied, "copy-progress", {
    copy: true,
    onProgress: (done, size) => copyEvents.push([done, size]),
  });
  assert.ok(copyEvents.length >= 2, "large copies report intermediate progress");
  for (let index = 0; index < copyEvents.length; index++) {
    const [done, size] = copyEvents[index];
    assert.equal(size, bytes.length);
    assert.ok(done > 0 && done <= size);
    if (index > 0) assert.ok(done > copyEvents[index - 1][0]);
  }
  assert.deepEqual(copyEvents.at(-1), [bytes.length, bytes.length]);
  assert.deepEqual(await fs.readFile(copied), bytes);
});

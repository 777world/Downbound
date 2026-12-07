const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Readable, PassThrough, Transform } = require("node:stream");
const { DurablePartials, writeBuffersAt } = require("./durable-partials");
const { PositionedRangeInterruption } = require("./durable-partials");

test("vectored positioned writes continue correctly after a short writev result", async () => {
  const output = Buffer.alloc(20);
  const payload = Buffer.from("hello vectored");
  let calls = 0;
  const handle = {
    async writev(buffers, position) {
      calls++;
      let remaining = 5;
      let bytesWritten = 0;
      for (const buffer of buffers) {
        const length = Math.min(buffer.length, remaining);
        buffer.copy(output, position + bytesWritten, 0, length);
        bytesWritten += length;
        remaining -= length;
        if (!remaining) break;
      }
      return { bytesWritten };
    },
  };

  const written = await writeBuffersAt(
    handle,
    [Buffer.from("hello "), Buffer.from("vectored")],
    2,
  );

  assert.equal(written, payload.length);
  assert.ok(calls > 1);
  assert.deepEqual(output.subarray(2, 2 + payload.length), payload);
});

test("positioned range writes preserve source buffers and exact destination offsets", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-positioned-writev-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const prefix = Buffer.from("prefix:");
  const suffix = Buffer.from(":suffix");
  const payload = Buffer.alloc(900 * 1024);
  for (let index = 0; index < payload.length; index++)
    payload[index] = index % 251;

  const outputPath = path.join(directory, "partial.bin");
  const statePath = path.join(directory, "partial.json");
  await fs.writeFile(
    outputPath,
    Buffer.concat([prefix, Buffer.alloc(payload.length), suffix]),
  );

  const partials = new DurablePartials(
    statePath,
    { url: "https://example.com/media.bin", etag: '"writev-fixture"' },
    1,
    null,
    [{ start: prefix.length, end: prefix.length + payload.length - 1 }],
    "positioned",
  );
  await partials.initialize();

  const chunks = [
    payload.subarray(0, 1),
    payload.subarray(1, 128 * 1024),
    payload.subarray(128 * 1024, 512 * 1024),
    payload.subarray(512 * 1024),
  ];
  await partials.writePositioned(
    outputPath,
    0,
    prefix.length,
    0,
    new AbortController().signal,
    Readable.from(chunks),
    new PassThrough(),
    () => 256 * 1024,
  );

  const actual = await fs.readFile(outputPath);
  assert.deepEqual(actual.subarray(0, prefix.length), prefix);
  assert.deepEqual(
    actual.subarray(prefix.length, prefix.length + payload.length),
    payload,
  );
  assert.deepEqual(
    actual.subarray(prefix.length + payload.length),
    suffix,
  );
  const saved = await DurablePartials.read(statePath);
  assert.equal(saved.offsets[0], payload.length);
});

test("atomic checkpoint retries a transient rename lock without losing the previous state",async t=>{
  const {writeDurable}=require("./durable-partials");
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"checkpoint-lock-"));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const file=path.join(folder,"state.json");
  await fs.writeFile(file,"old");
  const rename=fs.rename;
  let attempts=0;
  t.mock.method(fs,"rename",async (source,target)=>{
    if(target===file && ++attempts<=2){
      assert.equal(await fs.readFile(file,"utf8"),"old");
      throw Object.assign(new Error("Temporary lock"),{code:"EPERM"});
    }
    return rename(source,target);
  });
  await writeDurable(file,"new");
  assert.equal(attempts,3);
  assert.equal(await fs.readFile(file,"utf8"),"new");
});

test("deferred completed ranges publish durable offsets only at the shared final barrier", async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-range-barrier-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"partial"), stateFile=path.join(dir,"state.json");
  const ranges=[{start:0,end:3},{start:4,end:7}];
  const p=new DurablePartials(stateFile,{},2,null,ranges,"positioned");
  await fs.writeFile(file,Buffer.alloc(8));
  await p.initialize();
  await Promise.all([0,1].map(i=>p.writePositioned(file,i,i*4,0,new AbortController().signal,Readable.from([Buffer.from(i?"efgh":"abcd")]),new PassThrough(),undefined,true)));
  assert.deepEqual((await DurablePartials.read(stateFile)).offsets,[0,0]);
  await assert.rejects(p.flushCompletedPositioned(file,[{index:1,start:3,end:7}]));
  assert.deepEqual((await DurablePartials.read(stateFile)).offsets,[0,0]);
  await p.flushCompletedPositioned(file,ranges.map((range,index)=>({...range,index})));
  assert.deepEqual((await DurablePartials.read(stateFile)).offsets,[4,4]);
  assert.equal(await fs.readFile(file,"utf8"),"abcdefgh");
});

test("short positioned ranges still checkpoint before returning",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-short-range-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"partial"),stateFile=path.join(dir,"state.json"),p=new DurablePartials(stateFile,{},1,null,[{start:0,end:7}],"positioned");
  await fs.writeFile(file,Buffer.alloc(8));await p.initialize();
  await p.writePositioned(file,0,0,0,new AbortController().signal,Readable.from([Buffer.from("abcd")]),new PassThrough(),undefined,true);
  assert.deepEqual((await DurablePartials.read(stateFile)).offsets,[4]);
});

test("positioned writes checkpoint queued bytes and the short buffer after a disconnect", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-disconnect-drain-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const output = path.join(directory, "partial");
  const stateFile = path.join(directory, "state.json");
  const payload = Buffer.concat([Buffer.alloc(320 * 1024, 123), Buffer.alloc(150 * 1024, 234)]);
  const range = { start: 0, end: payload.length + 8191 };
  const partials = new DurablePartials(stateFile, {}, 1, null, [range], "positioned");
  const tail = Buffer.alloc(8192, 75);
  await fs.writeFile(output, Buffer.concat([Buffer.alloc(payload.length), tail]));
  await partials.initialize();
  const disconnect = Object.assign(new Error("Connection reset"), { code: "ECONNRESET" });
  const source = Readable.from((async function* () {
    yield payload.subarray(0, 320 * 1024);
    yield payload.subarray(320 * 1024);
    throw disconnect;
  })());

  await assert.rejects(
    partials.writePositioned(output, 0, 0, 0, new AbortController().signal, source, new PassThrough()),
    error => error === disconnect,
  );
  assert.deepEqual((await DurablePartials.read(stateFile)).offsets, [payload.length]);
  assert.deepEqual(await fs.readFile(output), Buffer.concat([payload, tail]));
});

test("a positioned pipeline failure destroys an upstream response that never finishes", {timeout: 2000}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-failed-writer-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const output = path.join(directory, "partial");
  const stateFile = path.join(directory, "state.json");
  const partials = new DurablePartials(stateFile, {}, 1, null, [{start:0,end:7}], "positioned");
  await fs.writeFile(output, Buffer.alloc(8));
  await partials.initialize();
  const source = new PassThrough();
  source.write(Buffer.from("unverified"));
  const invalid = new Error("Response length exceeds the range");
  const meter = new Transform({transform(_data, _encoding, callback) { callback(invalid); }});

  await assert.rejects(
    partials.writePositioned(output, 0, 0, 0, new AbortController().signal, source, meter),
    error => error === invalid,
  );
  assert.equal(source.destroyed, true);
  assert.deepEqual((await DurablePartials.read(stateFile)).offsets, [0]);
  assert.deepEqual(await fs.readFile(output), Buffer.alloc(8));
});
test("fresh positioned allocation has zero durable bytes until payload is flushed",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-zero-allocation-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"partial"),stateFile=path.join(dir,"state.json");
  const ranges=[{start:0,end:4194303},{start:4194304,end:8388607}];
  const p=new DurablePartials(stateFile,{},2,null,ranges,"positioned");
  await p.initialize();
  await p.preparePositioned(file,8388608);
  assert.deepEqual((await DurablePartials.read(stateFile)).offsets,[0,0]);
  assert.equal((await fs.stat(file)).size,8388608);
  await fs.writeFile(file,Buffer.alloc(5,0xff));
  const saved=await DurablePartials.read(stateFile);
  const resumed=new DurablePartials(stateFile,{},2,saved,ranges,"positioned");
  await resumed.preparePositioned(file,8388608);
  assert.deepEqual((await DurablePartials.read(stateFile)).offsets,[0,0]);
  assert.equal(await resumed.restorePositioned(file,0,0,4194304),0);
});

test("a medium positioned download shares a durable checkpoint while ranges remain open", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-medium-commit-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "partial");
  const stateFile = path.join(directory, "state.json");
  const MiB = 1024 * 1024;
  const ranges = [{start:0,end:10*MiB-1},{start:10*MiB,end:20*MiB-1}];
  const partials = new DurablePartials(stateFile,{totalSize:20*MiB},2,null,ranges,"positioned");
  await partials.initialize();
  await partials.preparePositioned(file,20*MiB);
  assert.equal(partials.positionedSparse,false);
  const source = new PassThrough();
  let reportCheckpoint;
  const checkpoint = new Promise(resolve => { reportCheckpoint = resolve; });
  const save = partials.checkpointPositioned.bind(partials);
  t.mock.method(partials,"checkpointPositioned",async (...args) => {
    await save(...args);
    reportCheckpoint(await DurablePartials.read(stateFile));
  });
  const write = partials.writePositioned(file,0,0,0,AbortSignal.timeout(8000),source,new PassThrough(),undefined,true);
  try {
    source.write(Buffer.alloc(9*MiB,31));
    assert.deepEqual((await Promise.race([checkpoint,write])).offsets,[9*MiB,0]);
    source.end(Buffer.alloc(MiB,82));
    await write;
    await partials.flushCompletedPositioned(file,[{index:0,...ranges[0]}]);
    assert.deepEqual((await DurablePartials.read(stateFile)).offsets,[10*MiB,0]);
    assert.deepEqual((await fs.readFile(file)).subarray(9*MiB,10*MiB),Buffer.alloc(MiB,82));
  } finally {
    source.destroy();
    await Promise.allSettled([write]);
  }
});

test("a shared range can retry from written bytes, then persist them at the pause barrier", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-live-retry-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "partial");
  const checkpoint = path.join(directory, "state.json");
  const half = 8 * 1024 * 1024;
  const ranges = [{start:0,end:half-1},{start:half,end:2*half-1}];
  const partials = new DurablePartials(checkpoint,{totalSize:2*half},2,null,ranges,"positioned");
  await partials.initialize();
  await partials.preparePositioned(file,2*half);
  const payload = Buffer.alloc(320 * 1024, 37);
  const failure = Object.assign(new Error("Socket reset"),{code:"ECONNRESET"});
  const interrupted = Readable.from((async function* () {
    yield payload;
    throw failure;
  })());
  const signal = new AbortController().signal;
  await assert.rejects(
    partials.writePositioned(file,0,0,0,signal,interrupted,new PassThrough(),undefined,true),
    error => error instanceof PositionedRangeInterruption &&
      error.cause === failure && error.offset === payload.length,
  );
  assert.deepEqual((await DurablePartials.read(checkpoint)).offsets,[0,0]);
  const more = Buffer.alloc(64*1024,82);
  const second = Readable.from((async function* () { yield more; throw failure; })());
  await assert.rejects(
    partials.writePositioned(file,0,0,payload.length,signal,second,new PassThrough(),undefined,true),
    error => error instanceof PositionedRangeInterruption && error.offset === payload.length+more.length,
  );
  assert.deepEqual((await DurablePartials.read(checkpoint)).offsets,[0,0]);
  await partials.flushCompletedPositioned(file,[]);
  const restored = (await DurablePartials.read(checkpoint)).offsets;
  assert.deepEqual(restored,[payload.length+more.length,0]);
  assert.deepEqual((await fs.readFile(file)).subarray(0,restored[0]),Buffer.concat([payload,more]));
});

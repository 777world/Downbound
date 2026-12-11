const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const { TransferWorker } = require("../src/main/engine/transfer-worker");
const { DownloadManager } = require("../src/main/engine/DownloadManager");
const { fixtureServer, temporary, waitFor, checksum } = require("./helpers");

test("HTTP worker death fails the active job and frees its queue slot for a new process", async (t) => {
  const worker = new TransferWorker("http");
  let manager;
  t.after(async () => {
    try {
      await manager?.shutdown();
    } finally {
      await worker.close();
    }
  });
  const folder = await temporary(t);
  const server = await fixtureServer(t, {
    size: 2 * 1024 * 1024,
    delay: 35,
  });
  manager = new DownloadManager({
    settings: { defaultDownloadPath: folder, maxConcurrentDownloads: 1 },
    tempPath: path.join(folder, "work"),
    engineFactory: (_item, options) => worker.createTransfer(options),
  });
  const first = await manager.addDownload({
    url: server.url + "/file.bin?first=1",
  });
  const second = await manager.addDownload({
    url: server.url + "/file.bin?second=1",
  });
  await waitFor(() => manager.requireItem(first).downloadedSize > 0);
  const pid = worker.child.pid;
  worker.child.kill();
  await waitFor(
    () =>
      manager.requireItem(first).status === "failed" &&
      manager.requireItem(second).status === "completed",
  );
  assert.equal(manager.requireItem(first).errorCode, "TRANSFER_PROCESS_EXITED");
  assert.notEqual(worker.child.pid, pid);
  assert.equal(manager.requireItem(second).filename, "server-file (1).bin");
  assert.equal(
    checksum(await fs.readFile(manager.requireItem(second).filePath)),
    checksum(server.state.data),
  );
});

test("pause settles the worker writes and resume appends from the durable offset", async (t) => {
  const worker = new TransferWorker("http");
  let manager;
  t.after(async () => {
    try {
      await manager?.shutdown();
    } finally {
      await worker.close();
    }
  });
  const folder = await temporary(t);
  const server = await fixtureServer(t, { size: 1024 * 1024, delay: 45 });
  manager = new DownloadManager({
    settings: { defaultDownloadPath: folder, maxConnectionsPerDownload: 1 },
    tempPath: path.join(folder, "work"),
    engineFactory: (_item, options) => worker.createTransfer(options),
  });
  const id = await manager.addDownload({ url: server.url + "/file.bin" });
  await waitFor(() => manager.requireItem(id).downloadedSize > 0);
  await manager.pause(id);
  const paused = manager.requireItem(id);
  assert.equal(paused.status, "paused");
  assert.ok(
    paused.downloadedSize > 0 &&
      paused.downloadedSize < server.state.data.length,
  );
  const offset = paused.downloadedSize;
  assert.equal(manager.resume(id), true);
  await waitFor(() => manager.requireItem(id).status === "completed");
  assert.ok(
    server.state.requests.some((req) => req.range === `bytes=${offset}-`),
  );
  assert.deepEqual(
    await fs.readFile(manager.requireItem(id).filePath),
    server.state.data,
  );
});

test("torrent worker proxy sends loopback peer injection over control IPC", async () => {
  const worker = new TransferWorker("torrent");
  const outgoing = [];
  worker.start = (transfer) => worker.jobs.set(transfer.id, transfer);
  worker.send = (message) => outgoing.push(message);
  const transfer = worker.createTransfer({ id: "isolated-torrent-test" }, { shared: true });
  const running = transfer.start();
  const accepted = transfer.addPeer("127.0.0.1:45123");
  assert.deepEqual(outgoing, [{
    type: "control",
    id: "isolated-torrent-test",
    request: 1,
    command: "addPeer",
    value: "127.0.0.1:45123",
  }]);
  transfer.message({
    type: "control-result",
    id: "isolated-torrent-test",
    request: 1,
    value: true,
  });
  assert.equal(await accepted, true);
  transfer.message({ type: "settled", id: "isolated-torrent-test" });
  await running;
  clearTimeout(worker.idleTimer);
});

test("New HTTP transfer can start while the previous idle worker is closing", async () => {
  const oldChild = new EventEmitter();
  oldChild.connected = true;
  oldChild.exitCode = null;
  oldChild.signalCode = null;
  oldChild.disconnect = () => {
    oldChild.connected = false;
    setImmediate(() => oldChild.emit("exit", 0));
  };

  let launches = 0;
  const worker = new TransferWorker("http", {
    startProcess: () => {
      launches++;
      const child = new EventEmitter();
      child.connected = true;
      child.exitCode = null;
      child.signalCode = null;
      child.send = (_message, callback) => callback?.();
      child.disconnect = () => {
        child.connected = false;
        setImmediate(() => child.emit("exit", 0));
      };
      return child;
    },
  });
  worker.child = oldChild;
  const closing = worker.close();
  assert.equal(worker.child, null, "Closing idle worker must be detached immediately");

  const transfer = worker.createTransfer({ id: "new-transfer" });
  const task = transfer.start();
  const freshChild = worker.child;
  assert.equal(launches, 1);
  assert.ok(freshChild && freshChild !== oldChild);

  await closing;
  assert.equal(worker.child, freshChild, "Old process exit cannot discard the new worker");
  assert.equal(worker.jobs.size, 1);

  transfer.message({ type: "settled", id: transfer.id });
  await task;
  clearTimeout(worker.idleTimer);
  await worker.close();
});

test("Idle torrent worker can retire without interrupting a new or retained torrent job", async () => {
  const children=[];
  const worker=new TransferWorker("torrent",{startProcess:()=>{
    const child=new EventEmitter();
    child.connected=true;child.exitCode=null;child.signalCode=null;
    child.send=(_message,cb)=>cb?.();
    child.disconnect=()=>{child.connected=false;setImmediate(()=>child.emit("exit",0));};
    children.push(child);return child;
  }});
  assert.equal(worker.idleTimeout,15000);
  const first=worker.createTransfer({id:"first"},{shared:true});
  const firstTask=first.start();
  first.keepTorrentPaused=true;
  assert.equal(worker.jobs.size,1);
  assert.equal(worker.idleTimer,undefined);
  first.keepTorrentPaused=false;
  first.message({type:"settled",id:"first"});
  await firstTask;
  assert.ok(worker.idleTimer);
  const closing=worker.close();
  assert.equal(worker.child,null);
  const second=worker.createTransfer({id:"second"},{shared:true});
  const secondTask=second.start();
  await closing;
  assert.equal(worker.child,children[1]);
  assert.equal(worker.jobs.size,1);
  second.message({type:"settled",id:"second"});
  await secondTask;
  await worker.close();
});

test("Loading DownloadManager does not eagerly initialize the optional FTP, MEGA or SSH packages",()=>{
  const {execFileSync}=require("node:child_process");
  const script=`require("./src/main/engine/DownloadManager"); const path=require("node:path");const roots=["basic-ftp","megajs","ssh2"].map(p=>path.join("node_modules",p)+path.sep); if(Object.keys(require.cache).some(p=>roots.some(r=>p.includes(r))))process.exit(1);`;
  execFileSync(process.execPath,["-e",script],{cwd:path.resolve(__dirname,"..")});
});

test("worker bootstrap does not eagerly load unrelated transfer engines",()=>{
  const {execFileSync}=require("node:child_process");
  const result=execFileSync(process.execPath,["-e",'require("./src/main/engine/transfer-worker-child.js"); console.log(JSON.stringify(Object.keys(require.cache)));'],{cwd:path.resolve(__dirname,".."),encoding:"utf8"});
  const loaded=JSON.parse(result).map(file=>path.basename(file));
  for(const module of ["ChunkDownloader.js","TorrentEngine.js","SftpDownloader.js","FtpDownloader.js","MegaDownloader.js","AdaptivePlaybackDownloader.js","BrowserPayloadDownloader.js"])
    assert.ok(!loaded.includes(module),module+" loaded before first job");
  assert.ok(loaded.includes("worker-errors.js"));
});

test("HTTP idle grace is five seconds; active and retained torrent jobs are not retired", async (t) => {
  const worker=new TransferWorker("http");
  const torrent=new TransferWorker("torrent");
  assert.equal(worker.idleTimeout,5000);
  assert.equal(torrent.idleTimeout,15000);
  const child=new EventEmitter();
  child.connected=true;
  worker.child=child;
  let closes=0;
  worker.close=async()=>{closes++;worker.child=null;};
  const transfer={id:"a"};
  worker.jobs.set(transfer.id,transfer);
  assert.equal(await worker.retireIfIdle(),false);
  t.mock.timers.enable({apis:["setTimeout"]});
  worker.release(transfer);
  t.mock.timers.tick(4999);
  assert.equal(closes,0);
  t.mock.timers.tick(1);
  assert.equal(closes,1);
});

test("a delayed reservation response from an exited worker never reaches its replacement", async () => {
  const worker=new TransferWorker("http");
  const oldChild={connected:true,disconnect(){this.connected=false;}};
  const newChild={connected:true};
  let resolveReservation,entered;
  const pending=new Promise(r=>resolveReservation=r),started=new Promise(r=>entered=r);
  const outgoing=[];
  worker.send=message=>outgoing.push(message);
  worker.child=oldChild;
  worker.start=transfer=>worker.jobs.set(transfer.id,transfer);
  const first=worker.createTransfer({id:"same",reserveTarget:()=>{entered();return pending;}});
  first.on("error",()=>{});
  const task=first.start();
  first.message({type:"reserve",info:{filename:"old.bin"}});
  await started;
  worker.fail(oldChild);
  await task;
  worker.child=newChild;
  const second=worker.createTransfer({id:"same",reserveTarget:()=>({filename:"fresh.bin"})});
  second.start();
  resolveReservation({filename:"old.bin"});
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(outgoing,[]);
  second.message({type:"reserve",info:{filename:"fresh.bin"}});
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(outgoing,[{type:"reserved",id:"same",value:{filename:"fresh.bin"}}]);
  second.message({type:"settled"});
  clearTimeout(worker.idleTimer);
});

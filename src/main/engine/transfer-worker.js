const { EventEmitter } = require("node:events");
const { fork } = require("node:child_process");
const path = require("node:path");
const { deserializeError, serializeError } = require("./worker-errors");

// Idle workers have no live or retained paused jobs. Release both process types
// promptly, while preserving active and deliberately paused torrent sessions.
const HTTP_IDLE_TIMEOUT = 5 * 1000;
const TORRENT_IDLE_TIMEOUT = 15 * 1000;
const SHUTDOWN_TIMEOUT = 15000;
const TELEMETRY_TIMEOUT = 1500;
const CONTROL_TIMEOUT = 120000;
const SHUTDOWN_CONTROL_TIMEOUT = 30000;
const MAX_PENDING_CONTROLS = 64;
const ENTRY = path.join(__dirname, "transfer-worker-child.js");
const OPTIONS = [
  "id",
  "url",
  "savePath",
  "binPath",
  "browserPayloadPath",
  "filename",
  "filenameExplicit",
  "headers",
  "requestIdentity",
  "trustSystemCertificates",
  "cookieJar",
  "playbackSourceType",
  "playbackAudioUrl",
  "requirePlaybackAudio",
  "playbackSite",
  "expectedPlanHash",
  "liveRecordingSeconds",
  "liveVariantUrl",
  "liveAudioUrl",
  "redditQualityHeight",
  "sourceContext",
  "customDnsServers",
  "debridExpectedSize",
  "sourcePage",
  "networkPolicy",
  "expectedSha256",
  "preserveHttpProgress",
  "sftpAuth",
  "timeout",
  "connections",
  "maxConcurrentDownloads",
  "speedLimit",
  "tempPath",
  "torrentMetadataPath",
  "torrentTrackers",
  "selectedFiles",
  "torrentPriorities",
  "torrentOrder",
  "prioritizeFirstLast",
  "seedMinutes",
  "torrentName",
  "infoHash",
];

class WorkerTransfer extends EventEmitter {
  constructor(worker, options, torrent) {
    super();
    this.worker = worker;
    this.options = options;
    this.id = options.id;
    this.torrent = torrent;
    this.commands = new Map();
    this.limiter = {
      setLimit: (limit) => this.sendCommand("limit", limit).catch(() => {}),
    };
  }

  start() {
    if (!this.task) {
      this.task = new Promise((resolve) => {
        this.settle = resolve;
      });
      this.emit("status", this.id, "connecting", { speed: 0 });
      this.worker.start(this);
    }
    return this.task;
  }

  sendCommand(command, value) {
    if (this.finished || !this.task) return Promise.resolve(false);
    if (this.commands.size >= MAX_PENDING_CONTROLS) {
      const error = new Error("Too many pending transfer commands. Try again.");
      error.code = "TRANSFER_CONTROL_BUSY";
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const request = ++this.worker.nextCommand;
      const deadline = command === "shutdown" ? Math.min(this.worker.controlTimeout, SHUTDOWN_CONTROL_TIMEOUT) : this.worker.controlTimeout;
      const timer = setTimeout(() => {
        const error = new Error("Transfer command timed out.");
        error.code = "TRANSFER_CONTROL_TIMEOUT";
        if (!this.commands.has(request)) return;
        // A mutating request may still own file handles. Wait for confirmed
        // process exit before rejecting it and allowing retry/resume.
        if (!this.finished && this.worker.jobs.get(this.id) === this && this.worker.child) {
          this.worker.beginRetirement(this.worker.child, error);
          return;
        }
        this.commands.delete(request);
        this.worker.dropDeferredControl(this, request);
        if (this.finished && !this.commands.size) this.worker.release(this);
        reject(error);
      }, deadline);
      this.commands.set(request, {
        resolve: value => {clearTimeout(timer);resolve(value);},
        reject: error => {clearTimeout(timer);reject(error);},
      });
      this.worker.send({
        type: "control",
        id: this.id,
        request,
        command,
        value,
      }, this);
    });
  }

  pause() {
    return this.sendCommand("pause");
  }
  cancel() {
    return this.sendCommand("cancel");
  }
  shutdown() {
    return this.sendCommand("shutdown");
  }
  resume() {
    this.keepTorrentPaused = false;
    this.sendCommand("resume").catch((error) => {
      if (!this.finished && this.worker.jobs.get(this.id) === this && this.worker.child)
        this.worker.beginRetirement(this.worker.child, error);
    });
  }
  finishRecording() {
    return this.sendCommand("finishRecording");
  }
  finishSeeding() {
    return this.sendCommand("finishSeeding");
  }
  // Bounded loopback peer injection for the packaged torrent smoke test.
  addPeer(peer) {
    return this.sendCommand("addPeer", peer);
  }

  // Read-only requests may expire without changing transfer ownership or state.
  pieceMap() {
    if (!this.torrent || this.finished || !this.task) return Promise.resolve(null);
    if (this.pieceMapRequest) return this.pieceMapRequest;
    const request = ++this.worker.nextCommand;
    const pending = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.commands.delete(request);
        this.worker.dropDeferredControl(this, request);
        if (this.finished && !this.commands.size) this.worker.release(this);
        resolve(null);
      }, this.worker.telemetryTimeout);
      this.commands.set(request, {
        resolve: value => { clearTimeout(timer); resolve(value || null); },
        reject: error => { clearTimeout(timer); reject(error); },
        readOnly: true,
      });
      this.worker.send({type:"control", id:this.id, request, command:"pieceMap"}, this);
    });
    this.pieceMapRequest = pending.finally(() => { this.pieceMapRequest = null; });
    return this.pieceMapRequest;
  }

  message(message) {
    if (message.type === "event") {
      if (message.name === "error")
        this.reportFailure(deserializeError(message.error));
      else this.emit(message.name, this.id, ...message.args);
      return;
    }
    if (message.type === "reserve") {
      const child = this.worker.child;
      const current = () => !this.finished &&
        this.worker.child === child && this.worker.jobs.get(this.id) === this;
      const reply = (result) => {
        if (current()) this.worker.send({ type: "reserved", id: this.id, ...result });
      };
      Promise.resolve()
        .then(() => current() ? this.options.reserveTarget(message.info) : undefined)
        .then(
          (value) => reply({ value }),
          (error) => reply({ error: serializeError(error) }),
        );
      return;
    }
    if (message.type === "control-result") {
      const command = this.commands.get(message.request);
      this.commands.delete(message.request);
      if (!command) return;
      if (!command.readOnly) this.keepTorrentPaused = message.keepTorrentPaused;
      if (message.error) command.reject(deserializeError(message.error));
      else command.resolve(message.value);
    }
    if (message.type === "settled") {
      if (message.error) this.reportFailure(deserializeError(message.error));
      this.finished = true;
      this.settle();
    }
    if (this.finished && !this.commands.size) this.worker.release(this);
  }

  reportFailure(error) {
    if (this.reportedFailure) return;
    this.reportedFailure = true;
    this.emit("error", this.id, error);
  }

  fail(error) {
    if (!this.finished) {
      this.reportFailure(error);
      this.finished = true;
      this.settle();
    }
    for (const command of this.commands.values()) command.reject(error);
    this.commands.clear();
  }
}

class TransferWorker {
  constructor(kind, { startProcess = fork, telemetryTimeout = TELEMETRY_TIMEOUT, controlTimeout = CONTROL_TIMEOUT } = {}) {
    this.kind = kind;
    this.startProcess = startProcess;
    this.telemetryTimeout = telemetryTimeout;
    this.controlTimeout = controlTimeout;
    // Request IDs survive job ID reuse within this worker supervisor.
    this.nextCommand = 0;
    this.jobs = new Map();
    this.waitingStarts = new Map();
    this.retiringChild = null;
    this.recovering = false;
    // HTTP has no peer-discovery state to preserve between completed jobs.
    // Keep the existing torrent grace period and never retire retained jobs.
    this.idleTimeout = kind === "http" ? HTTP_IDLE_TIMEOUT : TORRENT_IDLE_TIMEOUT;
  }

  createTransfer(options, torrent) {
    return new WorkerTransfer(this, options, torrent);
  }

  start(transfer) {
    clearTimeout(this.idleTimer);
    if (this.recovering || (this.child && (!this.child.connected || this.retiringChild === this.child))) {
      const existing = this.waitingStarts.get(transfer.id);
      if (existing && existing.transfer !== transfer) {
        const error = new Error("A transfer with this ID is already waiting for the worker.");
        error.code = "TRANSFER_ALREADY_WAITING";
        transfer.fail(error);
        return;
      }
      if (!existing) this.waitingStarts.set(transfer.id, { transfer, controls: [] });
      if (this.child) this.beginRetirement(this.child);
      return;
    }
    this.startNow(transfer);
  }

  startNow(transfer) {
    this.jobs.set(transfer.id, transfer);
    if (!this.child) {
      try {
        this.launch();
      } catch (error) {
        this.jobs.delete(transfer.id);
        transfer.fail(error);
        return;
      }
    }
    const options = Object.fromEntries(
      OPTIONS.map((key) => [key, transfer.options[key]]),
    );
    delete transfer.options.sftpAuth;
    this.send({
      type: "start",
      id: transfer.id,
      options,
      torrent: transfer.torrent,
    });
  }

  launch() {
    const child = this.startProcess(ENTRY, [this.kind], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    this.child = child;
    child.on("message", (message) => {
      if (this.child === child) this.jobs.get(message.id)?.message(message);
    });
    child.on("error", (error) => {
      // A failed spawn has no process to wait for. For a live process,
      // an IPC error is not a guarantee that its file handles are closed.
      if (!child.pid) this.fail(child, error);
      else this.beginRetirement(child, error);
    });
    child.once("disconnect", () => this.beginRetirement(child));
    child.once("exit", () => this.fail(child, this.retirementCause));
  }

  send(message, owner) {
    const waiting = owner && this.waitingStarts.get(owner.id);
    if (waiting && waiting.transfer === owner && message.type === "control") {
      waiting.controls.push(message);
      return;
    }
    const child = this.child;
    if (!child?.connected || this.retiringChild === child) {
      if (child) this.beginRetirement(child);
      return;
    }
    try {
      child.send(message, (error) => {
        if (error) this.beginRetirement(child, error);
      });
    } catch (error) {
      this.beginRetirement(child, error);
    }
  }

  dropDeferredControl(transfer, request) {
    const waiting = this.waitingStarts.get(transfer.id);
    if (waiting?.transfer === transfer) waiting.controls = waiting.controls.filter(message => message.request !== request);
  }

  beginRetirement(child, cause) {
    if (this.child !== child || this.retiringChild === child) return;
    this.retiringChild = child;
    this.retirementCause = cause;
    clearTimeout(this.idleTimer);
    // The child gets a chance to finish durable writes. No replacement may
    // open a transfer until the old process is confirmed to have exited.
    this.retirementTimer = setTimeout(() => {
      if (this.child === child && this.retiringChild === child) {
        try { child.kill(); } catch (error) { this.retirementCause ||= error; /* ownership is retained until exit */ }
      }
    }, SHUTDOWN_TIMEOUT);
    this.retirementTimer.unref?.();
    if (child.connected) {
      try { child.disconnect(); } catch (error) { this.retirementCause ||= error; }
    }
  }

  throttle(limit) {
    if (this.child?.connected) this.send({ type: "throttle", limit });
  }

  fail(child, cause) {
    if (this.child !== child) return;
    this.child = null;
    this.retiringChild = null;
    this.retirementCause = undefined;
    clearTimeout(this.retirementTimer);
    clearTimeout(this.idleTimer);
    if (child?.connected) child.disconnect();
    const error = new Error(
      "The transfer process stopped. Retry to resume the download.",
      { cause },
    );
    error.code = "TRANSFER_PROCESS_EXITED";
    const interrupted = [...this.jobs.values()];
    this.jobs.clear();
    const explicitClose = this.closingChild === child;
    if (explicitClose) this.closingChild = null;
    this.recovering = true;
    try {
      for (const transfer of interrupted) transfer.fail(error);
    } finally { this.recovering = false; }
    // Error callbacks can synchronously admit new transfers. They join the
    // waiting set and are started only after old ownership has been released.
    const deferred = [...this.waitingStarts.values()];
    this.waitingStarts.clear();
    for (const { transfer, controls } of deferred) {
      if (explicitClose) { transfer.fail(error); continue; }
      this.start(transfer);
      for (const message of controls) {
        // Expired read-only commands are not sent to the new child.
        if (transfer.commands.has(message.request)) this.send(message, transfer);
      }
    }
  }

  release(transfer) {
    if (this.jobs.get(transfer.id) !== transfer) return;
    this.jobs.delete(transfer.id);
    if (this.jobs.size || this.waitingStarts.size || this.retiringChild) return;
    this.idleTimer = setTimeout(() => {
      // Guard against a job starting as the timer is dispatched.
      if (this.jobs.size === 0 && this.waitingStarts.size === 0 && !this.retiringChild) this.close();
    }, this.idleTimeout);
    this.idleTimer.unref?.();
  }

  retireIfIdle() {
    if (this.jobs.size !== 0 || this.waitingStarts.size !== 0 || !this.child) return Promise.resolve(false);
    return this.close().then(() => true);
  }

  async close() {
    clearTimeout(this.idleTimer);
    const child = this.child;
    if (!child) return;
    // New work may arrive while an idle child is disconnecting. Detach the
    // idle child before awaiting exit; old events cannot discard a new worker.
    // Retained paused torrents remain jobs, so they are never retired here.
    if (this.jobs.size === 0 && this.waitingStarts.size === 0) {
      this.child = null;
      if (this.retiringChild === child) {
        this.retiringChild = null;
        this.retirementCause = undefined;
        clearTimeout(this.retirementTimer);
      }
    } else {
      this.closingChild = child;
    }
    await new Promise((resolve) => {
      const timeout = setTimeout(() => {
        child.kill();
      }, SHUTDOWN_TIMEOUT);
      child.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
      if (this.child === child) this.beginRetirement(child);
      else if (child.connected) child.disconnect();
      if (child.exitCode !== null || child.signalCode !== null) {
        clearTimeout(timeout);
        resolve();
      }
    });
  }
}

module.exports = { TransferWorker };

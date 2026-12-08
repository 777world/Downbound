"use strict";

const { EventEmitter } = require("node:events");
const { createHash, randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const fsSync = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { request, httpError, parseRange } = require("./http");
const { RateLimiter } = require("./RateLimiter");
const { validateMediaOutput } = require("../media/media-integrity");
const { publishFile } = require("./transfer-integrity");
const { sanitizeFilename, validateUrl } = require("./utils");
const { socialSite, allowedPlaybackHost } = require("../../extension/social-links");
const { MAX_MANIFEST_BYTES, parseHlsPlaylist, parseDashMpd } = require("./adaptive-manifest");
const {validatePublicUrl,validatePublicHeaders}=require("./public-transfer-policy");
const {redditManifestIdentity}=require("../../shared/link-intake.mjs");
const {validateSourceContext,refererFor}=require("../media/source-context");

const MAX_SEGMENT_BYTES = 128 * 1024 * 1024;
const MAX_PUBLIC_RESOURCE_ORIGINS = 32;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024;
const MAX_PARALLEL_SEGMENTS = 6;
const STATE_VERSION = 1;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function safeSocialResource(site, raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    allowedPlaybackHost(site, url.hostname)
  );
}

function contentLength(response) {
  const size = Number(response.headers["content-length"]);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

class AdaptivePlaybackDownloader extends EventEmitter {
  constructor(options = {}, dependencies = {}) {
    super();
    this.id = options.id || randomUUID();
    this.url = validateUrl(options.url);
    this.playbackSourceType = options.playbackSourceType;
    this.isAllowedResource = dependencies.isAllowedResource || safeSocialResource;
    this.request = dependencies.request || request;
    if (!["hls", "dash"].includes(this.playbackSourceType))
      throw new Error("A validated HLS or DASH browser capture is required.");
    this.playbackSite = options.playbackSite || socialSite(options.sourcePage);
    if(options.expectedPlanHash!==undefined&&(this.playbackSite!=="universal"||!/^[a-f0-9]{64}$/.test(options.expectedPlanHash)))throw Error("Invalid player plan binding.");
    this.expectedPlanHash=options.expectedPlanHash;
    if(this.playbackSite==="universal"){
      this.publicPolicy="universal-public";
      const origin=new URL(validatePublicUrl(this.url,this.publicPolicy)).origin;
      this.allowedResourceOrigins=new Set([origin]);
      this.isAllowedResource=(_site,value)=>{try{return this.allowedResourceOrigins.has(new URL(validatePublicUrl(value,this.publicPolicy)).origin);}catch{return false;}};
      validatePublicHeaders(options.headers||{});
      // Per-engine source context; the referrer is derived from it, never
      // from caller headers, and scoped to authorized media origins.
      this.sourceContext=validateSourceContext(options.sourceContext,this.url);
      this.referer=refererFor(this.sourceContext);
    }else if(options.sourceContext!==undefined)throw Error("Source context is only valid for public adaptive media.");
    if(this.playbackSite==="reddit"){
      const identity=redditManifestIdentity(this.url);
      if(!identity||identity.sourceType!==this.playbackSourceType)throw Error("Invalid public Reddit manifest.");
      this.publicPolicy=identity.policy;
      if(options.redditQualityHeight!==undefined&&(!Number.isInteger(options.redditQualityHeight)||options.redditQualityHeight<1||options.redditQualityHeight>8192))throw Error("Invalid Reddit quality selection.");
      this.redditQualityHeight=options.redditQualityHeight??null;
      this.isAllowedResource=(_site,value)=>{try{validatePublicUrl(value,this.publicPolicy);return true;}catch{return false;}};
      validatePublicHeaders(options.headers||{});
    }
    if (!["tiktok", "instagram", "facebook","reddit","universal"].includes(this.playbackSite))
      throw new Error("The adaptive stream is not bound to a supported social post.");
    if (!this.isAllowedResource(this.playbackSite, this.url))
      throw new Error("The captured adaptive manifest host is not supported.");
    this.audioUrl = options.playbackAudioUrl ? validateUrl(options.playbackAudioUrl) : null;
    if (this.audioUrl && (this.playbackSourceType !== "dash" ||
        !["facebook", "instagram"].includes(this.playbackSite) ||
        this.audioUrl === this.url ||
        !this.isAllowedResource(this.playbackSite, this.audioUrl)))
      throw new Error("The captured audio track is invalid.");
    this.headers = options.headers || {};
    this.savePath = options.savePath;
    this.filename = sanitizeFilename(options.filename || "Social-video.mp4");
    this.binPath = options.binPath || "";
    this.requirePlaybackAudio = options.requirePlaybackAudio === true;
    this.tempPath = options.tempPath || path.join(this.savePath, `.downbound-adaptive-${this.id}`);
    this.timeout = Math.min(120000, Math.max(1000, Number(options.timeout) || 30000));
    this.connections = Math.min(this.publicPolicy ? 2 : MAX_PARALLEL_SEGMENTS, Math.max(1, Number(options.connections) || 4));
    this.limiter = new RateLimiter(options.speedLimit);
    this.controller = new AbortController();
    this.finalizeOverride = dependencies.finalize || null;
    this.validateOutput = dependencies.validateOutput || validateMediaOutput;
    this.reserveTarget = options.reserveTarget;
    this.status = "queued";
    this.downloadedSize = 0;
    this.totalSize = 0;
    this.speed = 0;
    this.lastProgressAt = 0;
    this.lastProgressBytes = 0;
    this.wantedState = null;
    this.activeChildren = new Set();
  }

  setStatus(status, data = {}) {
    this.status = status;
    this.emit("status", this.id, status, { speed: 0, ...data });
  }

  start() {
    if (!this.task) this.task = this.run();
    return this.task;
  }

  async run() {
    try {
      this.setStatus("connecting", { phase: "Reading adaptive manifest" });
      await fs.mkdir(this.tempPath, { recursive: true });
      const plan = await this.prepareTransfer();
      this.controller.signal.throwIfAborted();
      await this.writeLocalInputs(plan);
      const output = path.join(this.tempPath, "adaptive-output.mp4");
      await fs.rm(output, { force: true });
      this.setStatus("processing", { phase: "Combining verified media segments", stage: "merging" });
      if (this.finalizeOverride) await this.finalizeOverride(plan, output, this.controller.signal);
      else await this.finalize(output, plan);
      this.controller.signal.throwIfAborted();
      await this.validateOutput(output, {
        binPath: this.binPath,
        signal: this.controller.signal,
        mergeAudio: Boolean(plan.separateAudio),
        requireVideoAudio: this.requirePlaybackAudio,
      });
      this.controller.signal.throwIfAborted();
      const stat = await fs.stat(output);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_TOTAL_BYTES)
        throw new Error("The adaptive download did not produce a valid media file.");
      const target = path.join(this.savePath, this.filename);
      await publishFile(output, target, this.id);
      await fs.rm(this.tempPath, { recursive: true, force: true });
      this.downloadedSize = stat.size;
      this.totalSize = stat.size;
      this.speed = 0;
      this.setStatus("completed", { filePath: target });
      this.emit("progress", this.id, this.progress());
      this.emit("complete", this.id, {
        filePath: target,
        filename: this.filename,
        totalSize: stat.size,
        downloadedSize: stat.size,
      });
    } catch (error) {
      this.killChildren();
      if (this.wantedState === "paused") {
        await fs.rm(path.join(this.tempPath, "adaptive-output.mp4"), { force: true }).catch(() => {});
        this.speed = 0;
        this.setStatus("paused", this.progress());
      } else if (this.wantedState === "cancelled") {
        await fs.rm(this.tempPath, { recursive: true, force: true }).catch(() => {});
        this.speed = 0;
        this.setStatus("cancelled");
      } else {
        await fs.rm(path.join(this.tempPath, "adaptive-output.mp4"), { force: true }).catch(() => {});
        this.speed = 0;
        this.setStatus("failed", { error: error.message });
        this.failure = error;
        this.emit("error", this.id, error);
      }
    }
  }

  async prepareTransfer() {
      const plan = await this.resolvePlan();
      const planHash = sha256(JSON.stringify(plan.identity));
      if(this.expectedPlanHash&&this.expectedPlanHash!==planHash)throw Error("Playback manifest changed after attribution. Scan the player again.");
      if (this.reserveTarget)
        Object.assign(this, await this.reserveTarget({ filename: this.filename }));
      this.segmentDir = path.join(this.tempPath, "adaptive-segments");
      await fs.mkdir(this.segmentDir, { recursive: true });
      this.statePath = path.join(this.segmentDir, "state.json");
      this.state = await this.loadState(planHash);
      this.tasks = plan.resources.map((resource, index) => ({
        ...resource,
        index,
        filename: `segment-${String(index).padStart(6, "0")}.${resource.ext || "bin"}`,
      }));
      const verifiedBytes = await this.reuseVerifiedSegments();
      this.downloadedSize = verifiedBytes;
      this.setStatus("downloading", {
        phase: `Downloading ${this.tasks.length} adaptive media segments`,
        totalSegments: this.tasks.length,
        completedSegments: this.completedSegments.size,
      });
      await this.downloadMissingSegments();
      return plan;
  }

  async fetchManifest(url, kind) {
    if (!this.isAllowedResource(this.playbackSite, url))
      throw new Error("The manifest contains a URL outside the supported platform CDN.");
    const result = await this.request(url, {
      headers: this.headers,
      ...(this.publicPolicy?{networkPolicy:this.publicPolicy,sameOriginOnly:this.playbackSite!=="universal"||this.liveRecordingMode===true}:{}),
      ...this.refererOptions(),
      timeout: this.timeout,
      signal: this.controller.signal,
      allowRedirect: (next) => this.isAllowedResource(this.playbackSite, next),
    });
    const { response } = result;
    if (response.statusCode !== 200) {
      response.destroy();
      throw httpError(response.statusCode, "The adaptive manifest could not be read.", response.retryAfterMs);
    }
    if (!this.isAllowedResource(this.playbackSite, result.url)) {
      response.destroy();
      throw new Error("The manifest redirected outside the supported platform CDN.");
    }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of response) {
        size += chunk.length;
        if (size > MAX_MANIFEST_BYTES) {
          response.destroy();
          throw new Error("The adaptive manifest exceeds the 4 MB safety limit.");
        }
        chunks.push(chunk);
      }
    } catch (error) {
      response.destroy();
      throw error;
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const valid = kind === "hls" ? body.startsWith("#EXTM3U") : /<\s*(?:[\w.-]+:)?MPD\b/.test(body);
    if (!valid) throw new Error("The platform response was not the expected adaptive manifest.");
    if(this.playbackSite==="universal"&&!this.liveRecordingMode)this.authorizeManifestResources(body,result.url,kind);
    return { body, url: result.url, hash: sha256(body) };
  }

  refererOptions() {
    if(!this.referer)return {};
    return {referer:this.referer,refererScope:(target)=>this.isAllowedResource(this.playbackSite,target)};
  }

  authorizeManifestResources(body, manifestUrl, kind) {
    // Extend beyond the manifest origin only for resources it explicitly names;
    // every resulting URL still passes the public HTTPS and DNS checks.
    const parsed=kind==="hls"?parseHlsPlaylist(body,manifestUrl):parseDashMpd(body,manifestUrl,{genericSegmentBase:true});
    const references=[];
    if(kind==="hls"){
      if(parsed.kind==="hls-master")for(const option of parsed.options)references.push(option.variant.url,option.audioUrl);
      else references.push(parsed.map?.url,...parsed.segments.map(segment=>segment.url));
    }else for(const track of [parsed.video,parsed.audio].filter(Boolean))references.push(track.base,track.initialization?.url,...track.segments.map(segment=>segment.url));
    const origins=new Set(this.allowedResourceOrigins);
    for(const value of references){
      if(!value)continue;
      const safe=validatePublicUrl(value,this.publicPolicy);
      origins.add(new URL(safe).origin);
      if(origins.size>MAX_PUBLIC_RESOURCE_ORIGINS)throw new Error("The public manifest references too many media hosts.");
    }
    this.allowedResourceOrigins=origins;
  }

  async resolveHls(manifest) {
    let parsed = parseHlsPlaylist(manifest.body, manifest.url,0,this.publicPolicy?this.redditQualityHeight:null);
    let selected = manifest;
    const hashes = [manifest.hash];
    let audioUrl = null;
    let separateAudio = null;
    if (parsed.kind === "hls-master") {
      audioUrl = parsed.audioUrl;
      selected = await this.fetchManifest(parsed.variant.url, "hls");
      hashes.push(selected.hash);
      parsed = parseHlsPlaylist(selected.body, selected.url, 1);
      if (parsed.kind === "hls-master") throw new Error("Nested HLS variant playlists are not supported.");
      if (audioUrl) {
        const audioManifest = await this.fetchManifest(audioUrl, "hls");
        hashes.push(audioManifest.hash);
        separateAudio = parseHlsPlaylist(audioManifest.body, audioManifest.url, 1);
        if (separateAudio.kind === "hls-master") throw new Error("Nested HLS audio playlists are not supported.");
      }
    }
    const videoTrack = this.hlsTrack(parsed, "video");
    const audioTrack = separateAudio ? this.hlsTrack(separateAudio, "audio") : null;
    const resources = [...videoTrack.resources, ...(audioTrack?.resources || [])];
    if (!resources.length || resources.length > 24000)
      throw new Error("The HLS presentation contains too many media resources.");
    return {
      type: "hls",
      tracks: [videoTrack, ...(audioTrack ? [audioTrack] : [])],
      resources,
      separateAudio: Boolean(audioTrack),
      identity: { type: "hls", manifests: hashes, resources: resources.map(({ url, range }) => [url, range || null]) },
    };
  }

  hlsTrack(parsed, name) {
    const resources = [];
    let map;
    if (parsed.map) {
      map = `hls-${name}-init`;
      resources.push({
        localKey: map,
        url: parsed.map.url,
        range: parsed.map.range,
        ext: extensionForResource(parsed.map.url, name),
        track: name,
        init: true,
      });
    }
    const segments = parsed.segments.map((segment, index) => {
      const resource = {
        localKey: `hls-${name}-${index}`,
        url: segment.url,
        range: segment.range,
        ext: extensionForResource(segment.url, name),
        track: name,
        duration: segment.duration,
        discontinuity: segment.discontinuity,
      };
      resources.push(resource);
      return { resource, index, duration: segment.duration, discontinuity: segment.discontinuity };
    });
    return { type: "hls", name, resources, map, segments, targetDuration: parsed.targetDuration };
  }

  async resolvePlan() {
    if (this.audioUrl) {
      const fullTrack = (url) => ({
        base: url,
        fullFile: true,
        segments: [{ url, range: null }],
      });
      return this.dashPlan({
        video: fullTrack(this.url),
        audio: fullTrack(this.audioUrl),
      }, null);
    }
    const manifest = await this.fetchManifest(this.url, this.playbackSourceType);
    return this.playbackSourceType === "hls"
      ? this.resolveHls(manifest)
      : this.resolveDash(manifest);
  }

  resolveDash(manifest) {
    return this.dashPlan(parseDashMpd(manifest.body, manifest.url, {allowFullSegmentBase:this.playbackSite==="reddit",genericSegmentBase:this.playbackSite==="universal",preferredHeight:this.publicPolicy?this.redditQualityHeight:null}), manifest.hash);
  }

  dashPlan(parsed, manifestHash) {
    if (!parsed.video)
      throw new Error("The DASH presentation contains no video representation.");
    const tracks = [];
    for (const type of ["video", "audio"]) {
      const source = parsed[type];
      if (!source) continue;
      const resources = [];
      if (source.initialization)
        resources.push({
          url: source.initialization.url || source.initialization,
          range: source.initialization.range || null,
          ext: source.fullFile ? extensionForResource(source.base, type) : "m4s",
          track: type,
          init: true,
        });
      for (const segment of source.segments)
        resources.push({
          url: segment.url || segment,
          range: segment.range || null,
          ...(segment.minLength ? { minLength: segment.minLength } : {}),
          ext: source.fullFile ? extensionForResource(source.base, type) : "m4s",
          track: type,
        });
      tracks.push({ ...source, type, resources });
    }
    const resources = tracks.flatMap((track) => track.resources);
    if (!resources.length || resources.length > 24000)
      throw new Error("The DASH presentation contains too many media resources.");
    return {
      type: "dash",
      tracks,
      resources,
      separateAudio: Boolean(parsed.video && parsed.audio),
      identity: {
        type: "dash",
        manifest: manifestHash,
        resources: resources.map(({ url, range }) => [url, range || null]),
      },
    };
  }

  async loadState(planHash) {
    try {
      const raw = JSON.parse(await fs.readFile(this.statePath, "utf8"));
      if (raw.version === STATE_VERSION && raw.planHash === planHash && raw.files && typeof raw.files === "object")
        return raw;
    } catch {}
    await fs.rm(this.segmentDir, { recursive: true, force: true });
    await fs.mkdir(this.segmentDir, { recursive: true });
    return { version: STATE_VERSION, planHash, files: {} };
  }

  async reuseVerifiedSegments() {
    this.completedSegments = new Set();
    let bytes = 0;
    for (const task of this.tasks) {
      const expected = this.state.files[task.filename];
      const file = path.join(this.segmentDir, task.filename);
      const stat = await fs.lstat(file).catch(() => null);
      if (!expected || !/^[a-f0-9]{64}$/.test(expected.sha256 || "") || !Number.isSafeInteger(expected.size) ||
          !stat?.isFile() || stat.isSymbolicLink() || stat.size !== expected.size) {
        if (stat) await fs.rm(file, { force: true });
        continue;
      }
      const digest = await hashFile(file);
      if (digest !== expected.sha256) {
        await fs.rm(file, { force: true });
        continue;
      }
      this.completedSegments.add(task.index);
      bytes += stat.size;
    }
    return bytes;
  }

  async downloadMissingSegments() {
    let next = 0;
    let failure;
    const worker = async () => {
      while (!failure) {
        const task = this.tasks[next++];
        if (!task) return;
        if (this.completedSegments.has(task.index)) continue;
        try {
          await this.downloadSegment(task);
        } catch (error) {
          if (!failure) failure = error;
          this.controller.abort(failure);
          throw error;
        }
      }
    };
    const workers = Array.from({ length: Math.min(this.connections, this.tasks.length) }, worker);
    await Promise.allSettled(workers);
    if (failure) throw failure;
  }

  async downloadSegment(task) {
    if (!this.isAllowedResource(this.playbackSite, task.url))
      throw new Error("The adaptive manifest references a resource outside the supported platform CDN.");
    const finalPath = path.join(this.segmentDir, task.filename);
    const partialPath = `${finalPath}.part`;
    await fs.rm(partialPath, { force: true });
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      this.controller.signal.throwIfAborted();
      let received = 0;
      try {
        const headers = { ...this.headers };
        if (new URL(task.url).origin !== new URL(this.url).origin)
          for (const key of Object.keys(headers))
            if (/^(cookie|authorization)$/i.test(key)) delete headers[key];
        if (task.range?.start !== null && task.range?.start !== undefined) {
          const end = task.range.start + task.range.length - 1;
          headers.Range = `bytes=${task.range.start}-${end}`;
        }
        const { response, url: responseUrl } = await this.request(task.url, {
          headers,
          ...(this.publicPolicy?{networkPolicy:this.publicPolicy,sameOriginOnly:this.playbackSite!=="universal"||this.liveRecordingMode===true}:{}),
          ...this.refererOptions(),
          timeout: this.timeout,
          signal: this.controller.signal,
          allowRedirect: (next) => this.isAllowedResource(this.playbackSite, next),
        });
        if (!this.isAllowedResource(this.playbackSite, responseUrl)) {
          response.destroy();
          throw new Error("The media segment redirected outside the supported platform CDN.");
        }
        if (task.range?.start !== null && task.range?.start !== undefined) {
          const start = task.range.start;
          const end = start + task.range.length - 1;
          const range = parseRange(response.headers["content-range"]);
          if (response.statusCode !== 206 || !range || range.start !== start || range.end !== end) {
            response.destroy();
            throw new Error("The server did not return the exact byte range required by the HLS playlist.");
          }
        } else if (response.statusCode !== 200) {
          response.destroy();
          throw httpError(response.statusCode, "The media segment could not be downloaded.", response.retryAfterMs);
        }
        if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") {
          response.destroy();
          throw new Error("The platform encoded media segments unexpectedly.");
        }
        const length = contentLength(response);
        const max = task.range?.length || MAX_SEGMENT_BYTES;
        if (length !== null && (length > max || (task.range && length !== task.range.length))) {
          response.destroy();
          throw new Error("The media segment size does not match the manifest.");
        }
        const digest = createHash("sha256");
        const meter = new Transform({
          transform: (chunk, _encoding, callback) => {
            const accept = () => {
              try {
                this.controller.signal.throwIfAborted();
                received += chunk.length;
                this.inflightBytes = (this.inflightBytes || 0) + chunk.length;
                if (received > max || this.downloadedSize + this.inflightBytes > MAX_TOTAL_BYTES)
                  throw new Error("The adaptive media exceeds Downbound's transfer size limit.");
                digest.update(chunk);
                this.emitProgressBytes(chunk.length);
                callback(null, chunk);
              } catch (error) { callback(error); }
            };
            if (this.limiter.limit) this.limiter.consume(chunk.length, this.controller.signal).then(accept, callback);
            else accept();
          },
        });
        await pipeline(response, meter, fsSync.createWriteStream(partialPath, { flags: "wx" }), { signal: this.controller.signal });
        if (task.range && received !== task.range.length)
          throw new Error("A media byte-range segment was incomplete.");
        if (task.minLength && received < task.minLength)
          throw new Error("The DASH representation is shorter than its declared initialization and index data.");
        const segmentHash = digest.digest("hex");
        await publishFile(partialPath, finalPath, `${this.id}-${task.index}`);
        await fs.rm(partialPath, { force: true });
        this.state.files[task.filename] = { sha256: segmentHash, size: received };
        this.completedSegments.add(task.index);
        this.downloadedSize += received;
        this.inflightBytes = Math.max(0, (this.inflightBytes || 0) - received);
        await this.writeState();
        return;
      } catch (error) {
        this.inflightBytes = Math.max(0, (this.inflightBytes || 0) - received);
        await fs.rm(partialPath, { force: true }).catch(() => {});
        lastError = error;
        if (this.controller.signal.aborted) throw error;
        const retryable = error.retryable || error.statusCode === 429 || error.statusCode >= 500;
        if (!retryable || attempt === 2) throw error;
        await delay(error.retryAfterMs || 150 * (attempt + 1), this.controller.signal);
      }
    }
    throw lastError;
  }

  async writeState() {
    this.stateWrite ||= Promise.resolve();
    this.stateWrite = this.stateWrite.then(async () => {
      const temp = `${this.statePath}.${randomUUID()}.tmp`;
      await fs.writeFile(temp, JSON.stringify(this.state), { flag: "wx" });
      await fs.rm(this.statePath, { force: true });
      await fs.rename(temp, this.statePath);
    });
    return this.stateWrite;
  }

  emitProgressBytes(bytes) {
    const now = Date.now();
    this.pendingBytes = (this.pendingBytes || 0) + bytes;
    if (!this.lastProgressAt) {
      this.lastProgressAt = now;
      return;
    }
    if (now - this.lastProgressAt < 250) return;
    const elapsed = now - (this.lastProgressAt || now);
    const sample = elapsed > 0 ? this.pendingBytes * 1000 / elapsed : 0;
    this.speed = this.speed ? this.speed * 0.65 + sample * 0.35 : sample;
    this.lastProgressAt = now;
    this.pendingBytes = 0;
    this.emit("progress", this.id, this.progress());
  }

  progress() {
    return {
      filename: this.filename,
      savePath: this.savePath,
      downloadedSize: this.downloadedSize + (this.inflightBytes || 0),
      totalSize: this.totalSize,
      speed: this.speed,
      eta: this.totalSize > 0 && this.speed > 0 ? Math.max(0, (this.totalSize - this.downloadedSize) / this.speed) : null,
      resumable: true,
      connections: Math.min(this.connections, this.tasks?.length || this.connections),
    };
  }

  async writeLocalInputs(plan) {
    for (const track of plan.tracks) {
      if (plan.type === "hls") {
        const playlist = ["#EXTM3U", "#EXT-X-VERSION:7", `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(Math.max(...track.segments.map((item) => item.duration))))}`, "#EXT-X-MEDIA-SEQUENCE:0"];
        const mapTask = track.map ? this.tasks.find((task) => task.track === track.name && task.init) : null;
        if (mapTask) playlist.push(`#EXT-X-MAP:URI="${mapTask.filename}"`);
        for (const segment of track.segments) {
          if (segment.discontinuity) playlist.push("#EXT-X-DISCONTINUITY");
          const task = this.tasks.find((item) => item.localKey === segment.resource.localKey);
          if (!task) throw new Error("The HLS segment plan changed before assembly.");
          playlist.push(`#EXTINF:${segment.duration.toFixed(6)},`, task.filename);
        }
        playlist.push("#EXT-X-ENDLIST", "");
        await fs.writeFile(path.join(this.segmentDir, `${track.name}.m3u8`), playlist.join("\n"), { flag: "w" });
      } else {
        const tracks = this.tasks.filter((item) => item.track === track.type);
        const file = path.join(this.segmentDir, `${track.type}-track.mp4`);
        await fs.rm(file, { force: true });
        const output = await fs.open(file, "wx");
        try {
          for (const task of tracks) {
            const input = path.join(this.segmentDir, task.filename);
            for await (const chunk of fsSync.createReadStream(input)) await output.write(chunk);
          }
          await output.sync();
        } finally { await output.close(); }
      }
    }
  }

  async finalize(output, plan) {
    const executable = path.join(this.binPath, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    await fs.access(executable).catch(() => {
      throw new Error("FFmpeg is required to combine the browser-captured adaptive segments.");
    });
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
    for (const track of plan.tracks) {
      args.push("-protocol_whitelist", plan.type === "hls" ? "file,crypto,data" : "file");
      if (plan.type === "hls") args.push("-allowed_extensions", "ALL");
      args.push("-i");
      args.push(path.join(this.segmentDir, plan.type === "hls" ? `${track.name}.m3u8` : `${track.type}-track.mp4`));
    }
    if (this.audioUrl || plan.strictPair) {
      args.push("-map", "0:v:0", "-map", "1:a:0");
    } else if (plan.separateAudio) {
      args.push("-map", "0:v:0?", "-map", "0:a:0?", "-map", "1:a:0?");
    } else args.push("-map", "0");
    args.push("-c", "copy", "-movflags", "+faststart", "-f", "mp4", output);
    await new Promise((resolve, reject) => {
      const child = spawn(executable, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
      this.activeChildren.add(child);
      let stderr = "";
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        this.activeChildren.delete(child);
        this.controller.signal.removeEventListener("abort", abort);
        clearTimeout(timer);
        if (error) reject(error); else resolve();
      };
      const abort = () => child.kill();
      const timer = setTimeout(() => {
        const error = new Error("FFmpeg took too long to combine the adaptive stream.");
        error.retryable = true;
        child.kill();
        finish(error);
      }, 120000);
      timer.unref?.();
      this.controller.signal.addEventListener("abort", abort, { once: true });
      child.stderr.on("data", (data) => {
        stderr = (stderr + data.toString("utf8")).slice(-4096);
      });
      child.once("error", (error) => finish(error));
      child.once("close", (code) => {
        if (this.controller.signal.aborted) return finish(this.controller.signal.reason || new Error("Download stopped."));
        finish(code === 0 ? null : new Error(`FFmpeg could not combine the adaptive stream${stderr.trim() ? `: ${stderr.trim()}` : ""}`));
      });
    });
  }

  killChildren() {
    for (const child of this.activeChildren) child.kill();
  }

  async pause() { return this.stop("paused"); }
  async cancel() { return this.stop("cancelled"); }
  async shutdown() { return this.stop("paused"); }

  async stop(status) {
    if (["completed", "failed", "cancelled"].includes(this.status)) return false;
    this.wantedState = status;
    this.controller.abort(new Error(status === "paused" ? "Download paused." : "Download cancelled."));
    this.killChildren();
    await this.task;
    return true;
  }
}

function extensionForResource(raw, fallback) {
  const ext = path.posix.extname(new URL(raw).pathname).slice(1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : fallback === "audio" ? "m4a" : "ts";
}

async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of fsSync.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason || new Error("Download stopped."));
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason || new Error("Download stopped."));
    }, { once: true });
  });
}

module.exports = { AdaptivePlaybackDownloader, safeSocialResource, MAX_SEGMENT_BYTES, MAX_TOTAL_BYTES };

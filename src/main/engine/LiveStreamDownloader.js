"use strict";
const fs = require("node:fs/promises"),
  path = require("node:path"),
  { createHash } = require("node:crypto"),
  { setTimeout: sleep } = require("node:timers/promises"),
  { execFile } = require("node:child_process"),
  { promisify } = require("node:util");
const { AdaptivePlaybackDownloader } = require("./AdaptivePlaybackDownloader");
const { validatePublicUrl } = require("./public-transfer-policy");
const { parseLiveHls, validateDuration } = require("./live-hls");
const { writeDurable, syncDirectory } = require("./durable-partials");
const MAX_ENTRIES = 12000,
  VERSION = 2,
  PAIR_TOLERANCE_MS = 150;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const validHash = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const validPdt = (x) => x === null || Number.isFinite(x);
const sum = (track) => track.entries.reduce((n, e) => n + e.duration, 0);
const pairMatches = (v, a) =>
  Number.isFinite(v.pdt) &&
  Number.isFinite(a.pdt) &&
  Math.abs(v.pdt - a.pdt) <= PAIR_TOLERANCE_MS &&
  Math.abs(v.duration - a.duration) <= 0.25;
const localKey = (track, index, init) =>
  track.kind + "-" + (init ? "init" : index);
const filename = (track, index, init) =>
  "segment-" +
  track.kind +
  "-" +
  (init ? "init" : String(index).padStart(6, "0")) +
  (track.map ? ".mp4" : ".ts");
const taskFor = (track, index, init, globalIndex, url) => ({
  index: globalIndex,
  filename: filename(track, index, init),
  track: track.kind,
  localKey: localKey(track, index, init),
  init,
  ...(url ? { url } : {}),
});
const entryFor = (s) => ({
  seq: s.sequence,
  urlHash: hash(s.url),
  duration: s.duration,
  discontinuity: s.discontinuity,
  pdt: s.pdt,
});
function chooseVariant(options, tracks, preferredVariantUrl, preferredAudioUrl) {
  if (!Array.isArray(options) || !options.length) return null;
  if (tracks.length)
    return options.find(
      (x) =>
        hash(x.url) === tracks[0].variant &&
        ((!x.audioUrl && tracks.length === 1) ||
          (x.audioUrl && tracks.length === 2 && hash(x.audioUrl) === tracks[1].variant)),
    ) || null;
  if (preferredVariantUrl)
    return options.find(
      (x) =>
        x.url === preferredVariantUrl &&
        (x.audioUrl || null) === (preferredAudioUrl || null),
    ) || null;
  return options[0];
}
class LiveStreamDownloader extends AdaptivePlaybackDownloader {
  constructor(options = {}, dependencies = {}) {
    super(options, dependencies);
    if (
      this.playbackSite !== "universal" ||
      this.playbackSourceType !== "hls" ||
      this.expectedPlanHash ||
      this.audioUrl
    )
      throw Error("Invalid native live recording source.");
    // Live playlists are parsed with the stricter rolling-HLS parser below;
    // the VOD parser used to authorize cross-CDN adaptive manifests rejects
    // these intentionally open-ended playlists.
    this.liveRecordingMode = true;
    this.durationLimit = validateDuration(options.liveRecordingSeconds);
    this.preferredVariantUrl = options.liveVariantUrl
      ? validatePublicUrl(options.liveVariantUrl, "universal-public")
      : null;
    this.preferredAudioUrl = options.liveAudioUrl
      ? validatePublicUrl(options.liveAudioUrl, "universal-public")
      : null;
    if (
      (this.preferredAudioUrl && !this.preferredVariantUrl) ||
      [this.preferredVariantUrl, this.preferredAudioUrl].filter(Boolean).some(
        (value) => !this.isAllowedResource("universal", value),
      )
    )
      throw Error("The selected live rendition is outside the public manifest origin.");
    this.connections = 1;
    this.finishRequested = false;
    this.pollDelay =
      dependencies.pollDelay ||
      ((ms, signal) => sleep(ms, undefined, { signal }));
    this.now = dependencies.now || Date.now;
    const verify = this.validateOutput;
    this.validateOutput = async (file, opts) => {
      const info = await verify(file, { ...opts, requireVideoAudio: true });
      const tolerance = Math.max(
        1.5,
        Math.min(5, this.recordedDuration * 0.02),
      );
      if (
        !info?.hasVideo ||
        !info?.hasAudio ||
        !Number.isFinite(info.duration) ||
        Math.abs(info.duration - this.recordedDuration) > tolerance
      )
        throw Error(
          "Recorded media duration or tracks do not match the verified live segments.",
        );
      if (this.journal.tracks.length === 2) {
        const executable = path.join(
          this.binPath,
          process.platform === "win32" ? "ffprobe.exe" : "ffprobe",
        );
        const { stdout } = await promisify(execFile)(
          executable,
          [
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,start_time,duration",
            "-of",
            "json",
            file,
          ],
          {
            signal: opts.signal,
            timeout: 30000,
            maxBuffer: 1024 * 1024,
            windowsHide: true,
          },
        );
        const streams = JSON.parse(stdout).streams || [],
          v = streams.filter((s) => s.codec_type === "video"),
          a = streams.filter((s) => s.codec_type === "audio");
        if (
          v.length !== 1 ||
          a.length !== 1 ||
          ![
            v[0].start_time,
            a[0].start_time,
            v[0].duration,
            a[0].duration,
          ].every((x) => Number.isFinite(Number(x))) ||
          Math.abs(Number(v[0].start_time) - Number(a[0].start_time)) > 0.35 ||
          Math.abs(Number(v[0].duration) - Number(a[0].duration)) > 0.5
        )
          throw Error("Recorded audio and video timelines do not match.");
      }
      return info;
    };
  }
  // The inherited transport verifies each HTTP response and calculates a SHA-256.
  // Only commit its in-memory state after syncing the complete live segment(s).
  async writeState() {}
  async checkpoint() {
    await writeDurable(this.statePath, JSON.stringify(this.journal));
  }
  async loadJournal() {
    let saved;
    try {
      const st = await fs.lstat(this.statePath);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 8 * 1024 * 1024)
        throw Error("Invalid live checkpoint.");
      saved = JSON.parse(await fs.readFile(this.statePath, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      return {
        version: VERSION,
        source: hash(this.url),
        limit: this.durationLimit,
        tracks: [],
        files: {},
        finished: false,
      };
    }
    if (
      saved.version !== VERSION ||
      saved.source !== hash(this.url) ||
      saved.limit !== this.durationLimit ||
      !Array.isArray(saved.tracks) ||
      ![1, 2].includes(saved.tracks.length) ||
      !saved.files ||
      typeof saved.finished !== "boolean"
    )
      throw Error("Live recording checkpoint identity is invalid.");
    const expected = [];
    for (const [ti, track] of saved.tracks.entries()) {
      if (
        track.kind !== ["video", "audio"][ti] ||
        !validHash(track.variant) ||
        (track.map !== null && !validHash(track.map)) ||
        !Number.isSafeInteger(track.period) ||
        track.period < 0 ||
        !Array.isArray(track.entries) ||
        track.entries.length > MAX_ENTRIES
      )
        throw Error("Live recording checkpoint track is invalid.");
      let last = null;
      if (track.map && saved.files[filename(track, 0, true)])
        expected.push(filename(track, 0, true));
      for (const [i, e] of track.entries.entries()) {
        if (
          !Number.isSafeInteger(e.seq) ||
          e.seq < 0 ||
          (last !== null && e.seq !== last + 1) ||
          !validHash(e.urlHash) ||
          !Number.isFinite(e.duration) ||
          e.duration <= 0 ||
          e.duration > 121 ||
          typeof e.discontinuity !== "boolean" ||
          !validPdt(e.pdt)
        )
          throw Error("Live recording checkpoint sequence is invalid.");
        last = e.seq;
        expected.push(filename(track, i, false));
      }
      if (
        track.map &&
        track.entries.length &&
        !saved.files[filename(track, 0, true)]
      )
        throw Error("Live initialization checkpoint is incomplete.");
    }
    if (
      saved.tracks.length === 2 &&
      (saved.tracks[0].entries.length !== saved.tracks[1].entries.length ||
        saved.tracks[0].entries.some(
          (v, i) => !pairMatches(v, saved.tracks[1].entries[i]),
        ))
    )
      throw Error("The saved live audio/video pairs are inconsistent.");
    if (
      Object.keys(saved.files).length !== expected.length ||
      expected.some(
        (f) =>
          !validHash(saved.files[f]?.sha256) ||
          !Number.isSafeInteger(saved.files[f]?.size) ||
          saved.files[f].size <= 0,
      )
    )
      throw Error("Live recording checkpoint files are incomplete.");
    return saved;
  }
  async prepareTransfer() {
    const signal = this.controller.signal;
    this.segmentDir = path.join(this.tempPath, "live-segments");
    await fs.mkdir(this.segmentDir, { recursive: true });
    this.statePath = path.join(this.segmentDir, "live-state.json");
    this.journal = await this.loadJournal();
    this.state = { files: this.journal.files };
    this.tasks = [];
    for (const track of this.journal.tracks) {
      if (track.map && this.journal.files[filename(track, 0, true)])
        this.tasks.push(taskFor(track, 0, true, this.tasks.length));
      for (const [i] of track.entries.entries())
        this.tasks.push(taskFor(track, i, false, this.tasks.length));
    }
    this.downloadedSize = await this.reuseVerifiedSegments();
    if (this.completedSegments.size !== this.tasks.length)
      throw Error(
        "A saved live segment is missing or corrupted. Recording cannot safely resume.",
      );
    this.recordedDuration = this.journal.tracks.length
      ? sum(this.journal.tracks[0])
      : 0;
    if (this.journal.finished) {
      if (!this.recordedDuration)
        throw Error("The live recording contains no media.");
      if (this.reserveTarget)
        Object.assign(
          this,
          await this.reserveTarget({ filename: this.filename }),
        );
      return this.recordedPlan();
    }
    const timer = setTimeout(
      () =>
        this.controller.abort(
          Error("Live recording exceeded its bounded session deadline."),
        ),
      (this.durationLimit * 2 + 120) * 1000,
    );
    timer.unref?.();
    try {
      const first = await this.readSnapshot(this.url);
      if (this.finishRequested && this.recordedDuration) {
        if (this.reserveTarget)
          Object.assign(
            this,
            await this.reserveTarget({ filename: this.filename }),
          );
        return this.finishPlan();
      }
      let urls = [this.url],
        snapshots = [first];
      if (first.kind === "master") {
        const chosen = chooseVariant(
          first.options,
          this.journal.tracks,
          this.preferredVariantUrl,
          this.preferredAudioUrl,
        );
        if (!chosen)
          throw Error(
            "No unchanged same-origin video and audio rendition is available.",
          );
        urls = [chosen.url, ...(chosen.audioUrl ? [chosen.audioUrl] : [])];
        snapshots = await Promise.all(urls.map((u) => this.readSnapshot(u)));
      }
      if (this.finishRequested && this.recordedDuration) {
        if (this.reserveTarget)
          Object.assign(
            this,
            await this.reserveTarget({ filename: this.filename }),
          );
        return this.finishPlan();
      }
      if (snapshots.some((s) => s.kind !== "media"))
        throw Error("Nested live master playlists are not supported.");
      if (
        this.journal.tracks.length &&
        this.journal.tracks.length !== urls.length
      )
        throw Error("The live track layout changed.");
      if (!this.recordedDuration && snapshots.some((s) => s.ended))
        throw Error(
          "This stream has ended. Analyze it again for a VOD download.",
        );
      if (!this.journal.tracks.length)
        this.journal.tracks = snapshots.map((s, i) => ({
          kind: ["video", "audio"][i],
          variant: hash(urls[i]),
          map: s.map ? hash(s.map.url) : null,
          period: s.period,
          entries: [],
        }));
      const tracks = this.journal.tracks,
        paired = tracks.length === 2;
      if (tracks.some((t, i) => t.variant !== hash(urls[i])))
        throw Error("The live rendition changed; start a new recording.");
      if (this.reserveTarget)
        Object.assign(
          this,
          await this.reserveTarget({ filename: this.filename }),
        );
      let lastProgress = this.now(),
        lastSequence = tracks.map(() => null);
      for (;;) {
        signal.throwIfAborted();
        if (this.finishRequested && this.recordedDuration)
          return this.finishPlan();
        for (const [i, track] of tracks.entries()) {
          const snapshot = snapshots[i];
          if (snapshot.kind !== "media")
            throw Error("The live rendition changed type.");
          if (lastSequence[i] !== null && snapshot.sequence < lastSequence[i])
            throw Error("The live media sequence moved backwards.");
          lastSequence[i] = snapshot.sequence;
          if (
            snapshot.period !== track.period ||
            (snapshot.map ? hash(snapshot.map.url) : null) !== track.map
          )
            throw Error(
              "Live initialization or discontinuity changed; recording stopped without publishing.",
            );
          const last = track.entries.at(-1);
          if (last && snapshot.segments.at(-1).sequence < last.seq)
            throw Error("Live sequence reset; recording cannot safely resume.");
          if (last && last.seq + 1 < snapshot.sequence)
            throw Error(
              "A live segment was missed after a network interruption. Partial recording retained; no incomplete file published.",
            );
          for (const e of track.entries.slice(-600)) {
            const observed = snapshot.segments[e.seq - snapshot.sequence];
            if (
              observed &&
              (hash(observed.url) !== e.urlHash ||
                observed.duration !== e.duration ||
                (e.pdt !== null &&
                  observed.pdt !== null &&
                  Math.abs(observed.pdt - e.pdt) > 1000))
            )
              throw Error("Previously recorded live media identity changed.");
          }
          if (track.map && !this.journal.files[filename(track, 0, true)]) {
            await this.downloadTask(track, snapshot.map.url, 0, true);
            await this.checkpoint();
          }
        }
        const candidates = tracks.map((t, i) =>
          t.entries.length
            ? snapshots[i].segments.filter(
                (s) => s.sequence > t.entries.at(-1).seq,
              )
            : snapshots[i].segments,
        );
        if (!tracks[0].entries.length) {
          if (paired) {
            // Same master audio group, plus an unambiguous common program timestamp.
            // Sequence numbers may differ between renditions and are never paired by proximity.
            const pair = candidates[0]
              .slice()
              .reverse()
              .map((v) => ({
                v,
                matches: candidates[1].filter((a) => pairMatches(v, a)),
              }))
              .find((p) => p.matches.length === 1);
            if (!pair)
              throw Error(
                "No unambiguous common program timestamp exists for the live audio/video tracks.",
              );
            candidates[0] = candidates[0].filter(
              (s) => s.sequence >= pair.v.sequence,
            );
            candidates[1] = candidates[1].filter(
              (s) => s.sequence >= pair.matches[0].sequence,
            );
          } else candidates[0] = candidates[0].slice(-1);
        }
        const count = paired
          ? Math.min(candidates[0].length, candidates[1].length)
          : candidates[0].length;
        for (let n = 0; n < count; n++) {
          const segments = candidates.map((list) => list[n]);
          if (tracks[0].entries.length >= MAX_ENTRIES)
            throw Error("Live recording segment limit reached.");
          if (paired && !pairMatches(segments[0], segments[1]))
            throw Error(
              "Live audio and video segment timelines differ; recording stopped without publishing.",
            );
          for (const [i, track] of tracks.entries()) {
            const segment = segments[i],
              last = track.entries.at(-1);
            if (last && segment.sequence !== last.seq + 1)
              throw Error("A live sequence was skipped.");
            if (last && segment.discontinuity)
              throw Error(
                "Live stream discontinuity requires a separate recording.",
              );
            await this.downloadTask(
              track,
              segment.url,
              track.entries.length,
              false,
            );
          }
          // Commit one complete media interval, atomically for paired renditions.
          for (const [i, track] of tracks.entries())
            track.entries.push(entryFor(segments[i]));
          this.recordedDuration += segments[0].duration;
          await this.checkpoint();
          lastProgress = this.now();
          this.setStatus("downloading", {
            phase: "Recording live stream",
            recordedSeconds: Math.floor(this.recordedDuration),
            recordingLimitSeconds: this.durationLimit,
          });
          if (
            this.recordedDuration >= this.durationLimit ||
            this.finishRequested
          )
            break;
        }
        const ended = snapshots.every((s) => s.ended);
        if (
          ended &&
          paired &&
          !this.finishRequested &&
          candidates[0].length !== candidates[1].length &&
          this.recordedDuration < this.durationLimit
        )
          throw Error(
            "The stream ended with unmatched live audio/video segments.",
          );
        if (
          this.recordedDuration >= this.durationLimit ||
          ended ||
          (this.finishRequested && this.recordedDuration)
        )
          return this.finishPlan();
        const target = Math.min(...snapshots.map((s) => s.target));
        if (
          this.now() - lastProgress >
          Math.max(30000, Math.min(90000, target * 4000))
        )
          throw Error("The live stream stopped advancing.");
        await this.pollDelay(
          Math.max(500, Math.min(5000, target * 500)),
          signal,
        );
        if (this.finishRequested && this.recordedDuration)
          return this.finishPlan();
        snapshots = await Promise.all(urls.map((u) => this.readSnapshot(u)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  async finishPlan() {
    this.controller.signal.throwIfAborted();
    if (!this.recordedDuration)
      throw Error("No complete live media was captured.");
    if (
      this.journal.tracks.length === 2 &&
      Math.abs(sum(this.journal.tracks[0]) - sum(this.journal.tracks[1])) > 0.5
    )
      throw Error("The recorded track lengths differ.");
    this.journal.finished = true;
    await this.checkpoint();
    return this.recordedPlan();
  }
  finishRecording() {
    if (
      !["connecting", "downloading"].includes(this.status) ||
      this.wantedState ||
      this.controller.signal.aborted
    )
      return false;
    this.finishRequested = true;
    return true;
  }
  async readSnapshot(url) {
    for (let attempt = 0; ; attempt++) {
      if (this.finishRequested && this.recordedDuration) return null;
      try {
        const result = await this.fetchManifest(url, "hls");
        return parseLiveHls(result.body, result.url);
      } catch (e) {
        this.controller.signal.throwIfAborted();
        if (
          attempt >= 4 ||
          !(e.retryable || e.statusCode === 429 || e.statusCode >= 500)
        )
          throw e;
        await this.pollDelay(
          Math.max(250, Math.min(10000, e.retryAfterMs || 500 * 2 ** attempt)),
          this.controller.signal,
        );
      }
    }
  }
  async downloadTask(track, url, index, init) {
    const task = taskFor(track, index, init, this.tasks.length, url);
    const target = path.join(this.segmentDir, task.filename);
    // Only an uncommitted orphan at this exact job-owned filename is removed.
    await fs.rm(target, { force: true });
    await this.downloadSegment(task);
    const item = this.state.files[task.filename];
    if (!item?.size) throw Error("The live segment was empty.");
    const handle = await fs.open(target, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await syncDirectory(this.segmentDir);
    this.tasks.push(task);
  }
  recordedPlan() {
    return {
      type: "hls",
      separateAudio: this.journal.tracks.length === 2,
      strictPair: this.journal.tracks.length === 2,
      tracks: this.journal.tracks.map((track) => ({
        name: track.kind,
        map: track.map ? localKey(track, 0, true) : null,
        segments: track.entries.map((e, i) => ({
          duration: e.duration,
          discontinuity: e.discontinuity,
          resource: { localKey: localKey(track, i, false) },
        })),
      })),
    };
  }
  progress() {
    return {
      ...super.progress(),
      recordedSeconds: Math.floor(this.recordedDuration || 0),
      recordingLimitSeconds: this.durationLimit,
    };
  }
}
module.exports = { LiveStreamDownloader, pairMatches, chooseVariant };

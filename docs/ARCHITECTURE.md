# Architecture and lifecycle contracts

## System overview

The main process owns the transfer services. Browser and renderer entry points use separate, validated boundaries.

```mermaid
flowchart TD
    Browser["Browser Assistant"] -->|Authenticated loopback bridge| Main["Electron main process"]
    UI["Sandboxed React renderer"] -->|Validated preload IPC| Main
    Native["Native messaging launcher"] -->|Bootstrap and cold start| Main
    Main --> Queue["Queue and persistence"]
    Queue --> HTTP["HTTP and file transfer engines"]
    Queue --> Media["Media tools and provider handling"]
    Queue --> Torrent["WebTorrent engine"]
    Queue --> DB["Local SQLite and checkpoints"]
    HTTP --> Files["File publication"]
    Media --> Files
    Torrent --> Files
```

## Processes

- Electron main owns services, SQLite, filesystem/shell, native dialogs and validated IPC.
- Sandboxed/context-isolated renderer uses a fixed preload allowlist. IPC checks the actual main frame/sender; no generic filesystem or shell execution API is exposed.
- `createServices` composes bounded asynchronous HTTP streams, media and torrent engines, cached completion previews, validated settings, browser tooling and the local bridge. The explicit Vite-only preview reuses these services with an isolated database and returns errors for desktop-only actions.
- The primary browser transport is a provisioned, authenticated loopback WebSocket. The Windows native launcher is a compiled C# bootstrap/cold-start fallback. It relays standard I/O to the installed Electron runtime with `ELECTRON_RUN_AS_NODE=1`, which runs the JS framing bridge. Native manifests contain executable path, stdio type and exact extension allowlist—not unsupported argument fields.

## Transfer states

`paused / queued → connecting → downloading → processing → completed`, or `failed / retrying / cancelled`. Slots count active engines until their start promise settles. Pause/cancel must await streams/process trees before a new engine is allowed to write the same job's partials. Queue insertion and manual retry are idempotent for active jobs.

- HTTP: capability probe uses an actual range response. Entity ETag / Last-Modified / total size and segment layout are persisted next to ID-scoped partials. Exact Content-Range, length and final stat are verified. Unknown total remains unknown until end of stream. Atomic same-directory hard link fails if an existing target appears; no overwrite.
- Segments use bounded-memory asynchronous streams rather than one worker thread per range. A single capability request replaces the old HEAD-plus-range sequence when possible. Bounded keep-alive agents reuse connections without imposing a speed limit. Throttle requests go to one per-transfer limiter, so parallel connections do not multiply the configured speed limit. On sibling failure streams are stopped and awaited. Assembly streams parts, then validates final byte count.
- Media: yt-dlp is optional and is installed into the user's managed tools folder only after its pinned SHA-256 digest is verified. FFmpeg remains a packaged, shared dependency. Full job IDs isolate output and partial cleanup (never a shared eight-character prefix). A recent analyzed selection generates the yt-dlp format selector. Machine-readable progress is streamed, audio merging requires FFmpeg, and final completion requires successful process exit plus an actual nonempty reported file inside the expected destination. Pause uses continuation files; some websites cannot resume and may restart. Analysis retains at most 20 entries for 30 minutes and exposes only legitimately returned descriptions, tags, thumbnail renditions and manual/automatic caption catalogs. Independent and alongside-video subtitles use the same managed queue; SRT/VTT conversion requires FFmpeg when the source does not directly provide the requested format.
- Torrents: per-job WebTorrent clients use an ID-isolated destination folder, verify pieces and persist data on pause; resume reopens/rechecks files. Completion stops seeding. Cancellation stops the client but retains verified pieces; torrent directories are never recursively deleted by a generic file/history action. A local TCP transfer is an installed-app CI gate; no public-tracker speed claims are made.


## Transfer integrity

The HTTP transfer pipeline is deliberately separate from queue and UI concerns:

- Each job stores ID-scoped partial files and a versioned segment checkpoint in its private work directory.
- A segment checkpoint is written to a temporary file, flushed, and atomically renamed. The part file is synced before its committed offset advances. On restore, bytes beyond the durable offset are truncated; if the physical file is shorter, the checkpoint is reduced to the available prefix.
- Resume requires a matching representation identity. Strong ETag / If-Range and exact Content-Range, byte count and final file size prevent combining bytes from different source versions. Compressed range responses are not accepted.
- When a whole-file checksum is available, it is verified before publication. The final destination is published without overwriting an existing entry, using an atomic hard link or a synced same-destination staging copy when work and destination volumes differ.
- If publication fails, the verified resumable work remains available for recovery. A failed, truncated or mismatched transfer is never reported as a completed file.

These are core correctness contracts. Changes to durable partials, checksum verification or atomic publication require characterization tests against their current behavior before refactoring.

### Refresh an expired HTTP link

For an ordinary HTTP(S) file with a private work directory, the existing **Refresh Link** action saves the replacement address and keeps its checkpoint. Resume probes the replacement URL before opening the partial for writing. A matching final resource and its validators can continue from the durable offsets. A different final URL requires the replacement response to supply the original whole-file SHA-256 and the same total length. The complete file must still pass SHA-256 verification before publication. A failed identity check leaves the original checkpoint available for another attempt. A different file can be added as a new download.

The recovery intent is stored with the job in SQLite and forwarded to the HTTP worker. The checkpoint format and job ID stay the same, so an interrupted recovery can retry after restarting the app. Old request headers and the previous scoped cookie jar are dropped when the source address changes. A browser refresh can supply its own validated session headers through the existing handoff.

### Retry interrupted HTTP ranges

An individual range can retry a short HTTP throttle while the shared connection budget backs off that origin. Longer server-requested waits return to queue retry policy and free the active download slot. Transport failures can use additional attempts while each response advances the durable offset by at least 256 KiB. Consecutive stalls and the overall retry allowance both have fixed limits. Retries resume from synced offsets and keep the same range validation and final integrity checks.

The connection budget groups rejections from already admitted sockets. It reduces the limit once for a new throttle and adjusts it as rejected sockets leave, while honoring the origin's retry deadline. A range that committed a meaningful prefix can reconnect without a separate delay. Stalled ranges use the existing backoff and retry caps.

### Media discovery and scan help

The browser picker can list TikTok renditions from the current document when their metadata proves the exact post and player selection. This can skip the playback lookup and the post refetch. Unknown or changed players retain the existing confirmation and capture paths. Public HLS discovery validates up to eight references in batches of three through the existing public transport policy and preserves display order. A failed manifest stays unavailable.

The browser's Website resources panel offers recovery advice when a scan cannot produce an actionable resource. It can consult Chrome's on-device Prompt API only when the model is already available and the user asks for advice. The model receives a fixed scan outcome and can select a predefined suggestion. URLs, page content, cookies, raw errors and credentials stay outside that interface. The same guidance has a deterministic fallback, and all actions remain under user control.

Media Studio has a separate recovery path. `media:get-formats` returns a tagged success or failure result because Electron IPC drops custom properties from thrown errors. `media-failure.js` maps provider failures to an allowlisted code and fixed safe message; `media-result.mjs` validates the reply in the renderer before `MediaPage.jsx` shows localized guidance. Only transient network failures expose a manual retry. This is deterministic recovery guidance, not an in-app language model or a new media extractor.

The recovery path uses `media-attribution.js` to identify the native player and its browser-selected source. For a player inside an open shadow root, the selected source must have a recognized media type and loaded playback data. A direct listener records encrypted playback because those events do not cross the component boundary. The handoff repeats the scan and verifies the source identity. Closed roots and unverified blob streams stay unresolved.

`background.js` binds scan results to the source tab and reports eligibility for public analysis. `scan-recovery-policy.js` builds a plan from that eligibility and the bounded scan outcome. A ready local model can order the predefined choices, with deterministic guidance available on every supported browser. `popup.js` renders the recommendations and accepts an explicit click. Public analysis rechecks browser evidence and sends the same HTTPS page to the existing Media Studio handoff with site cookies disabled. Existing desktop provider validation governs public requests and any resulting download. A newer scan cancels prior advice and supersedes its controls.

`scan-recovery-policy.js` now owns the recovery rules. It uses bounded counts of active, protected, and loading players. Decisive evidence, such as one loading player or multiple active players, selects guidance immediately on every browser. `scan-assistant.js` accepts an optional local model for ambiguous cases, validates its choice, and falls back if it misses its deadline. `scan-recovery-ui.js` owns the cancellable controls. Watching for a loading player spends at most four passive scans in one short window, each bound to the original page, with no playback action or automatic download. The Browser Assistant remains usable with the browser's usual site permission and protection settings.

## Download manager module boundaries

`DownloadManager.js` owns intake validation, duplicate detection, job construction and engine event wiring. The supporting modules separate the responsibilities without changing the public manager API:

- `DownloadQueue.js`: monotonic queue order, manual reordering, scheduling, retry, pause/resume/cancel and shutdown.
- `DownloadPersistence.js`: progress batching, repository writes, destination reservation, restore and history cleanup.
- `DownloadSessions.js`: browser session-header handling and encrypted session-vault lifecycle.
- `DownloadManagerShared.js`: shared active-state, scheduling and safe persistent-header rules.

The active torrent transfer engine is WebTorrent. Remote `.torrent` metadata retrieval is a bounded HTTP helper; there is no second aria2 transfer engine in the runtime.

## SQLite / preferences

WAL + busy timeout; v1 additive migration to `metadata`. Prepared hot-path statements are reused. Renderer progress is batched at 150 ms and persistence at 2 seconds, with terminal/shutdown flushing. Core searchable columns stay intact; structured metadata retains explicit names, real output paths, media selection, browser transfer identity, completion time, retry state and validated transfer information. Settings use JSON values with an allowlist, type/range/path validation and actual runtime consumers. Connection / per-download rate changes apply on new/resumed jobs; concurrency and browser enablement take effect immediately.

No passwords or tokens are logged. Per-user bridge identity and native configuration are local app-data files, never source files. Unix files are mode 0600 / executable launcher 0700; Windows relies on the current user's app-data ACL. The checked-in extension key is **public** and fixes extension ID; it is not a signing key.

## Browser protocol

1. A prepared extension opens `ws://127.0.0.1:29615` with its browser-specific 256-bit credential. A generic/legacy extension can ask the authenticated native adapter for that direct credential once and persist it locally; explicit recovery-key entry is the final fallback.
2. Extension sends `hello` with protocol version 2, configured browser ID, stable extension ID and version. The server binds the credential to that browser identity and tracks actual heartbeat recency; a bare socket never counts as connected.
3. After bootstrap, the persistent WebSocket is the primary path. Exponential retry reconnects it after extension service-worker, browser or desktop restart. Native Messaging is retained only for secure bootstrap and cold start.
4. Download requests carry a request ID. File requests are queued or explicitly acknowledged as **review**; media requests are acknowledged as **analyze**, not fake download success.
5. Ordinary intercepted requests also carry a browser transfer ID, available filename/cookies/referer/user-agent metadata and an intercepted marker. The browser pauses first. Accepted desktop IDs and pending reviews are deduplicated by source/transfer ID; `download-status` reconciles ambiguous reconnects. Main-to-extension commands cancel or resume only the matching native entry.
6. Definitive request failure resumes native. Unpausable and private transfers remain native. Accepted transfers never deliberately resume the browser copy after cleanup failure. Reviews remain paused across temporary disconnection; dismissal/resume, acceptance/cancel, or clean desktop shutdown resolves them.
7. A matching response or clear timeout/error reaches the popup / media action. URLs and protocol are validated again at the manager boundary.

The WebSocket binds loopback, validates `Host` and origin, uses timing-safe authentication, bounds payload/header/string counts, rejects browser/credential mismatches and unauthenticated requests, limits pending confirmations, and serializes requests per session. Browser, native and recovery credentials are separate. It is not a remotely exposed or unrestricted localhost backend. The development preview uses same-origin relative requests to Vite and is not included in production.

When none of the eligible frames answers the scanner, the popup shows a site-access recovery state. A native playback failure withdraws that player’s source and disables public-analysis recovery for the scan. Sources declared as HLS or DASH remain available to the desktop parser when the browser reports an unsupported source. Explicit file links and working players remain selectable.

## Completion previews

Only completed regular files are eligible. Visible rows request previews lazily through validated IPC. Electron's OS thumbnail API is preferred; bounded FFmpeg frame extraction supports images, video and audio cover art when OS thumbnails are unavailable. A SHA-256 key includes path, size, mtime and thumbnail version. Generation is serialized, child processes are stopped on shutdown, files are written atomically, IPC responses are capped at 300 KiB, and disk pruning bounds the cache to 500 files / 64 MiB. The renderer retains at most 100 small data URLs. Full media files are never read into renderer memory; unsupported formats retain their normal icon.

## Shutdown and packaging

An asynchronous Electron shutdown guard stops the bridge and awaits engines before closing SQLite. Tray-close behavior is honored only when a tray actually exists. Builders require renderer, both extension manifests, native modules, tools, licenses and a real Windows launcher. A standalone installer helper prepares direct credentials/folders for all targets and registers native fallback in HKCU across both Windows registry views without opening SQLite or binding the bridge port. Packaged startup repairs stale version/path provisioning. No browser policy or profile edits are used. Uninstall removes only registrations/files owned by the app and preserves history/downloads. Browser-side add-ons must be removed through browser UI.

## Processing progress is not published completion

After a positioned range loses its connection, the file writer drains its bounded queue of bytes from the validated response. Eligible shared-checkpoint ranges can retry from the last completed write in the same process. Recovery after restart uses synced offsets. The final barrier persists eligible written bytes when all writers settle, including on pause. Pause, cancellation, and downstream validation or disk errors still stop the pipeline through its abort or error path.

Fresh positioned files up to 64 MiB use regular allocation. Large and existing partials can use Windows sparse allocation. Eligible medium-size transfers start shared checkpoints with 8 MiB of dirty data. After all positioned writers settle, checksum verification can read the finished file while the final checkpoint syncs it. Publication waits for both. A supplied SHA-256 skips discovery of guessed checksum sidecar URLs. Explicitly advertised checksums still participate in integrity checks.

After all HTTP segments are verified, processing snapshots expose the exact network byte count, zero network speed and unknown ETA. Output remains unpublished until assembly, final stat/length checks and atomic no-overwrite publication succeed. The regression asserts both truthful processing progress and absence of a completed destination at that boundary.

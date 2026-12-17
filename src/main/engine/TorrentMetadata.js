"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { readRemoteTorrent } = require("./remote-torrent");

const MAX_METADATA_BYTES = 16 * 1024 * 1024;

function trackerUrlsFromMagnet(source) {
  try {
    return [
      ...new Set(new URL(source).searchParams.getAll("tr").filter(Boolean)),
    ];
  } catch {
    return [];
  }
}

function metadataResult(torrent, torrentFile, trackers = []) {
  if (!torrent?.files?.length)
    throw new Error("No files were found in this torrent.");
  const bytes = Buffer.from(torrentFile || []);
  if (!bytes.length || bytes.length > MAX_METADATA_BYTES)
    throw new Error("Torrent metadata is empty or exceeds the 16 MB limit.");
  return {
    name: torrent.name || "Torrent",
    infoHash: torrent.infoHash || "",
    comment: torrent.comment || "",
    length:
      torrent.length ||
      torrent.files.reduce((sum, file) => sum + file.length, 0),
    trackers,
    torrentFileBase64: bytes.toString("base64"),
    files: torrent.files.map((file, index) => ({
      index: index + 1,
      path: file.path,
      name: path.basename(file.path),
      length: file.length,
    })),
  };
}

async function inspectTorrent(
  source,
  { timeoutMs = 90000, trackers = [], signal, clientFactory } = {},
) {
  if (!source) throw new Error("Choose a torrent file or enter a magnet link.");
  signal?.throwIfAborted();
  let parsed;
  if (/^magnet:/i.test(source)) {
    const { default: WebTorrent } = await import("webtorrent");
    const staging = await fs.mkdtemp(
      path.join(os.tmpdir(), "downbound-metadata-"),
    );
    let client;
    try {
      await fs.writeFile(
        path.join(staging, ".downbound-owner"),
        String(process.pid),
        { flag: "wx" },
      );
      client = clientFactory ? clientFactory(WebTorrent) : new WebTorrent({ maxConns: 96, utp: true });
      parsed = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error, result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          error ? reject(error) : resolve(result);
        };
        const timeout = setTimeout(
          () =>
            finish(
              new Error(
                "Torrent file list was not available within 90 seconds. Check the magnet link and peer connection.",
              ),
            ),
          timeoutMs,
        );
        const abort=()=>finish(new Error("Torrent inspection cancelled."));
        signal?.addEventListener("abort",abort,{once:true});
        if(signal?.aborted){abort();return;}
        client.once("error", (error) => finish(error));
        let torrent;
        try{torrent = client.add(source, {
          path: staging,
          deselect: true,
          announce: trackerUrlsFromMagnet(source).length ? [] : trackers,
        });}catch(error){finish(error);return;}
        torrent.once("error", (error) => finish(error));
        torrent.once("metadata", () => {
          try {
            torrent.pause();
            finish(null,metadataResult(torrent,torrent.torrentFile,trackerUrlsFromMagnet(source).length?trackerUrlsFromMagnet(source):trackers));
          }catch(error){finish(error);}
        });
      });
    } finally {
      if (client) await new Promise((resolve) => client.destroy(resolve));
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    }
    return parsed;
  }

  let data;
  if (/^https?:\/\//i.test(source)) data = await readRemoteTorrent(source,{signal});
  else {
    if (!path.isAbsolute(source))
      throw new Error("Choose a local .torrent file.");
    data = await fs.readFile(source);
  }
  const parseTorrent = (await import("parse-torrent")).default;
  const torrent = await parseTorrent(data);
  if (!torrent?.files?.length)
    throw new Error("No files were found in this torrent.");
  return metadataResult(torrent, data, torrent.announce || []);
}

module.exports = { inspectTorrent };

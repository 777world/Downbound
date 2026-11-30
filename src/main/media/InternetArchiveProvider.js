"use strict";
const { providerManifest } = require("./MediaProviderRegistry");
const { request } = require("../engine/http");
const { validatePublicUrl } = require("../engine/public-transfer-policy");

const MAX_BYTES = 3 * 1024 * 1024;
const POLICY = "archive-public";
const TYPES = Object.freeze({ mp4:"video/mp4", m4v:"video/mp4", webm:"video/webm",
  mkv:"video/x-matroska", mov:"video/quicktime", avi:"video/x-msvideo",
  mp3:"audio/mpeg", m4a:"audio/mp4", wav:"audio/wav", flac:"audio/flac",
  opus:"audio/opus", ogg:"audio/ogg", aac:"audio/aac" });

function identifierFromUrl(raw) {
  try {
    const url = new URL(validatePublicUrl(raw, POLICY));
    if (!["archive.org", "www.archive.org"].includes(url.hostname)) return null;
    const match = /^\/details\/([^/]+)\/?$/.exec(url.pathname);
    const id = match && decodeURIComponent(match[1]);
    return id && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(id) ? id : null;
  } catch { return null; }
}
function isRestricted(value) {
  return value !== undefined && value !== null &&
    !["", "0", "false", "no"].includes(String(value).trim().toLowerCase());
}
function text(value, max) {
  return typeof value === "string" ? value.replace(/<[^>]*>/g, " ")
    .replace(/&amp;/gi, "&").trim().slice(0,max) : "";
}
function number(value, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= max ? n : null;
}
function mediaFormat(file, id, index) {
  if (!file || isRestricted(file.private) || isRestricted(file.drm)) return null;
  const name = file.name;
  if (typeof name !== "string" || name.length > 1024 ||
      /[\\\x00-\x1f]/.test(name)) return null;
  const parts = name.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) return null;
  const filename = parts.at(-1);
  if (!filename.isWellFormed() || parts.some(part => !part.isWellFormed())) return null;
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1].toLowerCase();
  if (!Object.hasOwn(TYPES, ext)) return null;
  const mimeType = TYPES[ext];
  const group = mimeType.startsWith("audio/") ? "audio" : "video";
  const height = number(file.height, 8192);
  const label = text(file.format, 80) || ext.toUpperCase();
  return {
    formatId: "archive-" + index, group, ext, quality: height ? height + "p · " + label : label,
    height, width: number(file.width,8192), filesize: number(file.size),
    hasVideo: group === "video", hasAudio: group === "audio", audioUnknown: group === "video",
    mergeAudio: false, approximateSize: false, protocol: "https",
    transfer: { url: "https://archive.org/download/" + encodeURIComponent(id) + "/" + parts.map(encodeURIComponent).join("/"),
      filename: Array.from(filename.slice(0, -(ext.length + 1))).slice(0, 190).join("") + "." + ext,
      mimeType, networkPolicy: POLICY },
  };
}

class InternetArchiveProvider {
  constructor({ requestImpl = request, timeoutMs = 12000 } = {}) {
    this.request = requestImpl;
    this.timeoutMs = timeoutMs;
    this.manifest = providerManifest({ id:"internet-archive", version:"1.0.0",
      platforms:["internet-archive"], capabilities:["metadata","format-analysis","direct-http"],
      minimumCoreVersion:require("../../../package.json").version,
      permissions:["network:https://archive.org/metadata","network:https://archive.org/download"] });
    this.id = this.manifest.id;
  }
  supports(url) { return Boolean(identifierFromUrl(url)); }
  async initialize() {}
  async shutdown() {}
  async getFormats(url, {signal} = {}) {
    const id = identifierFromUrl(url);
    if (!id) throw new Error("Choose a public Internet Archive item page.");
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const { response } = await this.request("https://archive.org/metadata/" + encodeURIComponent(id), {
      networkPolicy:POLICY, headers:{Accept:"application/json"}, signal:combined, timeout:this.timeoutMs,
      sameOriginOnly:true,
    });
    let data;
    try {
      if (response.statusCode !== 200)
        throw new Error("Internet Archive metadata request failed (HTTP " + response.statusCode + ").");
      if (Number(response.headers["content-length"]) > MAX_BYTES) throw new Error("Archive metadata exceeds the size limit.");
      const chunks = [];
      let size = 0;
      for await (const chunk of response) {
        combined.throwIfAborted();
        size += chunk.length;
        if (size > MAX_BYTES) throw new Error("Archive metadata exceeds the size limit.");
        chunks.push(Buffer.from(chunk));
      }
      data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } finally { response.destroy(); }
    const metadata = data?.metadata;
    if (!metadata || data.error || isRestricted(data.is_dark) ||
        isRestricted(metadata["access-restricted-item"]) || !Array.isArray(data.files))
      throw new Error("This Internet Archive item is unavailable or access restricted.");
    const formats = data.files.map((file,index) => mediaFormat(file,id,index)).filter(Boolean)
      .sort((a,b) => (b.height || 0) - (a.height || 0)).slice(0,200);
    if (!formats.length) throw new Error("This item has no supported public audio or video files.");
    const tags = Array.isArray(metadata.subject) ? metadata.subject : [metadata.subject];
    return { result: {
      title:text(metadata.title,240) || id, description:text(metadata.description,12000),
      tags:tags.slice(0,100).map(tag=>text(tag,160)).filter(Boolean),
      extractor:"Internet Archive", duration:null, live:false, thumbnail:null, thumbnails:[], subtitles:[],
      formats, directDownloadOnly:true,
    }, tools:{ytdlp:false,ffmpeg:false} };
  }
}

module.exports = { InternetArchiveProvider, identifierFromUrl };

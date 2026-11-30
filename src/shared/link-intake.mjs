const mediaHost =
  /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|twitch\.tv|soundcloud\.com|dailymotion\.com|tiktok\.com|instagram\.com|facebook\.com|twitter\.com|x\.com|bilibili\.com|reddit\.com|kick\.com|bandcamp\.com|dai\.ly)\.?$/i;
const directMedia =
  /\.(mp4|m4v|mov|webm|mkv|avi|mp3|m4a|ogg|flac|wav|aac|opus)$/i;
export const BATCH_LIMIT = 50;

function canonicalBitTorrentHash(value) {
  const match = /^urn:btih:([a-f\d]{40}|[a-z2-7]{32})$/i.exec(value);
  if (!match) return null;
  const hash = match[1];
  if (hash.length === 40) return hash.toLowerCase();

  // Decode the 160-bit Base32 representation into the same identity as hex.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let buffer = 0;
  let bits = 0;
  let hex = "";
  for (const character of hash.toUpperCase()) {
    buffer = (buffer << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      hex += ((buffer >> bits) & 255).toString(16).padStart(2, "0");
      buffer &= (1 << bits) - 1;
    }
  }
  return hex;
}

export function isArchiveItem(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !["archive.org", "www.archive.org"].includes(url.hostname) ||
        url.port || url.username || url.password) return false;
    const match = /^\/details\/([^/]+)\/?$/.exec(url.pathname);
    return Boolean(match && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(decodeURIComponent(match[1])));
  } catch { return false; }
}

export function isPeerTubeItem(value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !host.includes(".") || host.length > 253 || /^[\d.]+$/.test(host) ||
        /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host) ||
        !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
    return /^\/(?:w|videos\/watch|videos\/embed)\/(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[1-9A-HJ-NP-Za-km-z]{20,24})\/?$/.test(url.pathname);
  } catch { return false; }
}

export function commonsFileTitle(value) {
  try {
    const url=new URL(value);
    if(url.protocol!=="https:"||url.hostname!=="commons.wikimedia.org"||url.port||url.username||url.password||url.search||url.hash)return null;
    if(!url.pathname.startsWith("/wiki/"))return null;
    const title=decodeURIComponent(url.pathname.slice(6)).replaceAll("_"," ");
    if(/[<>\[\]{}|#?]/.test(title))return null;
    if(title.length>245||!/^File:[^/\\\x00-\x1f\x7f]+\.(?:webm|ogv|ogg|oga|opus|mp3|flac|wav|mp4|m4a)$/i.test(title))return null;
    return title;
  }catch{return null;}
}

export function redditManifestIdentity(value) {
  try {
    const url=new URL(value);
    if(url.protocol!=="https:"||url.hostname!=="v.redd.it"||url.username||url.password||url.port||url.hash)return null;
    const match=/^\/([a-z0-9_-]{3,80})\/(DASHPlaylist\.mpd|HLSPlaylist\.m3u8)$/i.exec(url.pathname);
    if(!match)return null;
    return {id:match[1],url:url.href,sourceType:match[2].toLowerCase().endsWith(".mpd")?"dash":"hls",policy:"reddit-public:"+match[1]};
  }catch{return null;}
}

export function classifyLink(value) {
  const input = String(value || "").trim();
  if (!input || input.length > 8192 || /[\r\n]/.test(input)) return null;
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol === "magnet:") {
    const hashes = new Set(
      url.searchParams.getAll("xt").map(canonicalBitTorrentHash).filter(Boolean),
    );
    const hash = hashes.size === 1 ? hashes.values().next().value : null;
    return hash
      ? {
          url: input,
          kind: "torrent",
          key: "urn:btih:" + hash,
          kinds: ["torrent"],
        }
      : null;
  }
  if (
    !["http:", "https:", "ftp:", "ftps:", "sftp:"].includes(url.protocol) ||
    !url.hostname
  )
    return null;
  if (url.protocol === "sftp:") {
    try {
      const remote = decodeURIComponent(url.pathname);
      if (url.username || url.password || url.search || url.hash || !remote.startsWith("/") || remote.endsWith("/") || /[\x00-\x1f\x7f\\]/.test(remote)) return null;
    } catch { return null; }
    return { url: url.href, kind: "file", key: url.href, kinds: ["file"], requiresAuth: true };
  }
  const web = url.protocol === "http:" || url.protocol === "https:";
  if (web && /\.torrent$/i.test(url.pathname)) {
    return {
      url: url.href,
      kind: "torrent",
      key: url.href,
      kinds: ["torrent", "file"],
    };
  }
  const kind =
    web && (isArchiveItem(url.href) || isPeerTubeItem(url.href) || commonsFileTitle(url.href) || redditManifestIdentity(url.href) ||
      (mediaHost.test(url.hostname) && !directMedia.test(url.pathname)))
      ? "media"
      : "file";
  return {
    url: url.href,
    kind,
    key: url.href,
    kinds: web ? ["file", "media", "torrent"] : ["file"],
  };
}

export function intakeLines(value) {
  return String(value || "")
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

export function openLinkIntake(value, ui, { allowFile = true } = {}) {
  const lines = intakeLines(value);
  if (lines.length > 1) {
    if (!lines.slice(0, BATCH_LIMIT).some(classifyLink)) return false;
    ui.setDetails(null);
    ui.setAddModal({
      batch: true,
      text: lines.slice(0, BATCH_LIMIT + 1).join("\n"),
    });
    return true;
  }
  const link = classifyLink(lines[0]);
  if (!link || (!allowFile && link.kind === "file")) return false;
  ui.setDetails(null);
  if (link.kind === "media") {
    ui.setAddModal(null);
    ui.openMedia(link.url);
  } else if (link.kind === "torrent") {
    ui.setActiveTab("torrent");
    ui.setAddModal({ torrent: true, torrentUrl: link.url });
  } else {
    ui.setAddModal({ url: link.url });
  }
  return true;
}

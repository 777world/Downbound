// URL classification is kept separate from the transfer engine so the desktop
// supervisor can route ordinary links without loading the MEGA engine.
const MEGA_HOSTS = ["mega.nz", "mega.co.nz"];
const HANDLE = /^[A-Za-z0-9_-]+$/;

function megaSource(url) {
  let source;
  try {
    source = new URL(url);
  } catch {
    return null;
  }
  return source.protocol === "https:" && MEGA_HOSTS.includes(source.hostname)
    ? source
    : null;
}

// MEGA's embed player links (/embed/ID#KEY and legacy /embed#!ID!KEY) point at
// the same file share as /file/ID#KEY, which is the form megajs understands.
// Any other URL is returned unchanged.
function canonicalMegaUrl(url) {
  const source = megaSource(url);
  if (!source) return url;
  const embed = /^\/embed\/([^/]+)\/?$/.exec(source.pathname);
  if (embed && HANDLE.test(embed[1])) {
    const key = source.hash.slice(1);
    if (HANDLE.test(key)) return `https://${source.hostname}/file/${embed[1]}#${key}`;
    return url;
  }
  if (/^\/embed\/?$/.test(source.pathname)) {
    const parts = source.hash.split("!");
    if (parts.length === 3 && parts[0] === "#" && HANDLE.test(parts[1]) && HANDLE.test(parts[2]))
      return `https://${source.hostname}/file/${parts[1]}#${parts[2]}`;
  }
  return url;
}

function isMegaHost(url) {
  return megaSource(url) !== null;
}

function isMegaShare(url) {
  const source = megaSource(canonicalMegaUrl(url));
  return Boolean(
    source &&
      (/^\/(?:file|folder)\//.test(source.pathname) ||
        /^#(?:F)?!/.test(source.hash)),
  );
}

// Splits a keyed MEGA share link into the public, keyless link that may be
// stored and shown, and the decryption key that must stay secret:
//   /file/ID#KEY                 -> /file/ID
//   /folder/ID#KEY               -> /folder/ID
//   /folder/ID#KEY/file/CHILD    -> /folder/ID/file/CHILD
//   legacy #!ID!KEY, #F!ID!KEY and #F!ID!KEY!CHILD map to the same forms.
// Returns null when the link carries no recognisable key.
function splitMegaKey(url) {
  const source = megaSource(canonicalMegaUrl(url));
  if (!source || source.search) return null;
  const base = `https://${source.hostname}`;
  const valid = (...values) => values.every((value) => HANDLE.test(value || ""));
  let match = /^\/file\/([^/]+)$/.exec(source.pathname);
  if (match) {
    const key = source.hash.slice(1);
    return valid(match[1], key) ? { publicUrl: `${base}/file/${match[1]}`, key } : null;
  }
  match = /^\/folder\/([^/]+)$/.exec(source.pathname);
  if (match) {
    const [key, child, ...rest] = source.hash.slice(1).split("/file/");
    if (rest.length || !valid(match[1], key) || (child !== undefined && !valid(child))) return null;
    return {
      publicUrl: `${base}/folder/${match[1]}${child === undefined ? "" : `/file/${child}`}`,
      key,
    };
  }
  if (source.pathname === "/" || source.pathname === "") {
    const parts = source.hash.split("!");
    if (parts[0] === "#" && parts.length === 3 && valid(parts[1], parts[2]))
      return { publicUrl: `${base}/file/${parts[1]}`, key: parts[2] };
    if (parts[0] === "#F" && (parts.length === 3 || parts.length === 4) && valid(...parts.slice(1)))
      return {
        publicUrl: `${base}/folder/${parts[1]}${parts[3] ? `/file/${parts[3]}` : ""}`,
        key: parts[2],
      };
  }
  return null;
}

// Rebuilds the keyed link handed to the MEGA engine in memory only.
function joinMegaKey(publicUrl, key) {
  const source = megaSource(publicUrl);
  if (!source || source.hash || source.search || !HANDLE.test(key || ""))
    throw new Error("Invalid MEGA share.");
  const base = `https://${source.hostname}`;
  let match = /^\/file\/([A-Za-z0-9_-]+)$/.exec(source.pathname);
  if (match) return `${base}/file/${match[1]}#${key}`;
  match = /^\/folder\/([A-Za-z0-9_-]+)(?:\/file\/([A-Za-z0-9_-]+))?$/.exec(source.pathname);
  if (match) return `${base}/folder/${match[1]}#${key}${match[2] ? `/file/${match[2]}` : ""}`;
  throw new Error("Invalid MEGA share.");
}

// A keyless MEGA link (stored history) needs its key supplied again.
function isKeylessMegaShare(url) {
  const source = megaSource(url);
  return Boolean(source && !source.hash && /^\/(?:file|folder)\/[A-Za-z0-9_-]+(?:\/file\/[A-Za-z0-9_-]+)?$/.test(source.pathname));
}

function redactMegaKey(text, key) {
  return key && typeof text === "string" ? text.split(key).join("[key removed]") : text;
}

module.exports = {
  isMegaHost,
  isMegaShare,
  canonicalMegaUrl,
  splitMegaKey,
  joinMegaKey,
  isKeylessMegaShare,
  redactMegaKey,
};

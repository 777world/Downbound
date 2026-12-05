"use strict";
// Data-only player-configuration discovery. Nothing here evaluates website
// code: script text is scanned for literal values, object/array literals are
// parsed by a bounded tokenizer and non-literal expressions are skipped.
const ADAPTER_CONTRACT_VERSION = 1;
const MAX_SCRIPT_CHARS = 512 * 1024;
const MAX_LITERAL_CHARS = 128 * 1024;
const MAX_NODES = 2000;
const MAX_DEPTH = 24;
const MAX_MATCHES = 8;
const MAX_RESULTS = 40;
const DRM_KEYS = /^(?:drm|widevine|playready|fairplay|clearkey|keysystems?|licenseurl|license_url|la_url|laurl|contentprotection|com\.widevine\.alpha|com\.microsoft\.playready|com\.apple\.fps(?:\.\d_\d)?)$/i;
const SKIP_KEYS = new Set(["tracks", "captions", "subtitles", "image", "poster", "thumbnail", "thumbnails", "logo", "advertising", "ads", "vast", "skin", "related", "sharing", "analytics"]);
const UNPARSED = Symbol("unparsed");

function literalParser(src, start) {
  let i = start, nodes = 0;
  const limit = Math.min(src.length, start + MAX_LITERAL_CHARS);
  const fail = () => { throw new Error("Unsupported literal."); };
  const ws = () => {
    for (;;) {
      while (i < limit && /\s/.test(src[i])) i++;
      if (src.startsWith("//", i)) { const n = src.indexOf("\n", i); i = n < 0 ? limit : n + 1; continue; }
      if (src.startsWith("/*", i)) { const n = src.indexOf("*/", i + 2); if (n < 0) fail(); i = n + 2; continue; }
      return;
    }
  };
  const string = () => {
    const q = src[i++]; let out = "";
    while (i < limit) {
      const c = src[i++];
      if (c === q) return out;
      if (q === "`" && c === "$" && src[i] === "{") fail();
      if (c === "\\") {
        const e = src[i++];
        if (e === "u" && /^[\da-f]{4}$/i.test(src.substr(i, 4))) { out += String.fromCharCode(parseInt(src.substr(i, 4), 16)); i += 4; }
        else if (e === "x" && /^[\da-f]{2}$/i.test(src.substr(i, 2))) { out += String.fromCharCode(parseInt(src.substr(i, 2), 16)); i += 2; }
        else out += { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" }[e] ?? e;
      } else if ((c === "\n" || c === "\r") && q !== "`") fail();
      else out += c;
      if (out.length > 8192) fail();
    }
    fail();
  };
  // Skip one non-literal expression (a variable, call or function) without
  // interpreting it. Stops at a delimiter on the same nesting level.
  const skip = () => {
    let depth = 0;
    while (i < limit) {
      const c = src[i];
      if (c === '"' || c === "'" || c === "`") { string(); continue; }
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) { if (!depth) return; depth--; }
      else if (c === "," && !depth) return;
      i++;
    }
    fail();
  };
  const value = (depth) => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) fail();
    ws();
    const c = src[i];
    if (c === "{") {
      i++; const out = {};
      for (;;) {
        ws();
        if (src[i] === "}") { i++; return out; }
        let key;
        if (src[i] === '"' || src[i] === "'") key = string();
        else { const m = /^[$\w]+/.exec(src.slice(i, i + 200)); if (!m) fail(); key = m[0]; i += key.length; }
        ws();
        let v;
        if (src[i] === ":") { i++; v = value(depth + 1); if (v === UNPARSED) { skip(); v = undefined; } }
        else if (src[i] === "(") fail(); // method shorthand is code
        if (v !== undefined && key !== "__proto__") out[key] = v;
        ws();
        if (src[i] === ",") { i++; continue; }
        if (src[i] === "}") { i++; return out; }
        fail();
      }
    }
    if (c === "[") {
      i++; const out = [];
      for (;;) {
        ws();
        if (src[i] === "]") { i++; return out; }
        let v = value(depth + 1);
        if (v === UNPARSED) { skip(); v = undefined; }
        if (v !== undefined && out.length < 200) out.push(v);
        ws();
        if (src[i] === ",") { i++; continue; }
        if (src[i] === "]") { i++; return out; }
        fail();
      }
    }
    if (c === '"' || c === "'" || c === "`") return string();
    const m = /^(?:-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null)(?![$\w])/i.exec(src.slice(i, i + 40));
    if (m) { i += m[0].length; return JSON.parse(m[0].toLowerCase()); }
    return UNPARSED;
  };
  return { parse() { const v = value(0); if (v === UNPARSED) fail(); return { value: v, end: i }; } };
}
function parseLiteral(src, start) {
  try { return literalParser(src, start).parse().value; } catch { return undefined; }
}

// Reverse the common p,a,c,k,e,d packer with string substitution only.
function unpack(script) {
  const m = /\}\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*,\s*(\d{1,2})\s*,\s*(\d{1,6})\s*,\s*(['"])((?:\\.|(?!\5)[^\\])*)\5\s*\.split\(\s*['"]\|['"]\s*\)/s.exec(script);
  if (!m) return null;
  const radix = Number(m[3]), count = Number(m[4]);
  if (radix < 2 || radix > 62 || count > 100000 || m[2].length > MAX_SCRIPT_CHARS) return null;
  const payload = m[2].replace(/\\(.)/g, "$1"), keys = m[6].split("|");
  const encode = (n) => (n < radix ? "" : encode(Math.floor(n / radix))) + ((n = n % radix) > 35 ? String.fromCharCode(n + 29) : n.toString(36));
  const dict = new Map();
  for (let n = count - 1; n >= 0; n--) dict.set(encode(n), keys[n] || encode(n));
  return payload.replace(/\b\w+\b/g, (w) => dict.get(w) ?? w);
}

function collect(root, out) {
  const stack = [{ value: root, kind: "" }]; let visited = 0;
  while (stack.length && visited++ < MAX_NODES) {
    const { value, kind } = stack.pop();
    if (Array.isArray(value)) { for (const v of value.slice(0, 60).reverse()) stack.push({ value: v, kind }); continue; }
    if (!value || typeof value !== "object") continue;
    for (const key of Object.keys(value)) if (DRM_KEYS.test(key)) out.protected = true;
    let type = typeof value.type === "string" ? value.type : typeof value.mimeType === "string" ? value.mimeType : "";
    // Players use short names ("hls", "mp4"); map them to MIME types or let
    // the URL extension decide.
    if (!type.includes("/")) type = /^(?:hls|m3u8?)$/i.test(type) ? "application/vnd.apple.mpegurl" : /^(?:dash|mpd)$/i.test(type) ? "application/dash+xml" : "";
    const label = typeof value.label === "string" ? value.label : typeof value.res === "string" || typeof value.res === "number" ? String(value.res) : "";
    for (const key of ["file", "src", "url", "hls", "dash", "manifest", "manifestUrl", "playlistUrl"]) {
      const v = value[key];
      if (typeof v === "string" && out.sources.length < MAX_RESULTS)
        out.sources.push({ url: v, type: key === "hls" ? "application/vnd.apple.mpegurl" : key === "dash" ? "application/dash+xml" : type, label, kind: /^audio\//i.test(type) ? "audio" : kind });
    }
    for (const [key, child] of Object.entries(value).reverse())
      if (child && typeof child === "object" && !SKIP_KEYS.has(key.toLowerCase())) stack.push({ value: child, kind });
  }
}
function* occurrences(text, re) {
  re.lastIndex = 0; let m, n = 0;
  while (n++ < MAX_MATCHES && (m = re.exec(text))) yield m;
}

// Each adapter declares identity, strategy and media types; extract() is
// pure and receives only script text. Failures are isolated per adapter.
const ADAPTERS = Object.freeze([
  {
    id: "jwplayer-setup", version: "1.0.0", contractVersion: ADAPTER_CONTRACT_VERSION, strategy: "script-literal", mediaTypes: ["progressive", "hls", "dash"],
    matches: (t) => /\.setup\s*\(/.test(t),
    extract(t, out) { for (const m of occurrences(t, /\.setup\s*\(\s*/g)) { const v = parseLiteral(t, m.index + m[0].length); if (v) collect(v, out); } },
  },
  {
    id: "source-list", version: "1.0.0", contractVersion: ADAPTER_CONTRACT_VERSION, strategy: "script-literal", mediaTypes: ["progressive", "hls", "dash"],
    matches: (t) => /\b(?:sources|playlist)\s*[:=]\s*\[|\b(?:file|source|src|hls|dash)\s*["']?\s*:\s*["'`]/.test(t),
    extract(t, out) {
      for (const m of occurrences(t, /\b(?:sources|playlist)\s*["']?\s*[:=]\s*(?=\[)/g)) { const v = parseLiteral(t, m.index + m[0].length); if (v) collect(v, out); }
      for (const m of occurrences(t, /\b(file|source|hls|dash)\s*["']?\s*:\s*(?=["'`])/g)) {
        const v = parseLiteral(t, m.index + m[0].length);
        if (typeof v === "string") collect({ [m[1] === "source" ? "file" : m[1]]: v }, out);
      }
      if (/\b(?:drm|widevine|playready|fairplay|keySystems)\s*["']?\s*:/i.test(t)) out.protected = true;
    },
  },
  {
    id: "manifest-literal", version: "1.0.0", contractVersion: ADAPTER_CONTRACT_VERSION, strategy: "script-literal", mediaTypes: ["hls", "dash"],
    matches: (t) => /\.(?:m3u8|mpd)\b/i.test(t),
    extract(t, out) {
      for (const m of occurrences(t, /(?<!\\)(["'`])((?:https?:)?\\?\/\\?\/[^"'`\s<>]{3,2000}?\.(?:m3u8|mpd)(?:\?[^"'`\s<>]*)?)\1/gi))
        if (out.sources.length < MAX_RESULTS) out.sources.push({ url: m[2].replace(/\\\//g, "/"), type: "", label: "", kind: "" });
    },
  },
  {
    id: "generated-iframe", version: "1.0.0", contractVersion: ADAPTER_CONTRACT_VERSION, strategy: "script-literal", mediaTypes: ["embed"],
    matches: (t) => /iframe|\.src\s*=|setAttribute/i.test(t),
    extract(t, out) {
      const add = (raw) => { if (out.embeds.length < MAX_RESULTS) out.embeds.push(raw.replace(/\\\//g, "/")); };
      for (const m of occurrences(t, /<iframe\b[^>]*?\ssrc=\\?["']((?:https?:)?\/\/[^"'\\\s<>]{3,2000})/gi)) add(m[1]);
      for (const m of occurrences(t, /\.src\s*=\s*(["'])((?:https?:)?\/\/[^"'\s<>]{3,2000})\1/g)) add(m[2]);
      for (const m of occurrences(t, /setAttribute\(\s*["']src["']\s*,\s*(["'])((?:https?:)?\/\/[^"'\s<>]{3,2000})\1/g)) add(m[2]);
    },
  },
]);

function extractPlayerConfig(script) {
  const out = { sources: [], embeds: [], protected: false, adapters: [] };
  if (typeof script !== "string" || !script) return out;
  let text = script.slice(0, MAX_SCRIPT_CHARS);
  if (/eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)/.test(text)) {
    const unpacked = unpack(text);
    if (unpacked) { text = unpacked.slice(0, MAX_SCRIPT_CHARS); out.adapters.push("packed-script"); }
  }
  for (const adapter of ADAPTERS) {
    try {
      if (!adapter.matches(text)) continue;
      const before = out.sources.length + out.embeds.length;
      adapter.extract(text, out);
      if (out.sources.length + out.embeds.length > before) out.adapters.push(adapter.id);
    } catch { /* an adapter failure never affects other adapters */ }
  }
  const seen = new Set();
  out.sources = out.sources.filter((s) => !seen.has(s.url) && seen.add(s.url));
  out.embeds = [...new Set(out.embeds)];
  return out;
}
// Cheap pre-filter before a script body is handed to the adapters.
function mayContainPlayer(text) {
  return /\.setup\s*\(|\bsources\s*[:=]|\bfile\s*["']?\s*:|\.(?:m3u8|mpd)\b|<iframe|\.src\s*=|setAttribute|eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k/i.test(text);
}

module.exports = { ADAPTERS, ADAPTER_CONTRACT_VERSION, extractPlayerConfig, mayContainPlayer, parseLiteral, unpack };

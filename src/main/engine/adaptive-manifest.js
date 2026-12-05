"use strict";

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_SEGMENTS = 12000;

function attributes(source) {
  const output = {};
  const pattern = /([A-Z0-9-]+)=((?:"(?:[^"\\]|\\.)*")|(?:[^,]*))(?:,|$)/gi;
  let match;
  while ((match = pattern.exec(source))) {
    const raw = match[2].trim();
    output[match[1].toUpperCase()] = raw.startsWith('"')
      ? raw.slice(1, -1).replace(/\\(.)/g, "$1")
      : raw;
  }
  return output;
}

function absoluteResource(raw, baseUrl) {
  if (typeof raw !== "string" || !raw.trim())
    throw new Error("The adaptive manifest contains an empty media URL.");
  const url = new URL(raw.trim(), baseUrl);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("The adaptive manifest contains an unsafe media URL.");
  url.hash = "";
  return url.href;
}

function parseHlsPlaylist(text, playlistUrl, depth = 0, preferredHeight = null) {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_MANIFEST_BYTES)
    throw new Error("The HLS playlist is empty or exceeds the size limit.");
  if (!text.startsWith("#EXTM3U"))
    throw new Error("The source did not return a valid HLS playlist.");
  if (depth > 3) throw new Error("The HLS playlist nesting limit was exceeded.");
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim());
  const variants = [];
  const renditions = [];
  let pendingVariant = null;
  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      pendingVariant = attributes(line.slice(line.indexOf(":") + 1));
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      renditions.push(attributes(line.slice(line.indexOf(":") + 1)));
    } else if (pendingVariant && line && !line.startsWith("#")) {
      const spec = pendingVariant;
      variants.push({
        url: absoluteResource(line, playlistUrl),
        bandwidth: Number(spec.BANDWIDTH) || 0,
        averageBandwidth: Number(spec["AVERAGE-BANDWIDTH"]) || 0,
        width: Number(spec.RESOLUTION?.split("x")[0]) || null,
        height: Number(spec.RESOLUTION?.split("x")[1]) || null,
        audioGroup: spec.AUDIO || null,
        codecs: spec.CODECS || "",
      });
      pendingVariant = null;
    }
  }
  if (variants.length) {
    if (lines.some(line => /^#EXT-X-(?:SESSION-)?KEY:/.test(line) && attributes(line.slice(line.indexOf(":")+1)).METHOD !== "NONE")) throw new Error("Encrypted HLS is not supported by the native downloader.");
    if (depth === 3)
      throw new Error("The HLS playlist nesting limit was exceeded.");
    const videoVariants = variants.filter(
      (value) =>
        value.height || value.width ||
        !value.codecs ||
        /(?:avc|h26[45]|hev|hvc|vp0?9|av01)/i.test(value.codecs),
    );
    if (!videoVariants.length)
      throw new Error("The HLS master playlist contains no video representation.");
    videoVariants.sort(
      (a, b) =>
        (b.height || 0) - (a.height || 0) ||
        (b.averageBandwidth || b.bandwidth) - (a.averageBandwidth || a.bandwidth),
    );
      const options=videoVariants.map(variant=>{
      const audio = variant.audioGroup
      ? renditions
          .filter(
            (item) =>
              item.TYPE === "AUDIO" &&
              item["GROUP-ID"] === variant.audioGroup &&
              item.URI,
          )
          .sort(
            (a, b) =>
              Number(b.DEFAULT === "YES") - Number(a.DEFAULT === "YES") ||
              Number(b.AUTOSELECT === "YES") - Number(a.AUTOSELECT === "YES"),
          )[0]
      : null;
      return {variant,audioUrl:audio?absoluteResource(audio.URI,playlistUrl):null};
      });
      const selected=preferredHeight===null?options[0]:options.find(item=>item.variant.height===preferredHeight);
      if(!selected)throw new Error("The selected HLS resolution is no longer available.");
      return {kind:"hls-master",...selected,options};
  }

    if(preferredHeight!==null&&depth===0)throw new Error("The selected HLS resolution is no longer available.");
    const segments = [];
    let duration = null;
  let byteRange = null;
  let map = null;
  let endList = false;
  let discontinuity = false;
  let targetDuration = 0;
  let previousRange = null;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-KEY:")) {
      const key = attributes(line.slice(line.indexOf(":") + 1));
      if (key.METHOD !== "NONE")
        throw new Error("Encrypted HLS is not supported by the native social downloader.");
    } else if (line.startsWith("#EXT-X-SESSION-KEY:")) {
      const key = attributes(line.slice(line.indexOf(":") + 1));
      if (key.METHOD !== "NONE")
        throw new Error("Encrypted HLS is not supported by the native social downloader.");
    } else if (line.startsWith("#EXT-X-MAP:")) {
      const value = attributes(line.slice(line.indexOf(":") + 1));
      const url = absoluteResource(value.URI, playlistUrl);
      let range = parseByteRange(value.BYTERANGE);
      if (range?.start === null) {
        if (!previousRange || previousRange.url !== url)
          throw new Error("The HLS initialization range has no matching prior range.");
        range = { length: range.length, start: previousRange.start + previousRange.length };
      }
      map = { url, range };
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      byteRange = parseByteRange(line.slice(line.indexOf(":") + 1));
    } else if (line.startsWith("#EXTINF:")) {
      const value = Number(line.slice(line.indexOf(":") + 1).split(",", 1)[0]);
      if (!Number.isFinite(value) || value < 0 || value > 86400)
        throw new Error("The HLS playlist contains an invalid segment duration.");
      duration = value;
    } else if (line.startsWith("#EXT-X-TARGETDURATION:")) {
      targetDuration = Number(line.slice(line.indexOf(":") + 1)) || 0;
    } else if (line === "#EXT-X-DISCONTINUITY") {
      discontinuity = true;
    } else if (line === "#EXT-X-GAP") {
      throw new Error("The HLS playlist marks one or more media segments as unavailable.");
    } else if (line === "#EXT-X-ENDLIST") {
      endList = true;
    } else if (/^#EXT-X-(?:PART|PRELOAD-HINT|SKIP|RENDITION-REPORT|SERVER-CONTROL):/.test(line)) {
      throw new Error("Low-latency or delta HLS playlists are not supported yet.");
    } else if (!line.startsWith("#")) {
      if (duration === null)
        throw new Error("The HLS playlist has a segment without EXTINF duration.");
      const url = absoluteResource(line, playlistUrl);
      let resolvedRange = byteRange;
      if (byteRange) {
        if (byteRange.start === null) {
          if (!previousRange || previousRange.url !== url)
            throw new Error("The HLS playlist has a byte range without a matching previous range.");
          resolvedRange = { length: byteRange.length, start: previousRange.start + previousRange.length };
        }
        previousRange = { url, ...resolvedRange };
      } else previousRange = null;
      segments.push({
        url,
        duration,
        range: resolvedRange,
        discontinuity,
      });
      if (segments.length > MAX_SEGMENTS)
        throw new Error("The HLS playlist contains too many media segments.");
      duration = null;
      byteRange = null;
      discontinuity = false;
    }
  }
  if (!endList)
    throw new Error("Live HLS playlists are not supported. Use a completed post video.");
  if (!segments.length)
    throw new Error("The HLS playlist contains no complete media segments.");
  if (duration !== null || byteRange !== null)
    throw new Error("The HLS playlist ends with an incomplete media segment.");
  return { kind: "hls-media", segments, map, targetDuration };
}

function parseByteRange(raw) {
  if (!raw) return null;
  const match = /^(\d+)(?:@(\d+))?$/.exec(String(raw).trim());
  if (!match) throw new Error("The adaptive manifest has an invalid byte range.");
  const length = Number(match[1]);
  const start = match[2] === undefined ? null : Number(match[2]);
  if (!Number.isSafeInteger(length) || length < 1 || length > 128 * 1024 * 1024 ||
      (start !== null && (!Number.isSafeInteger(start) || start < 0)))
    throw new Error("The adaptive manifest has an unsupported byte range.");
  return { length, start };
}

function decodeXml(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_all, entity) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const codepoint = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : Number.parseInt(lower.slice(1), 10);
    if (!Number.isInteger(codepoint) || codepoint < 1 || codepoint > 0x10ffff ||
        (codepoint >= 0xd800 && codepoint <= 0xdfff))
      throw new Error("The DASH manifest contains an invalid XML character reference.");
    return String.fromCodePoint(codepoint);
  }).replace(/&[^;\s]+;/g, () => {
    throw new Error("The DASH manifest contains an unsupported XML entity.");
  });
}

function parseXml(xml) {
  if (typeof xml !== "string" || Buffer.byteLength(xml) > MAX_MANIFEST_BYTES)
    throw new Error("The DASH manifest is empty or exceeds the size limit.");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error("DASH manifests with DTD or custom entities are not accepted.");
  const root = { name: "#document", attrs: {}, children: [], text: "" };
  const stack = [root];
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>|[^<]+/g;
  let match;
  let nodes = 0;
  let consumed = 0;
  while ((match = tokens.exec(xml))) {
    if (match.index !== consumed)
      throw new Error("The DASH manifest XML is malformed.");
    consumed = tokens.lastIndex;
    const token = match[0];
    if (token.startsWith("<!--") || token.startsWith("<?")) continue;
    if (token.startsWith("<![CDATA[")) {
      stack.at(-1).text += token.slice(9, -3);
      continue;
    }
    if (token.startsWith("</")) {
      const name = token.slice(2, -1).trim();
      if (stack.length < 2 || stack.at(-1).qname !== name)
        throw new Error("The DASH manifest XML is malformed.");
      stack.pop();
      continue;
    }
    if (token.startsWith("<!"))
      throw new Error("The DASH manifest contains an unsupported XML declaration.");
    if (token.startsWith("<")) {
      const tag = /^<([A-Za-z_][\w.:-]*)([\s\S]*?)\s*(\/?)>$/.exec(token);
      if (!tag) throw new Error("The DASH manifest XML is malformed.");
      const attrs = {};
      const body = tag[2];
      const attrPattern = /([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let cursor = 0;
      let attr;
      while ((attr = attrPattern.exec(body))) {
        if (body.slice(cursor, attr.index).trim())
          throw new Error("The DASH manifest has malformed XML attributes.");
        if (Object.hasOwn(attrs, attr[1]))
          throw new Error("The DASH manifest repeats an XML attribute.");
        attrs[attr[1]] = decodeXml(attr[3] ?? attr[4]);
        cursor = attrPattern.lastIndex;
      }
      if (body.slice(cursor).trim())
        throw new Error("The DASH manifest has malformed XML attributes.");
      const name = tag[1].split(":").at(-1);
      const node = { name, qname: tag[1], attrs, children: [], text: "" };
      stack.at(-1).children.push(node);
      if (++nodes > 100000 || stack.length > 32)
        throw new Error("The DASH manifest structure exceeds safety limits.");
      if (!tag[3]) stack.push(node);
    } else {
      stack.at(-1).text += decodeXml(token);
    }
  }
  if (stack.length !== 1 || consumed !== xml.length)
    throw new Error("The DASH manifest XML is incomplete.");
  return root.children[0] || null;
}

function children(node, name) {
  return node?.children?.filter((child) => child.name === name) || [];
}
function child(node, name) { return children(node, name)[0] || null; }
function nodeText(node) { return String(node?.text || "").trim(); }
function inherited(node, levels, name) {
  for (let i = levels.length - 1; i >= 0; i--) {
    const found = child(levels[i], name);
    if (found) return found;
  }
  return null;
}
function parseDuration(value) {
  if (!value) return null;
  const match = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!match) throw new Error("The DASH manifest has an invalid duration.");
  const seconds = Number(match[1] || 0) * 86400 + Number(match[2] || 0) * 3600 +
    Number(match[3] || 0) * 60 + Number(match[4] || 0);
  return Number.isFinite(seconds) && seconds <= 86400 ? seconds : null;
}
function substituteTemplate(template, values) {
  if (typeof template !== "string") return null;
  const result = template.replace(/\$\$|\$(RepresentationID|Bandwidth|Number|Time)(%0(\d+)d)?\$/g,
    (_all, key, _format, width) => {
      if (key === undefined) return "$";
      const raw = String(values[key]);
      return width ? raw.padStart(Number(width), "0") : raw;
    });
  if (result.includes("$") || result.length > 8192)
    throw new Error("The DASH manifest uses an unsupported segment template.");
  return result;
}
function baseUrl(parent, node) {
  const value = child(node, "BaseURL");
  if (!value) return parent;
  return absoluteResource(nodeText(value), parent);
}
function parseDashRange(raw) {
  if (!raw) return null;
  const match = /^(\d+)-(\d+)$/.exec(String(raw).trim());
  if (!match) throw new Error("The DASH manifest has an invalid byte range.");
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end - start + 1 > 128 * 1024 * 1024)
    throw new Error("The DASH manifest has an unsupported byte range.");
  return { start, length: end - start + 1 };
}
function trackFromRepresentation(rep, adaptation, period, mpd, rootUrl, periodDuration, allowFullSegmentBase = false, genericSegmentBase = false) {
  const levels = [mpd, period, adaptation, rep];
  let base = rootUrl;
  for (const level of levels.slice(1)) base = baseUrl(base, level);
  const attrs = Object.assign({}, ...levels.map((level) => child(level, "SegmentTemplate")?.attrs || {}));
  const timeline = inherited(null, levels, "SegmentTemplate");
  const template = timeline;
  const representationId = rep.attrs.id || "";
  const bandwidth = Number(rep.attrs.bandwidth) || 0;
  const media = attrs.media;
  const init = attrs.initialization
    ? absoluteResource(substituteTemplate(attrs.initialization, {
        RepresentationID: representationId, Bandwidth: bandwidth,
        Number: Number(attrs.startNumber) || 1, Time: 0,
      }), base)
    : null;
  if (template && media) {
    const timescale = Number(attrs.timescale) || 1;
    const duration = Number(attrs.duration) || 0;
    const startNumber = Number(attrs.startNumber) || 1;
    if (!Number.isSafeInteger(timescale) || timescale < 1 || timescale > 1000000000)
      throw new Error("The DASH segment timescale is unsupported.");
    const points = [];
    const timelineNode = child(template, "SegmentTimeline");
    if (timelineNode) {
      let nextTime = 0;
      let number = startNumber;
      const entries = children(timelineNode, "S");
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i].attrs;
        const d = Number(entry.d);
        let t = entry.t === undefined ? nextTime : Number(entry.t);
        let repeat = entry.r === undefined ? 0 : Number(entry.r);
        if (!Number.isSafeInteger(d) || d <= 0 || !Number.isSafeInteger(t) || repeat < -1 || repeat > MAX_SEGMENTS)
          throw new Error("The DASH segment timeline is invalid.");
        if (repeat === -1) {
          const nextExplicit = Number(entries[i + 1]?.attrs.t);
          const limit = Number.isSafeInteger(nextExplicit)
            ? nextExplicit
            : periodDuration === null ? null : Math.ceil(periodDuration * timescale);
          if (limit === null || limit <= t)
            throw new Error("The DASH open-ended timeline has no finite period duration.");
          repeat = Math.ceil((limit - t) / d) - 1;
        }
        for (let index = 0; index <= repeat; index++) {
          points.push({ number: number++, time: t });
          if (points.length > MAX_SEGMENTS) throw new Error("The DASH presentation contains too many segments.");
          t += d;
        }
        nextTime = t;
      }
    } else {
      if (!duration || periodDuration === null)
        throw new Error("The DASH segment template lacks a finite timeline or period duration.");
      const count = Math.ceil((periodDuration * timescale) / duration);
      if (!Number.isSafeInteger(count) || count < 1 || count > MAX_SEGMENTS)
        throw new Error("The DASH presentation contains too many segments.");
      for (let index = 0; index < count; index++)
        points.push({ number: startNumber + index, time: index * duration });
    }
    return {
      representationId, bandwidth, width: Number(rep.attrs.width) || null,
      height: Number(rep.attrs.height) || null,
      mimeType: rep.attrs.mimeType || adaptation.attrs.mimeType || "",
      codecs: rep.attrs.codecs || adaptation.attrs.codecs || "",
      base, initialization: init ? { url: init, range: null } : null,
      segments: points.map((point) => ({ url: absoluteResource(
        substituteTemplate(media, {
          RepresentationID: representationId, Bandwidth: bandwidth,
          Number: point.number, Time: point.time,
        }), base), range: null })),
    };
  }
  const list = inherited(null, levels, "SegmentList");
  if (list) {
    const initNode = child(list, "Initialization");
    const segmentUrls = children(list, "SegmentURL");
    if (!segmentUrls.length || segmentUrls.length > MAX_SEGMENTS)
      throw new Error("The DASH segment list is empty or too large.");
    return {
      representationId, bandwidth, width: Number(rep.attrs.width) || null,
      height: Number(rep.attrs.height) || null,
      mimeType: rep.attrs.mimeType || adaptation.attrs.mimeType || "",
      codecs: rep.attrs.codecs || adaptation.attrs.codecs || "", base,
      initialization: initNode?.attrs.sourceURL
        ? { url: absoluteResource(initNode.attrs.sourceURL, base), range: parseDashRange(initNode.attrs.range) } : null,
      segments: segmentUrls.map((item) => {
        if (!item.attrs.media) throw new Error("The DASH segment list contains an empty resource.");
        return { url: absoluteResource(item.attrs.media, base), range: parseDashRange(item.attrs.mediaRange) };
      }),
    };
  }
  const segmentBase = inherited(null, levels, "SegmentBase");
  const mp4Mime = /^(?:video|audio)\/mp4$/i.test(rep.attrs.mimeType || adaptation.attrs.mimeType || "");
  const completeBase = /\.(?:mp4|m4a)$/i.test(new URL(base).pathname) ||
    (allowFullSegmentBase && mp4Mime && /\/(?:DASH_\d+|audio)$/i.test(new URL(base).pathname));
  if (segmentBase && !allowFullSegmentBase && genericSegmentBase) {
    // Generic on-demand profile: one complete fragmented MP4 per representation,
    // addressed by SegmentBase. The whole BaseURL file already contains the
    // initialization data and the segment index, so it is fetched as a single
    // resource. The declared ranges are validated strictly and the downloaded
    // file must be long enough to contain both of them.
    const initialization = child(segmentBase, "Initialization");
    // On-demand manifests often offer the same content as WebM alongside MP4.
    // Those alternatives are skipped rather than rejecting the presentation;
    // the MP4 representations are still validated strictly below.
    if (!mp4Mime && /^(?:video|audio)\/webm$/i.test(rep.attrs.mimeType || adaptation.attrs.mimeType || "") &&
        /\.webm$/i.test(new URL(base).pathname))
      return null;
    if (!child(rep, "BaseURL") || !mp4Mime || !/\.(?:mp4|m4v|m4a)$/i.test(new URL(base).pathname) || template ||
        !initialization || initialization.attrs.sourceURL || child(segmentBase, "RepresentationIndex") ||
        !initialization.attrs.range || !segmentBase.attrs.indexRange)
      throw new Error("This DASH representation uses an unsupported segment addressing mode.");
    const initRange = parseDashRange(initialization.attrs.range);
    const indexRange = parseDashRange(segmentBase.attrs.indexRange);
    if (initRange.start !== 0 || indexRange.start < initRange.start + initRange.length)
      throw new Error("The DASH manifest has an invalid byte range.");
    return {
      representationId, bandwidth, width: Number(rep.attrs.width) || null,
      height: Number(rep.attrs.height) || null,
      mimeType: rep.attrs.mimeType || adaptation.attrs.mimeType || "",
      codecs: rep.attrs.codecs || adaptation.attrs.codecs || "", base,
      initialization: null,
      segments: [{ url: base, range: null, minLength: indexRange.start + indexRange.length }],
      fullFile: true,
    };
  }
  if (segmentBase) {
    // For an explicitly selected public Reddit manifest, a static SegmentBase
    // may identify a complete MP4 representation. Fetch that whole file rather
    // than treating its initialization/index byte ranges as media segments.
    const initialization = child(segmentBase, "Initialization");
    if (!allowFullSegmentBase || !child(rep, "BaseURL") || !completeBase ||
        template || (initialization?.attrs.sourceURL && absoluteResource(initialization.attrs.sourceURL, base) !== base) ||
        child(segmentBase, "RepresentationIndex"))
      throw new Error("This DASH representation uses an unsupported segment addressing mode.");
    if (segmentBase.attrs.indexRange) parseDashRange(segmentBase.attrs.indexRange);
    if (initialization?.attrs.range) parseDashRange(initialization.attrs.range);
  }
  const basePath = new URL(base).pathname.toLowerCase();
  if (levels.some((level) => child(level, "BaseURL")) && (/\.(?:mp4|m4v|webm|m4a|mp3)$/.test(basePath) || (segmentBase && allowFullSegmentBase && completeBase)))
    return {
      representationId, bandwidth, width: Number(rep.attrs.width) || null,
      height: Number(rep.attrs.height) || null,
      mimeType: rep.attrs.mimeType || adaptation.attrs.mimeType || "",
      codecs: rep.attrs.codecs || adaptation.attrs.codecs || "", base,
      initialization: null,
      segments: [{ url: base, range: null }],
      fullFile: true,
    };
  throw new Error("This DASH representation uses an unsupported segment addressing mode.");
}

function parseDashMpd(text, manifestUrl, { allowFullSegmentBase = false, genericSegmentBase = false, preferredHeight = null } = {}) {
  const root = parseXml(text);
  if (!root || root.name !== "MPD") throw new Error("The source did not return a valid DASH MPD.");
  if (root.attrs.type && root.attrs.type !== "static")
    throw new Error("Live DASH presentations are not supported. Use a completed post video.");
  const hasProtection = (node) => node.name === "ContentProtection" || node.children.some(hasProtection);
  if (hasProtection(root))
    throw new Error("Protected DASH presentations are not supported by the native social downloader.");
  const period = child(root, "Period");
  if (!period) throw new Error("The DASH manifest contains no media period.");
  const duration = parseDuration(period.attrs.duration || root.attrs.mediaPresentationDuration);
  const tracks = [];
  const rootBase = baseUrl(manifestUrl, root);
  for (const adaptation of children(period, "AdaptationSet")) {
    const reps = children(adaptation, "Representation");
    for (const rep of reps) {
      const contentType = String(adaptation.attrs.contentType || rep.attrs.contentType || "").toLowerCase();
      const mime = String(rep.attrs.mimeType || adaptation.attrs.mimeType || "").toLowerCase();
      const type = contentType || (mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "");
      // Website-grabber manifests only: text and other non-A/V representations
      // are never downloaded, so their addressing must not reject an otherwise
      // supported presentation. Other callers keep the original strict parse.
      if (genericSegmentBase && type !== "video" && type !== "audio") continue;
      const track = trackFromRepresentation(rep, adaptation, period, root, rootBase, duration, allowFullSegmentBase, genericSegmentBase);
      if (track && (type === "video" || type === "audio")) tracks.push({ ...track, type });
    }
  }
  const videos = tracks.filter((track) => track.type === "video").sort(
    (a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth,
  );
  const audios = tracks.filter((track) => track.type === "audio").sort(
    (a, b) => b.bandwidth - a.bandwidth,
  );
  if (!videos.length && !audios.length)
    throw new Error("The DASH manifest contains no supported audio or video representations.");
    const video=preferredHeight===null?videos[0]||null:videos.find(track=>track.height===preferredHeight);
    if(preferredHeight!==null&&!video)throw new Error("The selected DASH resolution is no longer available.");
    return { kind: "dash-static", video, audio: audios[0] || null, duration, videos };
}

module.exports = { parseXml,
  MAX_MANIFEST_BYTES,
  MAX_SEGMENTS,
  parseByteRange,
  parseHlsPlaylist,
  parseDashMpd,
};

"use strict";
const { parseHlsPlaylist, MAX_MANIFEST_BYTES } = require("./adaptive-manifest");
const { validatePublicUrl } = require("./public-transfer-policy");
const POLICY = "universal-public",
  MAX_WINDOW = 600;
const resource = (url, origin) => {
  const safe = validatePublicUrl(url, POLICY);
  if (new URL(safe).origin !== origin)
    throw Error("Live HLS requires same-origin public media resources.");
  return safe;
};
function parseLiveHls(text, url) {
  if (
    typeof text !== "string" ||
    Buffer.byteLength(text) > MAX_MANIFEST_BYTES ||
    !text.startsWith("#EXTM3U")
  )
    throw Error("Invalid live HLS manifest.");
  const origin = new URL(validatePublicUrl(url, POLICY)).origin,
    lines = text.split(/\r?\n/).map((x) => x.trim());
  if (
    lines.some(
      (l) =>
        /^#EXT-X-(?:SESSION-)?KEY:/.test(l) &&
        !/^#EXT-X-(?:SESSION-)?KEY:METHOD=NONE(?:,|$)/.test(l),
    )
  )
    throw Error("Encrypted or protected HLS is not supported.");
  if (lines.some((l) => /^#EXT-X-(?:DEFINE|I-FRAMES-ONLY|GAP)(?::|$)/.test(l)))
    throw Error("Unsupported live HLS resource or gap.");
  if (lines.some((l) => l.startsWith("#EXT-X-STREAM-INF:"))) {
    const p = parseHlsPlaylist(text, url);
    if (p.kind !== "hls-master") throw Error("Invalid live HLS master.");
    const options = p.options.filter(
      (x) =>
        new URL(x.variant.url).origin === origin &&
        (!x.audioUrl || new URL(x.audioUrl).origin === origin),
    );
    return {
      kind: "master",
      options: options.map((x) => ({
        ...x.variant,
        url: resource(x.variant.url, origin),
        audioUrl: x.audioUrl ? resource(x.audioUrl, origin) : null,
      })),
    };
  }
  const ended = lines.includes("#EXT-X-ENDLIST");
  const seq = lines.filter((l) => l.startsWith("#EXT-X-MEDIA-SEQUENCE:"));
  if (seq.length !== 1 || !/^\d{1,15}$/.test(seq[0].split(":")[1]))
    throw Error("Live HLS requires an explicit valid media sequence.");
  const sequence = Number(seq[0].split(":")[1]);
  const td = lines.filter((l) => l.startsWith("#EXT-X-TARGETDURATION:"));
  if (td.length !== 1 || !/^\d{1,3}$/.test(td[0].split(":")[1]))
    throw Error("Live HLS requires a valid target duration.");
  const target = Number(td[0].split(":")[1]);
  if (target < 1 || target > 120)
    throw Error("Live HLS target duration is outside the supported range.");
  const ds = lines.filter((l) =>
    l.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE:"),
  );
  if (ds.length > 1 || (ds.length && !/^\d{1,15}$/.test(ds[0].split(":")[1])))
    throw Error("Invalid discontinuity sequence.");
  let period = ds.length ? Number(ds[0].split(":")[1]) : 0;
  let clock = null,
    pendingDuration = null,
    lastBoundary = 0,
    seenSegment = false,
    mapAllowed = true;
  const metadata = [];
  for (const line of lines) {
    if (line === "#EXT-X-DISCONTINUITY") {
      if (pendingDuration !== null)
        throw Error("Invalid discontinuity boundary.");
      period++;
      clock = null;
      lastBoundary = metadata.length;
      mapAllowed = true;
    } else if (line.startsWith("#EXT-X-MAP:")) {
      if (!mapAllowed)
        throw Error("Initialization changed without a discontinuity.");
      mapAllowed = false;
    } else if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
      const raw = line.slice("#EXT-X-PROGRAM-DATE-TIME:".length);
      if (
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(
          raw,
        )
      )
        throw Error("Invalid live program timestamp.");
      const explicit = Date.parse(raw);
      if (
        !Number.isFinite(explicit) ||
        (clock !== null && Math.abs(clock - explicit) > 1000)
      )
        throw Error("The live program timestamp is inconsistent.");
      clock = explicit;
    } else if (line.startsWith("#EXTINF:")) {
      pendingDuration = Number(line.slice(8).split(",")[0]);
    } else if (line && !line.startsWith("#")) {
      if (pendingDuration === null)
        throw Error("Missing live segment duration.");
      metadata.push({ pdt: clock, period });
      if (clock !== null) clock += pendingDuration * 1000;
      pendingDuration = null;
      mapAllowed = false;
      seenSegment = true;
    }
  }
  if (
    !seenSegment ||
    lastBoundary >= metadata.length ||
    !Number.isSafeInteger(period)
  )
    throw Error("No complete live period is available.");
  const parsed = parseHlsPlaylist(
    ended ? text : text + "\n#EXT-X-ENDLIST\n",
    url,
  );
  if (
    parsed.kind !== "hls-media" ||
    parsed.segments.length !== metadata.length ||
    parsed.segments.length > MAX_WINDOW ||
    !Number.isSafeInteger(sequence + parsed.segments.length)
  )
    throw Error("Live HLS window exceeds the recording limits.");
  if (parsed.map?.range || parsed.segments.some((s) => s.range))
    throw Error("Byte-range live HLS is not supported.");
  if (parsed.map) parsed.map.url = resource(parsed.map.url, origin);
  return {
    kind: "media",
    ended,
    sequence: sequence + lastBoundary,
    target,
    map: parsed.map,
    period,
    segments: parsed.segments.slice(lastBoundary).map((s, i) => {
      if (!(s.duration > 0 && s.duration <= target + 1))
        throw Error("Invalid live segment duration.");
      return {
        ...s,
        url: resource(s.url, origin),
        sequence: sequence + lastBoundary + i,
        ...metadata[lastBoundary + i],
      };
    }),
  };
}
function validateDuration(seconds) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600)
    throw Error("Choose a recording duration between 1 and 3600 seconds.");
  return seconds;
}
module.exports = { parseLiveHls, validateDuration, MAX_WINDOW };

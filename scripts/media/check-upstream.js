"use strict";
// Read-only diagnostics. No accounts, downloads, signing, or publishing.
const fs = require("node:fs/promises");
const {
  parseCatalog,
  compare,
  CATALOG,
} = require("../../src/main/media/SignedMediaToolUpdates");
const baseline = require("../../src/shared/tools-manifest.json").ytDlp;
async function json(url, max) {
  const r = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "User-Agent": "Downbound-maintenance",
      Accept: "application/json",
    },
  });
  if (!r.ok) throw Error("HTTP " + r.status);
  let n = 0;
  const chunks = [];
  for await (const b of r.body) {
    n += b.length;
    if (n > max) throw Error("Response exceeds limit");
    chunks.push(Buffer.from(b));
  }
  return Buffer.concat(chunks);
}
(async () => {
  const lines = [
    "## Media maintenance",
    "",
    "Browser-provider tests exercise deterministic fixtures, not live TikTok/Facebook accounts. A passing test is not a live-site certification.",
    "",
  ];
  let approved = baseline.version;
  try {
    const m = parseCatalog(await json(CATALOG, 8192));
    if (compare(m.version, baseline.version) < 0)
      throw Error("Catalog older than bundled baseline");
    if (
      compare(m.version, baseline.version) === 0 &&
      m.sha256 !== baseline.assets["win32-x64"].sha256
    )
      throw Error("Catalog digest conflicts with baseline");
    approved = m.version;
    lines.push(
      "- Signed Windows catalog: " +
        approved +
        " (signature and expiry valid).",
    );
  } catch (e) {
    lines.push(
      "- Signed catalog unavailable or invalid. Existing verified tools remain usable.",
    );
    console.log("::warning::Signed media catalog could not be verified.");
  }
  try {
    const r = JSON.parse(
      (
        await json(
          "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest",
          1024 * 1024,
        )
      ).toString("utf8"),
    );
    if (r.draft || r.prerelease || !Array.isArray(r.assets))
      throw Error("Unexpected release");
    const asset = r.assets.find((a) => a.name === "yt-dlp.exe");
    if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest || ""))
      throw Error("No upstream SHA-256 digest");
    const newer = compare(r.tag_name, approved) > 0;
    lines.push(
      "- Upstream stable yt-dlp: " +
        r.tag_name +
        (newer
          ? " — review and test a new candidate."
          : " — no newer version than the approved catalog."),
    );
    if (newer)
      console.log(
        "::notice::New yt-dlp candidate requires maintainer review and tests.",
      );
  } catch {
    lines.push("- Upstream release check unavailable; retry later.");
    console.log("::warning::Upstream release check unavailable.");
  }
  lines.push(
    "",
    "No remote code was activated and nothing was published by this job.",
  );
  const summary = lines.join("\n") + "\n";
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

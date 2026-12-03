"use strict";
// Read-only diagnostics. No accounts, downloads, signing, or publishing.
const fs = require("node:fs/promises");
const {
  parseCatalog,
  compare,
  CATALOG,
} = require("../../src/main/media/SignedMediaToolUpdates");
const baseline = require("../../src/shared/tools-manifest.json").ytDlp;
const DAY = 86400000;
const RENEWAL_WINDOW = 14 * DAY;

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

function catalogHealth(m, now) {
  const remaining = m.expiresAt - now;
  return {
    expires: new Date(m.expiresAt).toISOString(),
    daysRemaining: Math.max(0, Math.ceil(remaining / DAY)),
    renewalDue: remaining <= RENEWAL_WINDOW,
  };
}

function upstreamMessage(version, approvedVersion, baselineVersion) {
  const reference = approvedVersion || baselineVersion;
  const newer = compare(version, reference) > 0;
  return {
    newer,
    text: approvedVersion
      ? newer
        ? " — review and test a new candidate."
        : " — no newer version than the approved catalog."
      : newer
        ? " — newer than the bundled baseline; restore catalog verification before approving a candidate."
        : " — no newer version than the bundled baseline; catalog status remains unknown.",
  };
}

async function main() {
  const lines = [
    "## Media maintenance",
    "",
    "Browser-provider tests exercise deterministic fixtures, not live TikTok/Facebook accounts. A passing test is not a live-site certification.",
    "",
  ];
  let approved = null;
  try {
    const now = Date.now();
    const m = parseCatalog(await json(CATALOG, 8192), { now });
    if (compare(m.version, baseline.version) < 0)
      throw Error("Catalog older than bundled baseline");
    if (
      compare(m.version, baseline.version) === 0 &&
      m.sha256 !== baseline.assets["win32-x64"].sha256
    )
      throw Error("Catalog digest conflicts with baseline");
    approved = m.version;
    const health = catalogHealth(m, now);
    lines.push(
      "- Signed Windows catalog: " +
        approved +
        " (signature and expiry valid).",
      "- Catalog expires: " +
        health.expires +
        " (" +
        health.daysRemaining +
        " days remaining).",
    );
    if (health.renewalDue) {
      lines.push(
        "- Renewal due: review and refresh the catalog before expiry.",
      );
      console.log("::warning::Signed media catalog expires within 14 days.");
    }
  } catch {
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
    const status = upstreamMessage(r.tag_name, approved, baseline.version);
    lines.push("- Upstream stable yt-dlp: " + r.tag_name + status.text);
    if (status.newer && approved)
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
}
module.exports = { catalogHealth, upstreamMessage };
if (require.main === module)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });

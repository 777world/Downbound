"use strict";
// Maintainer-only signing. Never run in hosted CI; private key stays DPAPI-protected.
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  { spawnSync } = require("node:child_process");
const keyDir = path.join(
  process.env.LOCALAPPDATA || "",
  "Downbound-ReleaseKeys",
);
const keyFile = path.join(keyDir, "media-catalog-ed25519.dpapi");
const publicFile = path.resolve(
  __dirname,
  "../../src/shared/media-catalog-key.json",
);
const manifest = require("../../src/shared/tools-manifest.json").ytDlp;
const dpapi = (mode, input) => {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA)
    throw Error("Use the authorized Windows signing workstation.");
  const operation = mode === "protect" ? "Protect" : "Unprotect";
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $x=[Security.Cryptography.ProtectedData]::" +
        operation +
        "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($x))",
    ],
    { input: input.toString("base64"), encoding: "utf8", windowsHide: true },
  );
  if (result.status !== 0 || !result.stdout)
    throw Error("Windows key protection failed");
  return Buffer.from(result.stdout, "base64");
};
function initialize() {
  if (fs.existsSync(keyFile) || fs.existsSync(publicFile))
    throw Error("Signing key already exists; never rotate implicitly.");
  fs.mkdirSync(keyDir, { recursive: true });
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const secret = privateKey.export({ type: "pkcs8", format: "der" });
  try {
    fs.writeFileSync(keyFile, dpapi("protect", secret), {
      flag: "wx",
      mode: 0o600,
    });
  } finally {
    secret.fill(0);
  }
  fs.writeFileSync(
    publicFile,
    JSON.stringify(
      {
        algorithm: "Ed25519",
        publicKey: publicKey
          .export({ type: "spki", format: "der" })
          .toString("base64"),
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  console.log(
    "Generated public trust anchor; private signing key is DPAPI-protected outside the repository.",
  );
}
function sign(version, file, expectedHash, out) {
  if (
    !/^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/.test(version) ||
    !/^[a-f0-9]{64}$/.test(expectedHash) ||
    !file ||
    !out
  )
    throw Error(
      "Usage: sign VERSION REVIEWED_BINARY APPROVED_SHA256 OUTPUT_JSON",
    );
  const bytes = fs.readFileSync(file);
  if (
    bytes.length < 1024 ||
    bytes.length > 80 * 1024 * 1024 ||
    bytes.subarray(0, 2).toString() !== "MZ"
  )
    throw Error("Invalid Windows executable");
  const hash = crypto.createHash("sha256").update(bytes).digest("hex");
  if (hash !== expectedHash) throw Error("Reviewed binary digest mismatch");
  if (
    version === manifest.version &&
    hash !== manifest.assets["win32-x64"].sha256
  )
    throw Error("Baseline digest mismatch");
  const checked = spawnSync(
    path.resolve(file),
    ["--ignore-config", "--version"],
    { encoding: "utf8", timeout: 15000, maxBuffer: 4096, windowsHide: true },
  );
  if (checked.status !== 0 || checked.stdout.trim() !== version)
    throw Error("Reviewed binary version mismatch");
  const raw = dpapi("unprotect", fs.readFileSync(keyFile));
  try {
    const privateKey = crypto.createPrivateKey({
      key: raw,
      format: "der",
      type: "pkcs8",
    });
    const trusted = JSON.parse(fs.readFileSync(publicFile, "utf8"));
    if (
      crypto
        .createPublicKey(privateKey)
        .export({ type: "spki", format: "der" })
        .toString("base64") !== trusted.publicKey
    )
      throw Error("Wrong signing key");
    const now = Date.now(),
      payload = Buffer.from(
        JSON.stringify({
          schema: 1,
          platform: "win32-x64",
          version,
          sha256: hash,
          size: bytes.length,
          issuedAt: now,
          expiresAt: now + 90 * 86400000,
        }),
      );
    const envelope = {
      payload: payload.toString("base64"),
      signature: crypto.sign(null, payload, privateKey).toString("base64"),
    };
    fs.writeFileSync(out, JSON.stringify(envelope, null, 2) + "\n", {
      flag: "wx",
    });
    console.log("Signed approved media catalog " + version + " " + hash);
  } finally {
    raw.fill(0);
  }
}
const [mode, ...args] = process.argv.slice(2);
if (mode === "init") initialize();
else if (mode === "sign" && args.length === 4) sign(...args);
else
  throw Error(
    "Use init or sign VERSION REVIEWED_BINARY APPROVED_SHA256 OUTPUT_JSON",
  );

"use strict";
const { createHash, timingSafeEqual } = require("node:crypto");
const { validateUrl } = require("./utils");

function sftpSource(raw) {
  const url = new URL(validateUrl(raw, ["sftp:"]));
  const remote = decodeURIComponent(url.pathname);
  if (!url.hostname || url.search || url.hash || !remote.startsWith("/") ||
      remote.endsWith("/") || /[\x00-\x1f\x7f\\]/.test(remote))
    throw new Error("Enter an SFTP URL to an individual file without credentials or query parameters.");
  return { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port) || 22, remote };
}

function validateSftpAuth(auth) {
  if (!auth || typeof auth.username !== "string" || !auth.username.trim() ||
      auth.username.length > 256 || /[\x00-\x1f\x7f]/.test(auth.username) ||
      typeof auth.password !== "string" || !auth.password || auth.password.length > 4096)
    throw new Error("SFTP requires a username and password.");
  const pin = /^SHA256:([A-Za-z0-9+/]{43})$/.exec(auth.hostFingerprint || "");
  const digest = pin && Buffer.from(pin[1], "base64");
  if (!digest || digest.length !== 32 || digest.toString("base64").replace(/=+$/, "") !== pin[1])
    throw new Error("Enter the server's verified SHA256 SSH host-key fingerprint.");
  return { username: auth.username, password: auth.password, digest };
}

function sftpError(message, code, retryable = false) {
  return Object.assign(new Error(message), { code, retryable });
}

// No trust-on-first-use: the server key must match an independently obtained
// fingerprint before ssh2 is permitted to send authentication credentials.
async function withSftp(source, auth, { signal, timeout = 30000 }, work) {
  const { username, password, digest } = validateSftpAuth(auth);
  signal.throwIfAborted();
  const { Client } = require("ssh2");
  const client = new Client();
  let verified = false;
  let connectionError;
  let rejectClosed;
  const closed = new Promise((_, reject) => { rejectClosed = reject; });
  closed.catch(() => {});
  const fail = error => {
    connectionError ||= error;
    rejectClosed(connectionError);
  };
  const onAbort = () => {
    fail(signal.reason || new Error("SFTP transfer cancelled."));
    client.destroy();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  client.on("error", error => {
    const authFailed = error.level === "client-authentication";
    fail(!verified && error.level === "handshake"
      ? sftpError("SSH host-key verification failed.", "SFTP_HOST_KEY")
      : authFailed
        ? sftpError("SFTP authentication failed.", "SFTP_AUTH")
        : sftpError("SFTP connection failed.", "SFTP_CONNECTION", true));
  });
  client.on("close", () => fail(sftpError("SFTP connection closed.", "SFTP_CONNECTION", true)));
  const operation = callback => {
    let timer;
    const result = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const error = sftpError("SFTP operation timed out.", "ETIMEDOUT", true);
        fail(error);
        client.destroy();
        reject(error);
      }, timeout);
      timer.unref?.();
      try {
        callback((error, ...values) => {
          if (error) reject(sftpError("SFTP file operation failed.", "SFTP_FILE"));
          else resolve(values);
        });
      } catch { reject(sftpError("SFTP file operation failed.", "SFTP_FILE")); }
    });
    return Promise.race([result, closed]).finally(() => clearTimeout(timer));
  };
  try {
    await operation(done => {
      client.once("ready", () => done(null));
      client.connect({
        host: source.host, port: source.port, username, password,
        readyTimeout: timeout, keepaliveInterval: 10000, keepaliveCountMax: 3,
        hostVerifier(key) {
          const actual = createHash("sha256").update(key).digest();
          verified = timingSafeEqual(actual, digest);
          if (!verified) fail(sftpError("SSH host-key verification failed.", "SFTP_HOST_KEY"));
          return verified;
        },
      });
    });
    const [sftp] = await operation(done => client.sftp(done));
    return await work(sftp, operation);
  } finally {
    signal.removeEventListener("abort", onAbort);
    client.destroy();
  }
}

module.exports = { sftpSource, validateSftpAuth, withSftp };

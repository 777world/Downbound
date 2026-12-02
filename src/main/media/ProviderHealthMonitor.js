"use strict";

// Advisory local observations, never a reason to disable a provider or activate code.
const WINDOW_MS = 30 * 60 * 1000;
const THRESHOLD = 3;
const MAX_EVENTS = 32;
const IGNORED = new Set([
  "BROWSER_CAPTURE_REQUIRED",
  "BROWSER_EXTENSION_UPDATE_REQUIRED",
  "PROVIDER_UNSUPPORTED_URL",
  "ABORT_ERR",
  "ERR_CANCELED",
  "ERR_CANCELLED",
]);
function isCancellation(error) {
  return (
    error?.name === "AbortError" ||
    error?.name === "CanceledError" ||
    error?.name === "CancelledError" ||
    ["ABORT_ERR", "ERR_CANCELED", "ERR_CANCELLED"].includes(error?.code)
  );
}
class ProviderHealthMonitor {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.entries = new Map();
  }
  recent(id, now) {
    const entry = this.entries.get(id);
    if (!entry) return [];
    return entry.failures.filter((at) => at <= now && now - at < WINDOW_MS);
  }
  success(id) {
    this.entries.set(id, { failures: [], lastSuccessAt: this.now() });
  }
  failure(id, error) {
    if (isCancellation(error) || IGNORED.has(error?.code)) return;
    const now = this.now();
    const entry = this.entries.get(id);
    const failures = this.recent(id, now);
    failures.push(now);
    this.entries.set(id, {
      failures: failures.slice(-MAX_EVENTS),
      lastSuccessAt: entry?.lastSuccessAt ?? null,
    });
  }
  status(id) {
    const now = this.now();
    const entry = this.entries.get(id);
    const failures = this.recent(id, now);
    return {
      state:
        failures.length >= THRESHOLD
          ? "investigate"
          : failures.length
            ? "observing"
            : entry?.lastSuccessAt != null
              ? "observed-success"
              : "not-observed",
      recentFailures: failures.length,
      lastSuccessAt: entry?.lastSuccessAt ?? null,
      lastFailureAt: failures.at(-1) ?? null,
      windowMs: WINDOW_MS,
      threshold: THRESHOLD,
    };
  }
}
module.exports = { ProviderHealthMonitor, isCancellation };

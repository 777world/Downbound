const GLOBAL_CONNECTIONS = 64;
const INITIAL_CONNECTIONS_PER_ORIGIN = 8;
const MAX_CONNECTIONS_PER_ORIGIN = 64;
const RECOVERY_BYTES = 1024 * 1024;
const LATENCY_PARALLELISM_THRESHOLD_MS = 50;
const LATENCY_PARALLELISM_TARGET = 16;
const RATE_LIMIT_UPSHIFT_COOLDOWN_MS = 30_000;
const SLOW_SAMPLE_RATIO = 0.45;
const SLOW_SAMPLES_TO_BACKOFF = 6;

// Connection feedback deliberately requires successful, complete transfers.
// Untrusted Content-Length or partially received responses never tune limits.
function completedThroughput(response, concurrent) {
  const bytes = Number(response?.headers?.["content-length"]);
  const elapsed = Number(response?.elapsedMs);
  if (
    response?.complete !== true ||
    response.statusCode < 200 ||
    response.statusCode >= 300 ||
    !Number.isSafeInteger(bytes) ||
    bytes < RECOVERY_BYTES ||
    !Number.isFinite(elapsed) ||
    elapsed < 40 ||
    elapsed > 3_600_000
  ) return 0;
  return (bytes * 1000 / elapsed) * Math.max(1, concurrent);
}

// The budget owns active requests, including probes and redirect hops. A
// request queued here has not opened a socket or started its network timeout.
class HttpConnectionBudget {
  constructor({
    global = GLOBAL_CONNECTIONS,
    initial = INITIAL_CONNECTIONS_PER_ORIGIN,
    maximum = MAX_CONNECTIONS_PER_ORIGIN,
  } = {}) {
    this.global = global;
    this.initial = initial;
    this.maximum = maximum;
    this.origins = new Map();
    // FIFO within each origin, round-robin between eligible origins.
    // A single large range batch cannot monopolize newly freed global slots.
    this.waiting = new Map();
    this.active = 0;
  }

  pruneIdleOrigins() {
    if (this.origins.size <= 256) return;
    const now = Date.now();
    for (const [origin, state] of this.origins) {
      if (this.origins.size <= 256) break;
      // Never discard a queued/active lease or forget an active rate limit.
      if (state.active === 0 && state.waiting === 0 && state.retryAt <= now)
        this.origins.delete(origin);
    }
  }

  acquire(origin, signal, connectionDemand = 0) {
    signal?.throwIfAborted();
    if (!this.origins.has(origin)) {
      if (this.origins.size >= 256) {
        const idle = [...this.origins.entries()].find(
          ([, state]) =>
            state.active === 0 &&
            state.waiting === 0 &&
            state.retryAt <= Date.now(),
        );
        if (idle) this.origins.delete(idle[0]);
      }
      this.origins.set(origin, {
        active: 0,
        waiting: 0,
        limit: this.initial,
        healthy: 0,
        retryAt: 0,
        peakThroughput: 0,
        slowSamples: 0,
        observedSamples: 0,
        requestLatencyMs: 0,
        connectionDemand: 0,
        rateLimitedUntil: 0,
        congestionCooldownUntil: 0,
        throttleWave: 0,
      });
    }
    const state = this.origins.get(origin);
    if (state.active === 0 && state.waiting === 0) state.connectionDemand = 0;
    state.connectionDemand = Math.max(
      state.connectionDemand,
      Number.isFinite(connectionDemand) ? connectionDemand : 0,
    );
    return new Promise((resolve, reject) => {
      const entry = { state, signal, resolve };
      let pending = this.waiting.get(state);
      if (!pending) {
        pending = new Set();
        this.waiting.set(state, pending);
      }
      entry.abort = () => {
        if (!pending.delete(entry)) return;
        if (!pending.size) this.waiting.delete(state);
        state.waiting--;
        reject(signal.reason);
        this.pruneIdleOrigins();
        this.drain();
      };
      state.waiting++;
      pending.add(entry);
      signal?.addEventListener("abort", entry.abort, { once: true });
      this.drain();
    });
  }

  release(state, response, throttleWave) {
    const concurrent = state.active;
    this.active--;
    state.active--;
    if (response?.statusCode === 429 || response?.statusCode === 503) {
      state.slowSamples = 0;
      state.healthy = 0;
      const now = Date.now();
      if (throttleWave === state.throttleWave) {
        state.throttleWave++;
        state.limit = Math.max(1, Math.floor(state.limit / 2));
      } else if (
        response.statusCode === 429 && throttleWave === state.throttleWave - 1 &&
        now < state.retryAt && concurrent > 1
      ) {
        // A burst of rejections from sockets already admitted is one overload
        // event. Lower the cap as the rejected sockets leave that cohort.
        state.limit = Math.min(state.limit, concurrent - 1);
      }
      // Repeated throttling while parallel requests are active is stronger
      // evidence of congestion than an isolated 429/503. Retain the reduced
      // limit for the existing cooldown, without delaying unrelated origins.
      const repeated = concurrent >= 2 && now < state.rateLimitedUntil;
      state.rateLimitedUntil = now + RATE_LIMIT_UPSHIFT_COOLDOWN_MS;
      if (repeated || now < state.congestionCooldownUntil)
        state.congestionCooldownUntil = state.rateLimitedUntil;
      state.retryAt = Math.max(
        state.retryAt,
        Date.now() + (response.retryAfterMs || 1000),
      );
    } else if (
      response?.complete &&
      response.statusCode >= 200 &&
      response.statusCode < 300 &&
      Number(response.headers?.["content-length"]) >= RECOVERY_BYTES
    ) {
      const latency = Number(response.requestLatencyMs);
      if (Number.isFinite(latency) && latency >= 0) {
        state.requestLatencyMs = state.requestLatencyMs
          ? state.requestLatencyMs * 0.75 + latency * 0.25
          : latency;
      }
      if (Date.now() < state.congestionCooldownUntil) state.healthy = 0;
      else if (state.limit < this.maximum && ++state.healthy >= state.limit) {
        if (
          state.limit < LATENCY_PARALLELISM_TARGET &&
          state.connectionDemand >= LATENCY_PARALLELISM_TARGET &&
          state.requestLatencyMs >= LATENCY_PARALLELISM_THRESHOLD_MS &&
          Date.now() >= state.rateLimitedUntil
        ) {
          state.limit = Math.min(
            LATENCY_PARALLELISM_TARGET,
            state.connectionDemand,
            this.maximum,
          );
        } else state.limit++;
        state.healthy = 0;
      }
    }
    // A conservative fallback when measured aggregate throughput collapses
    // for several complete requests. Do not chase individual slow samples or
    // tune on redirects, server errors, partial responses, or tiny probes.
    const throughput = completedThroughput(response, concurrent);
    if (throughput > 0) {
      state.observedSamples++;
      state.peakThroughput = Math.max(
        throughput,
        state.peakThroughput * 0.98,
      );
      if (
        state.observedSamples >= SLOW_SAMPLES_TO_BACKOFF &&
        concurrent >= 2 &&
        throughput < state.peakThroughput * SLOW_SAMPLE_RATIO
      ) {
        state.slowSamples++;
      } else state.slowSamples = 0;
      if (state.slowSamples >= SLOW_SAMPLES_TO_BACKOFF && state.limit > 1) {
        state.limit = Math.max(1, state.limit - 1);
        state.healthy = 0;
        state.slowSamples = 0;
        state.observedSamples = 0;
        // Avoid pinning to a temporary historical peak after congestion.
        state.peakThroughput = throughput;
      }
    }
    this.pruneIdleOrigins();
    this.drain();
  }

  drain() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const now = Date.now();
    // If every global slot is busy, a release will wake the scheduler.
    // Do not arm a retry timer that cannot admit work.
    while (this.active < this.global && this.waiting.size) {
      let nextRetry = Infinity;
      let admitted = false;
      for (const [state, pending] of this.waiting) {
        if (state.retryAt > now) {
          nextRetry = Math.min(nextRetry, state.retryAt);
          continue;
        }
        if (state.active >= state.limit) continue;
        const entry = pending.values().next().value;
        pending.delete(entry);
        // Move this origin behind other eligible origins, preserving its FIFO.
        this.waiting.delete(state);
        if (pending.size) this.waiting.set(state, pending);
        entry.signal?.removeEventListener("abort", entry.abort);
        state.waiting--;
        state.active++;
        this.active++;
        const throttleWave = state.throttleWave;
        let released = false;
        entry.resolve((response) => {
          if (released) return;
          released = true;
          this.release(state, response, throttleWave);
        });
        admitted = true;
        break;
      }
      if (!admitted) {
        if (Number.isFinite(nextRetry))
          this.timer = setTimeout(() => this.drain(), Math.max(1, nextRetry - now));
        break;
      }
    }
  }
}

module.exports = {
  HttpConnectionBudget,
  GLOBAL_CONNECTIONS,
  MAX_CONNECTIONS_PER_ORIGIN,
};

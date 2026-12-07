const { isSensitiveHeader } = require("../utils/sensitive-headers");
const { DEFAULT_IDENTITY, identityHeaders } = require("./request-identity");
const { cookieHeaderFor } = require("./cookie-jar");
const {
  caBundle,
  certificateError,
  isCertificateError,
} = require("./tls-certificates");
const http = require("node:http");
const https = require("node:https");
const { validateUrl } = require("./utils");
const { validatePublicUrl, createPublicLookup, validatePublicHeaders } = require("./public-transfer-policy");
const {
  HttpConnectionBudget,
  MAX_CONNECTIONS_PER_ORIGIN,
} = require("./http-connection-budget");
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const connectionBudget = new HttpConnectionBudget();
// Bounded keep-alive agents reuse probe/transfer and sequential-download
// connections without retaining an unbounded pool per history item.
const AGENTS = {
  "http:": new http.Agent({
    keepAlive: true,
    maxSockets: MAX_CONNECTIONS_PER_ORIGIN,
    maxFreeSockets: 8,
    scheduling: "lifo",
  }),
  "https:": new https.Agent({
    keepAlive: true,
    maxSockets: MAX_CONNECTIONS_PER_ORIGIN,
    maxFreeSockets: 8,
    scheduling: "lifo",
  }),
};

// Separate pool: provider requests never reuse sockets opened by unrestricted downloads.
const PUBLIC_AGENT = new https.Agent({
  keepAlive: true, maxSockets: MAX_CONNECTIONS_PER_ORIGIN,
  maxFreeSockets: 4, scheduling: "lifo", lookup: createPublicLookup(),
});

// Wikimedia asks automated clients to identify the application, serialize
// requests and honor rate-limit backoff. This pool is isolated from other jobs.
const COMMONS_AGENT = new https.Agent({
  keepAlive: true, maxSockets: 1, maxFreeSockets: 1,
  scheduling: "lifo", lookup: createPublicLookup(),
});
const COMMONS_USER_AGENT = `Downbound/${require("../../../package.json").version} (${require("../../../package.json").homepage})`;
// Agents that also trust roots installed on this device. Built lazily so a
// machine with an unreadable store keeps the bundled roots unchanged.
const TRUSTED_AGENTS = new Map();
function trustedAgent(protocol) {
  if (!TRUSTED_AGENTS.has(protocol)) {
    const Agent = protocol === "https:" ? https.Agent : http.Agent;
    TRUSTED_AGENTS.set(
      protocol,
      new Agent({
        keepAlive: true,
        maxSockets: MAX_CONNECTIONS_PER_ORIGIN,
        maxFreeSockets: 8,
        scheduling: "lifo",
        ...(protocol === "https:" ? { ca: caBundle() } : {}),
      }),
    );
  }
  return TRUSTED_AGENTS.get(protocol);
}

function httpError(status, detail = "", retryAfterMs = 0) {
  const error = new Error(`HTTP ${status}${detail ? `: ${detail}` : ""}`);
  error.statusCode = status;
  error.retryable = status === 408 || status === 429 || status >= 500;
  error.retryAfterMs = retryAfterMs;
  return error;
}
function retryDelay(value) {
  if (!value) return 0;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds)
    ? Math.max(0, Math.min(3600000, seconds * 1000))
    : 0;
}

async function request(
  url,
  {
    method = "GET",
    headers = {},
    timeout = 30000,
    signal,
    requestOptions = {},
    sameOriginOnly = false,
    networkPolicy,
    allowRedirect,
    budget = connectionBudget,
    connectionDemand = 0,
    referer,
    refererScope,
    requestIdentity,
    trustSystemCertificates = true,
    cookieJar,
  } = {},
) {
  let refererValue;
  const identity = requestIdentity || DEFAULT_IDENTITY;
  const restricted = networkPolicy !== undefined;
  const validate = restricted ? value => validatePublicUrl(value, networkPolicy) : validateUrl;
  let current = validate(url);
  if (restricted) {
    validatePublicHeaders(headers);
    if (Object.keys(requestOptions).length)
      throw new Error("Public provider downloads do not permit custom transport options.");
  }
  let forwarded = { ...headers };
  // Embedded-player discovery may identify its parent page the way a browser
  // does for cross-origin requests: by origin only. Never a caller header.
  if (referer !== undefined) {
    if (networkPolicy !== "universal-public")
      throw new Error("A discovery referrer is only permitted for public page analysis.");
    refererValue = new URL(validatePublicUrl(referer, networkPolicy)).origin + "/";
    if (refererScope !== undefined && typeof refererScope !== "function")
      throw new Error("Invalid referrer scope.");
  }
  // The referrer is attached per hop and only to destinations in scope; a
  // redirect to any other host never receives it.
  // Without a discovery referrer, the caller's headers (such as the Referer a
  // browser hand-off forwards; TikTok's CDN requires it) pass through untouched.
  const applyReferer = (target) => {
    if (refererValue === undefined) return;
    delete forwarded.Referer;
    if (refererValue && (!refererScope || refererScope(target) === true)) forwarded.Referer = refererValue;
  };
  applyReferer(current);
  for (let redirects = 0; redirects <= 10; redirects++) {
    signal?.throwIfAborted();
    // A browser cookie jar scopes cookies to each hop. The forwarded single
    // Cookie header would otherwise carry the first host's cookies into a
    // redirect to a different host.
    const hopHeaders = { ...forwarded };
    if (cookieJar) {
      for (const name of Object.keys(hopHeaders))
        if (name.toLowerCase() === "cookie") delete hopHeaders[name];
      const scopedCookies = cookieHeaderFor(cookieJar, current);
      if (scopedCookies) hopHeaders.Cookie = scopedCookies;
    }
    const parsed = new URL(current);
    const release = await budget.acquire(
      parsed.origin,
      signal,
      connectionDemand,
    );
    const startedAt = Date.now();
    let requestLatencyMs = 0;
    const response = await new Promise((resolve, reject) => {
      const transport = parsed.protocol === "https:" ? https : http;
      const req = transport.request(
        parsed,
        {
          agent: restricted ? (networkPolicy === "commons-public" ? COMMONS_AGENT : PUBLIC_AGENT) :
            requestOptions.ca || requestOptions.cert || requestOptions.key
              ? undefined
              : trustSystemCertificates === false
                ? AGENTS[parsed.protocol]
                : trustedAgent(parsed.protocol),
          ...requestOptions,
          // Keep receive buffers bounded while reducing fragmented response reads.
          highWaterMark: requestOptions.highWaterMark ?? 256 * 1024,
          method,
          signal,
          headers: {
            "Accept-Encoding": "identity",
            // Restricted provider flows keep their own identity: Wikimedia asks
            // automated clients to identify the application.
            ...(restricted ? {} : identityHeaders(hopHeaders, identity)),
            ...hopHeaders,
            ...(networkPolicy === "commons-public"
              ? { "User-Agent": COMMONS_USER_AGENT }
              : {}),
          },
        },
        (incoming) => {
          requestLatencyMs = Math.max(0, Date.now() - startedAt);
          // Measure the first body byte without consuming the stream. A
          // readable listener preserves paused-mode backpressure for the
          // eventual download pipeline.
          incoming.once("readable", () => {
            requestLatencyMs = Math.max(0, Date.now() - startedAt);
          });
          // A consumer can be checking the response or opening a checkpoint
          // before it attaches a pipeline. The stream retains errors for the
          // pipeline, and this listener covers that short interval.
          incoming.on("error", () => {});
          resolve(incoming);
        },
      );
      // Socket inactivity alone does not bound DNS lookup or TLS setup.
      const deadline = setTimeout(() => {
        const error = new Error(
          "Connection setup timed out. Check your connection or retry.",
        );
        error.retryable = true;
        req.destroy(error);
      }, timeout);
      deadline.unref?.();
      req.once("response", () => clearTimeout(deadline));
      req.once("error", () => clearTimeout(deadline));
      req.once("close", () => clearTimeout(deadline));
      req.setTimeout(timeout, () => {
        const error = new Error(
          `The server did not respond for ${Math.round(timeout / 1000)} seconds.`,
        );
        error.retryable = true;
        req.destroy(error);
      });
      req.once("error", (error) => {
        if (
          ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNREFUSED"].includes(
            error.code,
          )
        )
          error.retryable = true;
        reject(error);
      });
      req.end();
    }).catch((error) => {
      release();
      throw isCertificateError(error) ? certificateError(error) : error;
    });
    response.retryAfterMs = retryDelay(response.headers["retry-after"]);
    if ((networkPolicy === "commons-public" || networkPolicy?.startsWith("reddit-public:")) && [429, 503].includes(response.statusCode))
      response.retryAfterMs = Math.max(response.retryAfterMs, 60_000);
    const releaseResponse = () =>
      release({
        statusCode: response.statusCode,
        headers: response.headers,
        complete: response.complete,
        retryAfterMs: response.retryAfterMs,
        elapsedMs: Math.max(1, Date.now() - startedAt),
        requestLatencyMs,
      });
    if (response.closed) releaseResponse();
    else response.once("close", releaseResponse);
    if (REDIRECTS.has(response.statusCode) && response.headers.location) {
      let next;
      try {
        next = validate(new URL(response.headers.location, current).href);
        if (allowRedirect && allowRedirect(next, current) !== true)
          throw new Error("The server redirected outside the allowed download hosts.");
      } finally {
        response.destroy();
      }
      if (new URL(next).origin !== parsed.origin) {
        if (sameOriginOnly)
          throw new Error(
            "The server redirected the checksum to a different origin.",
          );
        forwarded = Object.fromEntries(
          Object.entries(forwarded).filter(([key]) => !isSensitiveHeader(key)),
        );
      }
      current = next;
      applyReferer(current);
      continue;
    }
    // The caller only needs the identity and validator headers. A jar-derived
    // Cookie is scoped here and must not travel further into job state.
    const returnedHeaders = { ...hopHeaders };
    if (cookieJar)
      for (const name of Object.keys(returnedHeaders))
        if (name.toLowerCase() === "cookie") delete returnedHeaders[name];
    return { response, url: current, headers: returnedHeaders };
  }
  throw new Error("The server redirected this download too many times.");
}
function parseRange(value) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value || "");
  if (!match) return null;
  const [start, end, total] = match.slice(1).map(Number);
  if (
    ![start, end, total].every(Number.isSafeInteger) ||
    start > end ||
    end >= total
  )
    return null;
  return { start, end, total };
}
function validateRange(response, start, end, total) {
  const range = parseRange(response.headers["content-range"]);
  if (
    response.statusCode !== 206 ||
    !range ||
    range.start !== start ||
    range.end !== end ||
    range.total !== total
  ) {
    response.destroy();
    throw new Error(
      "The server returned an incorrect byte range. The partial file was not marked complete.",
    );
  }
  const length = response.headers["content-length"];
  if (length !== undefined && Number(length) !== end - start + 1) {
    response.destroy();
    throw new Error(
      "The range response length does not match the requested bytes.",
    );
  }
}
module.exports = { request, httpError, parseRange, validateRange };

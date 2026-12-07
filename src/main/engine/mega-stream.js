const { Readable } = require("node:stream");

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_RETRY_DELAY_MS = 350;
const MAX_RETRY_DELAY_MS = 5000;
const AES_BLOCK_BYTES = 16;

function combineSignals(signals) {
  const active = signals.filter(Boolean);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

function requireHttps(input) {
  const address = input instanceof URL ? new URL(input.href) : new URL(input);
  if (address.protocol !== "https:")
    throw new Error("MEGA returned an insecure transfer URL.");
  return address;
}

function parseRangeAddress(address) {
  const match = /(?:^|\/)(\d+)-(\d+)$/.exec(address.pathname);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start
  )
    return null;
  return {
    address,
    pathPrefix: address.pathname.slice(0, match.index),
    start,
    end,
  };
}

function rangeAddress(range, start) {
  const address = new URL(range.address.href);
  address.pathname =
    range.pathPrefix + "/" + start + "-" + range.end;
  return address;
}

function retryDelay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error("MEGA transfer was cancelled."));
      return;
    }
    const finish = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal.reason || new Error("MEGA transfer was cancelled."));
    };
    const timer = setTimeout(finish, milliseconds);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

async function fetchHeaders(fetchImpl, input, options, signals, timeout) {
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(
    () => timeoutController.abort(new Error("MEGA request timed out.")),
    timeout,
  );
  try {
    return await fetchImpl(input, {
      ...options,
      redirect: "error",
      signal: combineSignals([...signals, timeoutController.signal]),
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

function isRetryableStatus(status) {
  return (
    status === 408 ||
    status === 429 ||
    (status >= 500 && status <= 599 && status !== 509)
  );
}

function responseError(response) {
  if (response.status === 509) {
    const remaining = response.headers?.get?.("x-mega-time-left");
    const seconds = remaining === null || remaining === undefined
      ? NaN
      : Number(remaining);
    return Object.assign(
      new Error(
        Number.isFinite(seconds) && seconds >= 0
          ? "MEGA bandwidth limit reached. Try again in " +
            seconds +
            " seconds."
          : "MEGA bandwidth limit reached.",
      ),
      { retryable: false },
    );
  }
  return Object.assign(
    new Error(
      "MEGA rejected a resumed data range (HTTP " + response.status + ").",
    ),
    { retryable: isRetryableStatus(response.status) },
  );
}

function createRangeBody({
  range,
  response: initialResponse,
  controller: initialController,
  fetchImpl,
  options,
  signals,
  timeout,
  maxRetries,
  retryDelayMs,
}) {
  const cancellationSignal = combineSignals(signals);

  async function* readRange() {
    let offset = range.start;
    let requestStart = range.start;
    let duplicateBytes = 0;
    let retries = 0;
    let response = initialResponse;
    let nextController = initialController;

    while (offset <= range.end) {
      const requestController = nextController || new AbortController();
      nextController = null;
      let reader;
      let idleTimer;
      try {
        if (!response) {
          response = await fetchHeaders(
            fetchImpl,
            rangeAddress(range, requestStart),
            options,
            [...signals, requestController.signal],
            timeout,
          );
        }
        if (response.status !== 200) throw responseError(response);
        if (!response.body || typeof response.body.getReader !== "function")
          throw Object.assign(
            new Error("MEGA returned an unsupported download stream."),
            { retryable: false },
          );

        reader = response.body.getReader();
        let emptyChunks = 0;
        while (offset <= range.end) {
          idleTimer = setTimeout(
            () =>
              requestController.abort(
                new Error("MEGA data stream stopped making progress."),
              ),
            timeout,
          );
          let result;
          try {
            result = await reader.read();
          } finally {
            clearTimeout(idleTimer);
            idleTimer = undefined;
          }
          if (result.done)
            throw new Error("MEGA ended the data range before it was complete.");
          if (!result.value || result.value.byteLength === 0) {
            emptyChunks += 1;
            if (emptyChunks > 16)
              throw new Error("MEGA returned too many empty data chunks.");
            continue;
          }
          emptyChunks = 0;

          let bytes = Buffer.from(result.value);
          if (duplicateBytes > 0) {
            const skipped = Math.min(duplicateBytes, bytes.length);
            bytes = bytes.subarray(skipped);
            duplicateBytes -= skipped;
          }
          if (bytes.length === 0) continue;

          const remaining = range.end - offset + 1;
          if (bytes.length > remaining)
            throw Object.assign(
              new Error("MEGA returned more data than the requested range."),
              { retryable: false },
            );
          offset += bytes.length;
          yield bytes;
        }
        return;
      } catch (error) {
        clearTimeout(idleTimer);
        if (cancellationSignal?.aborted)
          throw (
            cancellationSignal.reason ||
            new Error("MEGA transfer was cancelled.")
          );
        if (error?.retryable === false) throw error;

        requestController.abort();
        response = null;
        requestStart = offset - (offset % AES_BLOCK_BYTES);
        duplicateBytes = offset - requestStart;
        retries += 1;
        if (retries > maxRetries)
          throw new Error(
            "MEGA data stream failed after " +
              maxRetries +
              " automatic retries.",
          );
        await retryDelay(
          Math.min(retryDelayMs * 2 ** (retries - 1), MAX_RETRY_DELAY_MS),
          cancellationSignal,
        );
      } finally {
        clearTimeout(idleTimer);
        if (reader) reader.releaseLock();
        if (!requestController.signal.aborted) requestController.abort();
      }
    }
  }

  const body = Readable.from(readRange());
  const pipe = body.pipe;
  body.pipe = function (destination, pipeOptions) {
    body.once("error", (error) => destination.destroy(error));
    return pipe.call(body, destination, pipeOptions);
  };
  return body;
}

async function fetchMegaRange(
  range,
  fetchImpl,
  options,
  signals,
  timeout,
  maxRetries,
  retryDelayMs,
) {
  const cancellationSignal = combineSignals(signals);
  let retries = 0;
  while (true) {
    const controller = new AbortController();
    let response;
    try {
      response = await fetchHeaders(
        fetchImpl,
        rangeAddress(range, range.start),
        options,
        [...signals, controller.signal],
        timeout,
      );
    } catch (error) {
      controller.abort();
      if (cancellationSignal?.aborted)
        throw cancellationSignal.reason || error;
      retries += 1;
      if (retries > maxRetries)
        throw new Error(
          "MEGA could not open the data stream after " +
            maxRetries +
            " automatic retries.",
        );
      await retryDelay(
        Math.min(retryDelayMs * 2 ** (retries - 1), MAX_RETRY_DELAY_MS),
        cancellationSignal,
      );
      continue;
    }

    if (response.status === 200 && response.body?.getReader)
      return {
        status: response.status,
        headers: response.headers,
        body: createRangeBody({
          range,
          response,
          controller,
          fetchImpl,
          options,
          signals,
          timeout,
          maxRetries,
          retryDelayMs,
        }),
      };

    controller.abort();
    if (!isRetryableStatus(response.status)) return response;
    retries += 1;
    if (retries > maxRetries)
      throw new Error(
        "MEGA could not open the data stream after " +
          maxRetries +
          " automatic retries.",
      );
    await retryDelay(
      Math.min(retryDelayMs * 2 ** (retries - 1), MAX_RETRY_DELAY_MS),
      cancellationSignal,
    );
  }
}

function createMegaFetch({
  fetchImpl,
  signal,
  timeout = 30000,
  maxRetries = DEFAULT_MAX_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
}) {
  if (typeof fetchImpl !== "function")
    throw new TypeError("A MEGA fetch implementation is required.");
  if (!Number.isSafeInteger(timeout) || timeout < 1)
    throw new RangeError("MEGA timeout must be a positive safe integer.");
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > 10)
    throw new RangeError("MEGA retry count must be between zero and ten.");
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0)
    throw new RangeError("MEGA retry delay must be a non-negative integer.");

  return async function megaFetch(input, options = {}) {
    const address = requireHttps(input);
    const range = parseRangeAddress(address);
    const signals = [signal, options.signal].filter(Boolean);
    if (range)
      return fetchMegaRange(
        range,
        fetchImpl,
        options,
        signals,
        timeout,
        maxRetries,
        retryDelayMs,
      );
    return fetchImpl(address, {
      ...options,
      redirect: "error",
      signal: combineSignals([
        signal,
        options.signal,
        AbortSignal.timeout(timeout),
      ]),
    });
  };
}

module.exports = { createMegaFetch };

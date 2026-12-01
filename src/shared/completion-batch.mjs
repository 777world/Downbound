// Bounded, trailing aggregation; sustained completion bursts cannot starve delivery.
export function createCompletionBatch(deliver, {
  quietMs = 1800, maxMs = 12000, cooldownMs = 10000,
  now = Date.now, schedule = setTimeout, cancel = clearTimeout,
} = {}) {
  let timer, first = null, lastDelivery = -Infinity, latest;
  let count = 0;
  const flush = () => {
    if (!count) return;
    if (timer !== undefined) cancel(timer);
    timer = undefined;
    const summary = { count, latest };
    count = 0; first = null; latest = undefined;
    lastDelivery = now();
    deliver(summary);
  };
  return {
    add(item) {
      const time = now();
      if (first === null) first = time;
      count++; latest = item;
      if (timer !== undefined) cancel(timer);
      const due = Math.max(lastDelivery + cooldownMs, Math.min(first + maxMs, time + quietMs));
      timer = schedule(flush, Math.max(0, due - time));
      timer?.unref?.();
    },
    clear() {
      if (timer !== undefined) cancel(timer);
      timer = undefined; count = 0; first = null; latest = undefined;
    },
  };
}

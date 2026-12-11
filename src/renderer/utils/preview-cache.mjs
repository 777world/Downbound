// The budget counts UTF-16 code units conservatively (two bytes each).
// Decoded Chromium images are separate and are not included in this budget.
export function createPreviewCache({ maxEntries = 100, maxBytes = 4 * 1024 * 1024 } = {}) {
  const entries = new Map();
  let bytes = 0;
  const cost = (value) => typeof value === "string" ? value.length * 2 : 0;
  function remove(key) {
    if (!entries.has(key)) return false;
    bytes -= cost(entries.get(key));
    return entries.delete(key);
  }
  return {
    has: key => entries.has(key),
    get(key) {
      if (!entries.has(key)) return undefined;
      const value = entries.get(key);
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key, value) {
      remove(key);
      const size = cost(value);
      if (size > maxBytes || maxEntries < 1) return;
      entries.set(key, value);
      bytes += size;
      while (entries.size > maxEntries || bytes > maxBytes)
        remove(entries.keys().next().value);
    },
    delete: remove,
    get size() { return entries.size; },
    get bytes() { return bytes; },
  };
}

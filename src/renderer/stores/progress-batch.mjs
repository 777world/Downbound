// Copy the progress index once per flush, preserving unchanged row identities.
export function applyProgressBatch(state, updates) {
  let next = state.progressById;
  for (const { id, ...data } of updates) {
    if (!state.downloadsById.has(id)) continue;
    const previous = Object.hasOwn(next, id) ? next[id] : {};
    if (Object.keys(data).every((key) => Object.is(previous[key], data[key])))
      continue;
    if (next === state.progressById) next = { ...next };
    Object.defineProperty(next, id, {
      value: { ...previous, ...data }, enumerable: true,
      configurable: true, writable: true,
    });
  }
  return next === state.progressById ? state : { progressById: next };
}

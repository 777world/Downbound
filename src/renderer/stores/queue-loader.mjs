export function createQueueLoader({ invoke, get, set }) {
  let request = null;
  let requestVersion = 0;

  return async function load(force = false) {
    if (!force && request) return request;
    if (!force && get().loaded) return get().queues;

    const version = ++requestVersion;
    set({ loading: true, error: "" });
    const pending = Promise.resolve()
      .then(invoke)
      .then((queues) => {
        const values = Array.isArray(queues) ? queues : [];
        if (version === requestVersion)
          set({ queues: values, loaded: true, loading: false, error: "" });
        return values;
      })
      .catch((error) => {
        if (version === requestVersion)
          set({
            loading: false,
            error: String(error?.message || error),
          });
        throw error;
      })
      .finally(() => {
        if (version === requestVersion) request = null;
      });

    request = pending;
    return pending;
  };
}

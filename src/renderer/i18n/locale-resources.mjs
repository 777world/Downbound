// Keep English immediately available; load other bundled catalogs on demand.
// The shared promise prevents hundreds of translated components from fetching
// the same catalog. Failed loads can be retried and do not poison the cache.
export function createLocaleResources(english, loaders) {
  const resources = Object.assign(Object.create(null), { en: english });
  const pending = new Map(), listeners = new Set();
  const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
  const getSnapshot = code => resources[code] || resources.en;
  const ensure = code => {
    if (!Object.hasOwn(loaders, code) || Object.hasOwn(resources,code))
      return Promise.resolve(getSnapshot(code));
    if (pending.has(code)) return pending.get(code);
    const task = Promise.resolve().then(loaders[code]).then(module => {
      const catalog=module.default;
      if (!catalog || typeof catalog !== "object") throw new Error("Invalid language catalog.");
      resources[code]=catalog;
      for (const listener of listeners) listener();
      return catalog;
    }).finally(()=>pending.delete(code));
    pending.set(code,task);
    return task;
  };
  return {resources,ensure,subscribe,getSnapshot};
}

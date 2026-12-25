const pending = new WeakMap<object, Promise<void>>();

/** Start idle writes synchronously so navigation cannot interrupt a local save. */
export function reserveWrites(stores: readonly object[], run: () => Promise<void>) {
  const prior = stores.map((store) => pending.get(store));
  const next = prior.some(Boolean) ? Promise.allSettled(prior).then(run) : run();
  for (const store of stores) pending.set(store, next);
  const release = () => {
    for (const store of stores) if (pending.get(store) === next) pending.delete(store);
  };
  void next.then(release, release);
  return next;
}

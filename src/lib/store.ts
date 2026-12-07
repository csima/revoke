// Serialized access to chrome.storage.local.
//
// Sync, background enrichment, revokes and UI edits all read-modify-write the
// same keys (most importantly `apps`). chrome.storage has no transactions, so
// two overlapping read-modify-write cycles silently drop one side's changes.
// Every writer in the service worker therefore goes through `mutate`, which
// queues per key and always re-reads the current value inside the lock.

const chains = new Map<string, Promise<unknown>>();

export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  chains.set(key, run.then(() => undefined, () => undefined));
  return run;
}

/**
 * Read `key`, let `fn` return the next value (or mutate in place and return
 * nothing), and write it back — atomically with respect to other `mutate`
 * calls on the same key.
 */
export function mutate<T>(key: string, fallback: T, fn: (current: T) => T | void | Promise<T | void>): Promise<T> {
  return withLock(key, async () => {
    const got = await chrome.storage.local.get({ [key]: fallback });
    const current = (got[key] ?? fallback) as T;
    const next = ((await fn(current)) ?? current) as T;
    await chrome.storage.local.set({ [key]: next });
    return next;
  });
}

export async function read<T>(key: string, fallback: T): Promise<T> {
  const got = await chrome.storage.local.get({ [key]: fallback });
  return (got[key] ?? fallback) as T;
}

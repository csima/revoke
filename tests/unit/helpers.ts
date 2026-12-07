import type { AppEntry } from "../../src/lib/types";

export function app(over: Partial<AppEntry> & { id: string }): AppEntry {
  return {
    platform: "google",
    name: over.id,
    description: null,
    iconUrl: null,
    status: "active",
    scopes: [],
    riskLevel: "unknown",
    accountEmail: null,
    authorizedDate: null,
    lastUsed: null,
    notes: null,
    tags: [],
    riskOverride: false,
    revokeUrl: null,
    externalId: over.id,
    ...over,
  };
}

/** In-memory chrome.storage.local with real asynchrony, so lost-update races show up. */
export function installFakeChromeStorage(delayMs = 2) {
  const data: Record<string, unknown> = {};
  const tick = () => new Promise<void>(r => setTimeout(r, delayMs));
  const local = {
    async get(q: Record<string, unknown> | string | null) {
      await tick();
      if (q == null) return structuredClone(data);
      if (typeof q === "string") return q in data ? { [q]: structuredClone(data[q]) } : {};
      const out: Record<string, unknown> = {};
      for (const [k, fallback] of Object.entries(q)) out[k] = k in data ? structuredClone(data[k]) : fallback;
      return out;
    },
    async set(items: Record<string, unknown>) {
      await tick();
      for (const [k, v] of Object.entries(items)) data[k] = structuredClone(v);
    },
    async remove(k: string) {
      await tick();
      delete data[k];
    },
  };
  (globalThis as any).chrome = {
    storage: { local },
    runtime: { getManifest: () => ({ version: "0.0.0-test" }) },
  };
  return { data, local };
}

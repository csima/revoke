// Pure merge logic for synced apps. Kept free of chrome.* so it is unit-testable.
import type { AppEntry } from "./types";

export function slugify(name: string): string {
  return (name || "").toLowerCase().replace(/[^a-z0-9]/g, "_");
}

/**
 * Storage scope key for an account: "" for the default account, "u<N>" for an
 * additional Google account at /u/<N>/. Index 0 *is* the default account
 * (myaccount.google.com/ and /u/0/ are the same session), so it shares the ""
 * key — apps synced before any account was configured keep their ids and notes.
 */
export function accountKey(a: { accountIndex?: number | null } | null | undefined): string {
  const i = a?.accountIndex;
  return typeof i === "number" && Number.isInteger(i) && i >= 1 ? `u${i}` : "";
}

/** Stable id for an app discovered on a list page, so re-syncs update it in place. */
export function appId(platform: string, name: string, acctKey = "", kindPrefix = ""): string {
  return [platform, acctKey, kindPrefix, slugify(name)].filter(Boolean).join("_");
}

/**
 * Ids are built from a slug of the name, so two different apps can end up with
 * the same id ("Foo Bar" / "Foo-Bar", or names in a script the slug flattens).
 * Give later ones a numeric suffix (page order) so neither overwrites the other.
 */
export function uniqueIds(apps: AppEntry[]): AppEntry[] {
  const seen = new Set<string>();
  return apps.map(app => {
    let id = app.id;
    for (let n = 2; seen.has(id); n++) id = `${app.id}_${n}`;
    seen.add(id);
    return id === app.id ? app : { ...app, id };
  });
}

export interface MergeOptions {
  /** The incoming scopes are complete (Chrome's management API), so an empty
   *  list really means "no permissions" rather than "the list page didn't say". */
  scopesAuthoritative?: boolean;
  /** Stored apps to keep even though the sync did not list them — those from
   *  a list the sync could not read (it says nothing about them either way). */
  keep?: (app: AppEntry) => boolean;
}

/**
 * Merge a freshly synced entry over the stored one. The list page is the source
 * of truth for what exists (name, icon, status), but everything the user typed
 * or that detail-page enrichment collected must survive, because list pages
 * never carry it.
 */
export function mergeApp(prev: AppEntry, app: AppEntry, opts: MergeOptions = {}): AppEntry {
  const keepPrevScopes =
    !opts.scopesAuthoritative && !(app.scopes && app.scopes.length) && !!(prev.scopes && prev.scopes.length);
  return {
    ...app,
    notes: prev.notes ?? app.notes,
    tags: prev.tags?.length ? prev.tags : app.tags,
    scopes: keepPrevScopes ? prev.scopes : app.scopes,
    riskOverride: !!prev.riskOverride,
    riskLevel: prev.riskOverride || keepPrevScopes ? prev.riskLevel : app.riskLevel,
    authorizedDate: app.authorizedDate ?? prev.authorizedDate ?? null,
    lastUsed: app.lastUsed ?? prev.lastUsed ?? null,
    accountEmail: app.accountEmail ?? prev.accountEmail ?? null,
    description: app.description ?? prev.description ?? null,
    enrichedAt: prev.enrichedAt ?? app.enrichedAt,
    firstSeen: prev.firstSeen ?? app.firstSeen,
  };
}

/** Insert or update by id, leaving every other stored app alone. */
export function upsertApps(existing: AppEntry[], incoming: AppEntry[]): AppEntry[] {
  const map = new Map(existing.map(a => [a.id, a]));
  for (const app of incoming) {
    const prev = map.get(app.id);
    map.set(app.id, prev ? mergeApp(prev, app) : app);
  }
  return Array.from(map.values());
}

/**
 * Apply one sync result for (platform, account) to the stored list.
 *
 * - Apps in `incoming` are merged over their stored versions (see mergeApp).
 * - Stored apps of the same scope that the page no longer lists are dropped,
 *   except entries already marked "revoked" (kept as history) — and except when
 *   the page returned suspiciously few apps, in which case nothing is dropped
 *   (a half-rendered page must not wipe a good earlier sync).
 * - Apps of other platforms/accounts are returned untouched. Callers must pass
 *   the *current* stored list (read inside the storage lock), not a snapshot
 *   taken before the scrape started.
 */
export function mergeSync(
  existing: AppEntry[],
  incoming: AppEntry[],
  platform: string,
  acctKey = "",
  opts: MergeOptions = {},
): AppEntry[] {
  incoming = uniqueIds(incoming);
  const inScope = (a: AppEntry) => a.platform === platform && accountKey(a) === acctKey;
  const scoped = existing.filter(inScope);
  const others = existing.filter(a => !inScope(a));
  const prevById = new Map(scoped.map(a => [a.id, a]));
  const incomingIds = new Set(incoming.map(a => a.id));

  const liveBefore = scoped.filter(a => a.status !== "revoked").length;
  const suspiciouslyFew = liveBefore > 10 && incoming.length < liveBefore * 0.5;

  const merged = incoming.map(app => {
    const prev = prevById.get(app.id);
    return prev ? mergeApp(prev, app, opts) : app;
  });
  const kept = scoped.filter(a => !incomingIds.has(a.id) && (a.status === "revoked" || suspiciouslyFew || !!opts.keep?.(a)));
  return [...others, ...merged, ...kept];
}

/** Drop a platform's apps that belong to accounts which are no longer configured. */
export function pruneAccounts(existing: AppEntry[], platform: string, keepKeys: string[]): AppEntry[] {
  const keep = new Set(keepKeys);
  return existing.filter(a => a.platform !== platform || keep.has(accountKey(a)));
}

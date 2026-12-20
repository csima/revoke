// Revoke background service worker.
//
// Orchestration only: message routing, sync, enrichment, revoke. Everything
// that runs inside a platform page lives in src/page/*, pure merge logic in
// src/lib/merge.ts, and all storage writes go through src/lib/store.ts.

import type {
  AppEntry, SyncResult, DebugLog, DebugStep, Settings, AccountConfig,
  PageApp, PageListResult, RevokeResult,
} from "./lib/types";
import { inferRisk, normalizeScopes, riskFromScopes } from "./lib/risk";
import { aiNavigate, aiExtract } from "./lib/ai-navigator";
import { buildBugReportPayload, buildDebugSummary } from "./lib/bug-report";
import { mutate, read, withLock } from "./lib/store";
import { accountKey, appId, mergeSync, pruneAccounts, slugify } from "./lib/merge";
import { scrapeScopes, scrapeAuthDate } from "./page/detail";
import { googlePage } from "./page/google";
import { githubPage, type GithubKind } from "./page/github";
import { linkedinPage } from "./page/linkedin";
import { facebookPage } from "./page/facebook";
import { microsoftPage } from "./page/microsoft";
import { xPage } from "./page/x";
import { discordPage } from "./page/discord";

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// Reject if `p` has not settled within `ms`. An MV3 worker cannot cancel the
// underlying chrome operation, but rejecting lets callers clean up and move on.
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      v => { clearTimeout(t); resolve(v); },
      e => { clearTimeout(t); reject(e); },
    );
  });
}

// Run a page function (src/page/*) in a tab's MAIN world so it sees the real DOM.
function execIn<T = any>(tabId: number, func: (...a: any[]) => any, args: any[] = []): Promise<T> {
  return chrome.scripting
    // `undefined` is not serializable as an injected argument; pages treat null the same.
    .executeScript({ target: { tabId }, func, args: args.map(a => (a === undefined ? null : a)), world: "MAIN", injectImmediately: true } as any)
    .then(r => r[0]?.result as T);
}

// ── Debug logger ──────────────────────────────────────────────────────────────
// Stored under 'debugLogs' (newest first, last 20) and shown in the debug log (Settings).
async function saveDebugLog(log: DebugLog) {
  await mutate<DebugLog[]>("debugLogs", [], logs => {
    logs.unshift(log);
    if (logs.length > 20) logs.length = 20;
  });
  console.log(
    `[Revoke Debug] ${log.platform} @ ${log.timestamp} mode=${log.mode} tier=${log.tier ?? "-"} ` +
    `apps=${log.buildResult} error=${log.finalError ?? "-"}`,
  );
}

// Open side panel on action click
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ tabId: tab.id! });
});

// ── Message router ────────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case "SYNC_PLATFORM":   sendResponse(await syncPlatform(msg.platform)); break;
        case "SYNC_ALL":        sendResponse(await syncAll()); break;
        case "REVOKE_APP":      sendResponse(await revokeApp(msg.app as AppEntry)); break;
        case "MARK_CHROME_REVOKED": sendResponse(await markChromeRevoked(msg.app as AppEntry)); break;
        case "ENRICH_APP":      sendResponse(await enrichAppScopes(msg.app as AppEntry)); break;
        case "GET_APPS":        sendResponse(await getApps()); break;
        case "UPDATE_APP":      sendResponse(await updateApp(msg.app as AppEntry)); break;
        case "DELETE_APP":      sendResponse(await deleteApp(msg.id as string)); break;
        case "GET_AUDIT_LOG":   sendResponse(await read<any[]>("auditLog", [])); break;
        case "CLEAR_PLATFORM":  sendResponse(await clearPlatform(msg.platform)); break;
        case "RESET_DATA":      sendResponse(await resetData()); break;
        case "GET_SETTINGS":    sendResponse(await getSettings()); break;
        case "SAVE_SETTINGS":   {
          // Patch semantics: fields not present in the message are kept, so
          // saving the AI section can never drop configured accounts.
          await mutate<Settings>("settings", {}, cur => ({ ...cur, ...(msg.settings || {}) }));
          sendResponse({ ok: true });
          break;
        }
        case "GET_NAV_STATUS":  sendResponse(await read<any>("navStatus", null)); break;
        case "GET_DEBUG_LOGS":  sendResponse(await read<any[]>("debugLogs", [])); break;
        case "CLEAR_DEBUG_LOGS": {
          await mutate<any[]>("debugLogs", [], () => []);
          sendResponse({ ok: true });
          break;
        }
        case "GET_NAV_LOG":     sendResponse(await read<any[]>("navLog", [])); break;
        case "CLEAR_NAV_LOG": {
          await mutate<any[]>("navLog", [], () => []);
          sendResponse({ ok: true });
          break;
        }
        case "GET_BUG_REPORT_CONTEXT": {
          const [syncLog, navLog, auditLog, apps, settings] = await Promise.all([
            read<any[]>("debugLogs", []), read<any[]>("navLog", []), read<any[]>("auditLog", []),
            getApps(), getSettings(),
          ]);
          sendResponse(buildBugReportPayload({
            syncLog,
            navLog,
            apps: apps.map(a => ({ platform: a.platform, status: a.status, notes: a.notes, name: a.name })),
            settings: settings as Record<string, unknown>,
            auditLog,
            summary: buildDebugSummary(syncLog),
          }));
          break;
        }
        default:                sendResponse({ error: "Unknown message type" });
      }
    } catch (e: any) {
      sendResponse({ error: e?.message || String(e) });
    }
  })();
  return true;
});

// ── Storage ───────────────────────────────────────────────────────────────────
// Every write to `apps` goes through mutate(): it re-reads the current list
// inside a per-key lock, so sync, enrichment, revoke and UI edits can overlap
// without one clobbering another.
function getApps(): Promise<AppEntry[]> {
  return read<AppEntry[]>("apps", []);
}
function mutateApps(fn: (apps: AppEntry[]) => AppEntry[] | void): Promise<AppEntry[]> {
  return mutate<AppEntry[]>("apps", [], fn);
}
async function updateApp(updated: AppEntry): Promise<AppEntry> {
  let stored: AppEntry = updated;
  // A risk level the user sets, or hands back to the automatic rating, is a
  // decision worth finding again later, so it goes in the activity log.
  let riskChange: string | null = null;
  await mutateApps(apps => {
    const idx = apps.findIndex(a => a.id === updated.id);
    if (idx < 0) return;
    const before = apps[idx];
    const next = { ...before, ...updated };
    // Clearing a manual risk level returns the app to its automatic rating.
    if (updated.riskOverride === false) {
      next.riskLevel = next.platform === "chrome" ? inferRisk(next.scopes || []) : riskFromScopes(next.scopes);
      if (before.riskOverride) riskChange = "Risk level back to the automatic rating";
    } else if (updated.riskOverride === true && (!before.riskOverride || before.riskLevel !== next.riskLevel)) {
      riskChange = `Marked as ${next.riskLevel} risk`;
    }
    apps[idx] = stored = next;
  });
  if (riskChange) {
    await addAuditEntry({ platform: stored.platform, action: "risk", appName: stored.name, detail: riskChange });
  }
  return stored;
}
async function deleteApp(id: string) {
  await mutateApps(apps => apps.filter(a => a.id !== id));
  return { ok: true };
}
async function clearPlatform(platform: string) {
  await mutateApps(apps => apps.filter(a => a.platform !== platform));
  return { ok: true };
}
// Bumped by resetData so in-flight background work stops writing old data back.
let dataEpoch = 0;
// Wipe all discovered/derived data but preserve user config ('settings').
async function resetData() {
  dataEpoch++;
  enrichInFlight.clear();
  const keys = ["apps", "auditLog", "debugLogs", "navLog", "navStatus", "enrichProgress"];
  // Take each key's lock so a queued write can't land after the wipe.
  await Promise.all(keys.map(k => withLock(k, () => chrome.storage.local.remove(k))));
  return { ok: true };
}
async function addAuditEntry(entry: { platform: string; action: string; appName: string; detail?: string }) {
  await mutate<any[]>("auditLog", [], log => {
    log.unshift({ ...entry, timestamp: new Date().toISOString(), id: Date.now() });
    if (log.length > 500) log.length = 500;
  });
}
async function getSettings(): Promise<Settings> {
  return (await read<Settings>("settings", {})) || {};
}

// ── Platforms ─────────────────────────────────────────────────────────────────
interface PlatformDef {
  /** The "connected apps" settings page. */
  listUrl: string;
  /** Where the Sign In button sends the user. */
  loginUrl: string;
  /** Extra wait after the tab reports "complete" before extracting. */
  settleMs: number;
  /** Page dispatcher from src/page/*; called with ("list") to extract apps. */
  page: (op: any, name?: string) => any;
}

const DISCORD_AUTHORIZED_APPS_URL = "https://discord.com/channels/@me/settings/authorized-apps";

const PLATFORMS: Record<string, PlatformDef> = {
  google: {
    listUrl: "https://myaccount.google.com/connections",
    loginUrl: "https://accounts.google.com/ServiceLogin?continue=https://myaccount.google.com/connections",
    settleMs: 2500, page: googlePage,
  },
  github: {
    listUrl: "https://github.com/settings/applications",
    loginUrl: "https://github.com/login?return_to=%2Fsettings%2Fapplications",
    settleMs: 2500, page: githubPage,
  },
  linkedin: {
    listUrl: "https://www.linkedin.com/psettings/permitted-services",
    loginUrl: "https://www.linkedin.com/login?fromSignIn=true",
    settleMs: 2500, page: linkedinPage,
  },
  facebook: {
    listUrl: "https://www.facebook.com/settings?tab=applications",
    loginUrl: "https://www.facebook.com/login/?next=%2Fsettings%3Ftab%3Dapplications",
    settleMs: 2500, page: facebookPage,
  },
  // Consumer Microsoft accounts manage app access here (not Entra myapps).
  microsoft: {
    listUrl: "https://account.live.com/consent/Manage",
    loginUrl: "https://login.live.com/login.srf?wreply=https%3A%2F%2Faccount.live.com%2Fconsent%2FManage",
    settleMs: 6000, page: microsoftPage,
  },
  x: {
    listUrl: "https://x.com/settings/connected_apps",
    loginUrl: "https://x.com/i/flow/login?redirect_after_login=%2Fsettings%2Fconnected_apps",
    settleMs: 5000, page: xPage,
  },
  discord: {
    listUrl: DISCORD_AUTHORIZED_APPS_URL,
    loginUrl: "https://discord.com/login?redirect_to=%2Fchannels%2F%40me%2Fsettings%2Fauthorized-apps",
    settleMs: 8000, page: discordPage,
  },
};
const SYNC_ORDER = ["google", "github", "linkedin", "facebook", "microsoft", "x", "discord"];

type AccountRef = { email?: string; accountIndex?: number | null; note?: string } | undefined | null;

function getSettingsUrl(platform: string, account?: AccountRef): string {
  const key = accountKey(account);
  if (platform === "google" && key) return `https://myaccount.google.com/u/${account!.accountIndex}/connections`;
  return PLATFORMS[platform]?.listUrl || "";
}
function getLoginUrl(platform: string): string {
  return PLATFORMS[platform]?.loginUrl || "";
}

// Only Google can have several accounts signed in side by side (/u/<N>/ URLs).
// Every other platform has one session per browser, so it is synced once with
// whichever account is signed in.
function accountsFor(platform: string, settings: Settings): AccountRef[] {
  if (platform !== "google") return [undefined];
  const configured = settings.accounts?.google || [];
  const byKey = new Map<string, AccountConfig>();
  for (const a of configured) if (!byKey.has(accountKey(a))) byKey.set(accountKey(a), a);
  // The default account (position 0) is always synced: adding only a second
  // account must not stop syncing the first, or prune its apps and notes.
  const extra = Array.from(byKey.values());
  return byKey.has("") ? extra : [undefined, ...extra];
}

// ── Chrome extensions (management API — no tab needed) ────────────────────────
async function syncChrome(): Promise<AppEntry[]> {
  const exts = await chrome.management.getAll();
  return exts
    .filter(e => e.type === "extension" && e.id !== chrome.runtime.id)
    .map(e => {
      const scopeLabels = normalizeScopes(e.permissions || [], e.hostPermissions || []);
      return {
        id: `chrome_${e.id}`,
        platform: "chrome" as const,
        name: e.name,
        description: e.description || null,
        iconUrl: [...(e.icons || [])].sort((a, b) => b.size - a.size)[0]?.url ?? null,
        status: e.enabled ? "active" as const : "disabled" as const,
        scopes: scopeLabels,
        riskLevel: inferRisk(scopeLabels),
        accountEmail: null,
        authorizedDate: null,
        lastUsed: null,
        firstSeen: new Date().toISOString(), // merge keeps the original on re-sync
        installType: e.installType, // "normal" | "admin" | "development" | "sideload"
        version: e.version,
        notes: null,
        tags: [],
        riskOverride: false,
        revokeUrl: `chrome://extensions/?id=${e.id}`,
        externalId: e.id,
      } as AppEntry;
    });
}

// ── Core: open a background tab, wait for it, run a page function ─────────────
// Resolves once the tab has finished loading an http(s) page. A background tab
// can momentarily show another extension's new-tab override page
// (chrome-extension://), where executeScript throws "Cannot access a
// chrome-extension:// URL of different extension" — in that case we force our
// URL and keep waiting.
function waitForTabReady(tabId: number, url: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      err ? reject(err) : resolve();
    };
    const check = async () => {
      try {
        const t = await chrome.tabs.get(tabId);
        if (done) return;
        if (t.status !== "complete") {
          // SPA pages can be usable while ancillary requests never finish.
          // The provider extractor still owns positive list readiness.
          if (!t.url || new URL(t.url).origin !== new URL(url).origin) return;
          const interactive = await execIn<boolean>(tabId, () => document.readyState !== 'loading').catch(() => false);
          if (!interactive) return;
        }
        const current = t.url || t.pendingUrl || "";
        if (!/^https?:/i.test(current)) { await chrome.tabs.update(tabId, { url }); return; }
        finish();
      } catch {
        finish(new Error(`Tab closed before ${url} loaded`));
      }
    };
    const onUpdated = (id: number, info: chrome.tabs.TabChangeInfo) => {
      if (id === tabId && info.status === "complete") void check();
    };
    const timer = setTimeout(() => finish(new Error(`Timed out loading ${url}`)), timeoutMs);
    const poll = setInterval(() => void check(), 500);
    chrome.tabs.onUpdated.addListener(onUpdated);
    void check();
  });
}

async function openTabAndRun<T>(
  url: string,
  func: (...a: any[]) => any,
  args: any[] = [],
  extraWaitMs = 2000,
  timeoutMs = 30000,
): Promise<T> {
  const tab = await chrome.tabs.create({ url, active: func === facebookPage });
  const tabId = tab.id;
  if (!tabId) throw new Error("No tab ID");
  try {
    return await withTimeout((async () => {
      await waitForTabReady(tabId, url, timeoutMs);
      await sleep(extraWaitMs);
      if (func === facebookPage) {
        // The user-started scan owns this new visible tab. Activate its window
        // once at startup; pagination still aborts if focus changes afterwards.
        await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.tabs.update(tabId, { active: true });
        await expandFacebookList(tabId);
      }
      return execIn<T>(tabId, func, args);
    })(), timeoutMs, `Timed out loading ${url}`);
  } finally {
    if (func === facebookPage) await releaseDebugger(tabId);
    // Always close the tab — including on timeout, which used to leak it.
    chrome.tabs.remove(tabId).catch(() => {});
  }
}

// ── Data-first extraction ─────────────────────────────────────────────────────
// Deterministic DOM extractors run on the real page with no AI. This is the
// primary path: fast, free, and exactly what a human sees. AI vision is only a
// fallback when this can't read the page or returns suspiciously few results.

function pageAppToEntry(platform: string, a: PageApp, account: AccountRef, accountEmail: string | null): AppEntry {
  const key = accountKey(account);
  const kindPrefix =
    a.kind === "github-app-installation" ? "app" :
    a.kind === "github-app-authorization" ? "ghauth" : "";
  // Most list pages don't expose scopes (Google/Microsoft are enriched later);
  // GitHub's extractor reads them from each app's own page.
  const scopes: string[] = a.scopes || [];
  const entry: AppEntry = {
    id: a.externalId ? `${appId(platform, a.name, key, kindPrefix)}_${encodeURIComponent(a.externalId)}` : appId(platform, a.name, key, kindPrefix),   // stable id => re-syncs update in place
    platform: platform as AppEntry["platform"],
    name: a.name,
    description:
      a.kind === "github-app-installation" ? "Installed GitHub App" :
      a.kind === "github-app-authorization" ? "Authorized GitHub App" :
      a.kind === "oauth" ? "OAuth app" : null,
    iconUrl: a.iconUrl ?? null,
    status: "active",
    scopes,
    riskLevel: riskFromScopes(scopes),
    accountEmail,
    authorizedDate: a.authorizedDate ?? null,
    lastUsed: a.lastUsedRaw ?? null,
    firstSeen: new Date().toISOString(),
    notes: null,
    tags: [],
    riskOverride: false,
    revokeUrl: a.href ?? getSettingsUrl(platform, account),
    externalId: a.externalId || slugify(a.name),
  };
  if (key) entry.accountIndex = account!.accountIndex;
  if (a.kind) entry.kind = a.kind;
  return entry;
}

// Open the settings page directly and extract deterministically — no AI.
// Returns apps on success, {needsLogin} when blocked, or null to defer to AI.
async function tryDataFirst(
  platform: string,
  account: AccountRef,
  dbg: DebugLog,
): Promise<{ apps: AppEntry[]; confirmedEmpty?: boolean; unreadKinds?: string[]; notice?: string; noticeUrl?: string } | { needsLogin: true } | null> {
  const def = PLATFORMS[platform];
  if (!def) return null;
  const url = getSettingsUrl(platform, account);
  dbg.settingsUrl = url;
  let raw: PageListResult | null;
  try {
    // Facebook may require dozens of explicit pagination clicks. Its bounded
    // expansion still rejects incomplete/stalled lists instead of saving them.
    raw = await openTabAndRun<PageListResult>(url, def.page, ["list"], def.settleMs, platform === "facebook" ? 600000 : 90000);
  } catch (e: any) {
    dbg.fallbackReason = `data-first tab error: ${e?.message || String(e)}`;
    return null;
  }
  if (raw) {
    dbg.needsLogin = !!raw.needsLogin;
    dbg.pageTotal = raw.pageTotal ?? null;
    dbg.appsFound = raw.apps?.length ?? 0;
    dbg.scraperRaw = {
      source: "dom",
      needsLogin: !!raw.needsLogin,
      pageTotal: raw.pageTotal ?? null,
      appsFound: raw.apps?.length ?? 0,
      appNames: (raw.apps || []).map(a => a.name),
    };
  }
  if (!raw) { dbg.fallbackReason = "data-first returned nothing"; return null; }
  if (raw.needsLogin) return { needsLogin: true };        // login wall → prompt user
  if (raw.error || raw.ready === false) { dbg.fallbackReason = raw.error || "list not ready"; return null; }
  if (!raw.apps) { dbg.fallbackReason = "data-first returned no app list"; return null; }
  // An advertised total must match exactly; never accept a partial list.
  const expected = raw.pageTotal || 0;
  if (expected && raw.apps.length !== expected) {
    dbg.fallbackReason = `data-first found ${raw.apps.length} of ${expected} advertised — incomplete scan`;
    return null;
  }
  // LinkedIn renders an explicit empty-state statement. Require it on two
  // independently loaded pages before retiring stale entries from a failed
  // post-removal verification. Never infer emptiness from missing rows alone.
  let confirmedEmpty = false;
  if (platform === "linkedin" && raw.ready === true && raw.pageTotal === 0 && raw.apps.length === 0) {
    const again = await openTabAndRun<PageListResult>(url, def.page, ["list"], def.settleMs, 90000);
    if (again.needsLogin) return { needsLogin: true };
    if (!again.ready || again.error || again.pageTotal !== 0 || again.apps.length !== 0) {
      dbg.fallbackReason = "LinkedIn empty list was not confirmed by an independent load";
      return null;
    }
    confirmedEmpty = true;
  }
  // An empty result is a legitimate "no connected apps", not a failure.
  const accountEmail = raw.accountEmail ?? account?.email ?? null;
  if (raw.unreadKinds?.length) dbg.scraperRaw.unreadKinds = raw.unreadKinds;
  return {
    apps: raw.apps.map(a => pageAppToEntry(platform, a, account, accountEmail)), confirmedEmpty,
    unreadKinds: raw.unreadKinds, notice: raw.notice, noticeUrl: raw.noticeUrl,
  };
}

// ── Sync ──────────────────────────────────────────────────────────────────────
// One platform, one account.
async function syncOne(platform: string, account?: AccountRef): Promise<SyncResult> {
  let incoming: AppEntry[] = [];
  let confirmedEmpty = false;
  let error: string | undefined;
  // Lists the page could not read (GitHub: one behind "Confirm access"); what
  // is stored from them is neither updated nor dropped by this sync.
  let unreadKinds: string[] = [];
  let notice: string | undefined, noticeUrl: string | undefined;
  const startedAt = Date.now();
  const acctKey = platform === "chrome" ? "" : accountKey(account);

  const dbg: DebugLog = {
    platform,
    timestamp: new Date().toISOString(),
    mode: platform === "chrome" ? "chrome" : "dom",
    steps: [],
    scraperInput: null,
    scraperRaw: null,
    scraperError: null,
    buildResult: 0,
    finalError: null,
  };

  try {
    if (platform === "chrome") {
      incoming = await syncChrome();
      dbg.tier = "chrome";
      dbg.buildResult = incoming.length;
    } else if (!PLATFORMS[platform]) {
      throw new Error(`Unknown platform: ${platform}`);
    } else {
      const settings = await getSettings();
      const dataFirst = await tryDataFirst(platform, account, dbg);
      if (dataFirst && "apps" in dataFirst) {
        incoming = dataFirst.apps;
        confirmedEmpty = dataFirst.confirmedEmpty === true;
        unreadKinds = dataFirst.unreadKinds || [];
        notice = dataFirst.notice; noticeUrl = dataFirst.noticeUrl;
        dbg.mode = "dom";
        dbg.tier = "data-first";
        dbg.buildResult = incoming.length;
      } else if (dataFirst && "needsLogin" in dataFirst) {
        // Login wall. The AI navigator can't log in either (it has no
        // credentials), so prompt the user to sign in rather than flailing.
        dbg.tier = "data-first";
        dbg.fallbackReason = "login wall — prompting user to sign in";
        dbg.durationMs = Date.now() - startedAt;
        dbg.result = { synced: 0, needsLogin: true };
        await saveDebugLog(dbg);
        return { platform, synced: 0, needsLogin: true, loginUrl: getLoginUrl(platform), debug: dbg };
      } else {
        if (!dbg.fallbackReason) dbg.fallbackReason = "data-first unavailable for this platform";
        // These deterministic flows fail closed: partial/ambiguous pages must
        // never be sent to a vision fallback or merged as an empty account.
        if (["google", "github", "linkedin", "facebook", "x"].includes(platform)) throw new Error(`Could not read the ${platform} page (${dbg.fallbackReason}). Open its settings page to check sign-in or reauthentication, then retry.`);
        const useAI = settings.aiEnabled !== false && !!settings.geminiApiKey;
        if (!useAI) {
          // No deterministic result and no AI to fall back to: report it
          // honestly instead of guessing with a second, weaker scraper.
          dbg.tier = "data-first";
          throw new Error(`Could not read the ${platform} page (${dbg.fallbackReason}). Retry, or enable AI navigation in Settings.`);
        }
        dbg.tier = "ai";
        dbg.mode = "ai";
        const model = settings.geminiModel || "gemini-3.5-flash";

        const navResult = await aiNavigate(
          platform,
          settings.geminiApiKey!,
          model,
          (step, action) => {
            const stepEntry: DebugStep = { n: step, type: action.type, thinking: action.thinking || "", url: "" };
            dbg.steps.push(stepEntry);
            const logEntry = {
              platform,
              phase: "navigate",
              step,
              type: action.type,
              thinking: action.thinking || "",
              selector: action.selector || null,
              url: action.url || null,
              text: action.text || null,
              scrollY: action.scrollY || null,
              pageDescription: action.pageDescription || null,
              reason: action.reason || null,
              screenshot: action._screenshot || null,  // what Gemini actually saw
              pageUrl: action._pageUrl || null,
              ts: Date.now(),
            };
            void (async () => {
              try {
                await mutate<any[]>("navLog", [], navLog => {
                  navLog.push(logEntry);
                  // Keep last 100 entries; screenshots only on the 20 most recent.
                  if (navLog.length > 100) navLog.splice(0, navLog.length - 100);
                  navLog.slice(0, -20).forEach((e: any) => { delete e.screenshot; });
                });
                await chrome.storage.local.set({ navStatus: logEntry });
              } catch {}
            })();
          },
          20,    // maxSteps
          true,  // keepTab
          account || undefined,
        );

        navResult.steps.forEach((s, i) => {
          if (dbg.steps[i]) dbg.steps[i].url = s.screenshot ? "(screenshot captured)" : "";
        });

        if (!navResult.success) {
          const reason = navResult.error || "";
          dbg.finalError = `navResult failed: ${reason}`;
          dbg.durationMs = Date.now() - startedAt;
          await saveDebugLog(dbg);
          if (/requires_human|captcha|sms|hardware_key|phone_call/i.test(reason)) {
            return { platform, synced: 0, needsLogin: true, loginUrl: getLoginUrl(platform), debug: dbg };
          }
          return { platform, synced: 0, error: navResult.error, debug: dbg };
        }

        // ── AI extraction: Gemini reads the confirmed page from screenshots ──
        const confirmedTabId = navResult.tabId!;
        try {
          const probe = await execIn<any>(confirmedTabId, () => ({
            url: window.location.href, title: document.title, readyState: document.readyState,
          }));
          dbg.scraperInput = probe;
          if (probe?.readyState !== "complete") await sleep(2000);
        } catch {}

        try {
          const extraction = await aiExtract(confirmedTabId, settings.geminiApiKey!, model);
          dbg.scraperRaw = { apps: extraction.apps, passes: extraction.passes, accountEmail: extraction.accountEmail };
          void mutate<any[]>("navLog", [], navLog => {
            navLog.push({
              platform, phase: "extract",
              passes: extraction.passes,
              appsFound: extraction.apps.length,
              appNames: extraction.apps.map(a => a.name),
              accountEmail: extraction.accountEmail,
              ts: Date.now(),
            });
          }).catch(() => {});

          const seenIds = new Set<string>();
          incoming = [];
          for (const a of extraction.apps) {
            if (!a.name) continue;
            const id = appId(platform, a.name, acctKey); // same stable id as the data-first path
            if (seenIds.has(id)) continue;
            seenIds.add(id);
            const entry: AppEntry = {
              id,
              platform: platform as AppEntry["platform"],
              name: a.name,
              description: a.description,
              iconUrl: a.iconUrl,
              status: "active",
              scopes: a.scopes || [],
              riskLevel: riskFromScopes(a.scopes || []),
              accountEmail: extraction.accountEmail ?? account?.email ?? null,
              authorizedDate: a.authorizedDate,
              lastUsed: a.lastUsed,
              firstSeen: new Date().toISOString(),
              notes: null,
              tags: [],
              riskOverride: false,
              revokeUrl: getSettingsUrl(platform, account),
              externalId: slugify(a.name),
            };
            if (acctKey) entry.accountIndex = account!.accountIndex;
            incoming.push(entry);
          }
          dbg.buildResult = incoming.length;
        } catch (extractErr: any) {
          dbg.scraperError = extractErr.message;
          error = extractErr.message;
        } finally {
          chrome.tabs.remove(confirmedTabId).catch(() => {});
        }
      }
    }
  } catch (e: any) {
    error = e?.message || String(e);
    dbg.finalError = error ?? null;
    console.error(`[Revoke] ${platform}: sync error:`, error);
  }

  dbg.finalError = dbg.finalError ?? error ?? null;
  dbg.durationMs = Date.now() - startedAt;
  dbg.result = { synced: incoming.length, error: dbg.finalError };
  await saveDebugLog(dbg);

  if (incoming.length > 0 || confirmedEmpty) {
    // Merge against the list as it is NOW (inside the storage lock), not a
    // snapshot from before the scrape: enrichment, revokes and the user's own
    // edits may all have landed while the page was loading.
    let stored = 0;
    await mutateApps(current => {
      const next = confirmedEmpty
        ? current.filter(a => a.platform !== platform || accountKey(a) !== acctKey || a.status === "revoked")
        : mergeSync(current, incoming, platform, acctKey, {
            scopesAuthoritative: platform === "chrome",
            keep: unreadKinds.length ? a => !!a.kind && unreadKinds.includes(a.kind) : undefined,
          });
      stored = next.filter(a => a.platform === platform && accountKey(a) === acctKey && a.status !== "revoked").length;
      return next;
    });
    await addAuditEntry({
      platform, action: "sync", appName: "Sync",
      detail: `Synced ${incoming.length} apps from ${platform}${account?.email ? ` (${account.email})` : ""} (total stored: ${stored})`,
    });
  }

  // The page loaded but listed nothing, while apps from an earlier sync are
  // stored. That is far more often a page that did not render than a user who
  // removed everything, so say so instead of reporting a clean "0 apps".
  if (incoming.length === 0 && !error && !confirmedEmpty) {
    const live = (await getApps()).filter(a => a.platform === platform && accountKey(a) === acctKey && a.status !== "revoked" && !(a.kind && unreadKinds.includes(a.kind))).length;
    if (live > 0) {
      error = `No apps were found on the ${platform} page, but ${live} from an earlier sync are stored. The page may not have loaded — try again. Nothing was changed.`;
    }
  }

  return { platform, synced: incoming.length, error, notice: error ? undefined : notice, noticeUrl: error ? undefined : noticeUrl, confirmedPage: incoming.length > 0 || !error, debug: dbg };
}

// One platform, every configured account. This is what the UI calls.
async function syncPlatform(platform: string): Promise<SyncResult> {
  if (platform === "chrome") return syncOne("chrome");
  const settings = await getSettings();
  const accounts = accountsFor(platform, settings);
  const results: SyncResult[] = [];
  for (const account of accounts) results.push(await syncOne(platform, account));

  // Apps stored under an account that is no longer configured are stale —
  // drop them, but only after a fully clean pass so a failed sync never
  // removes the only data the user has.
  const clean = results.every(r => !r.error && !r.needsLogin);
  if (clean && PLATFORMS[platform]) {
    const keys = accounts.map(a => accountKey(a));
    await mutateApps(apps => pruneAccounts(apps, platform, keys));
  }

  // Fill in per-app permissions in the background (non-blocking) for platforms
  // whose list pages omit them. The UI updates live as scopes land.
  if (canEnrichScopes(platform) && results.some(r => r.synced > 0)) void enrichPlatformInBackground(platform);

  if (results.length === 1) return results[0];
  const needsLogin = results.find(r => r.needsLogin);
  const failed = results.find(r => r.error);
  return {
    platform,
    synced: results.reduce((n, r) => n + (r.synced || 0), 0),
    needsLogin: needsLogin ? true : undefined,
    loginUrl: needsLogin?.loginUrl,
    error: needsLogin ? undefined : failed?.error,
    notice: results.find(r => r.notice)?.notice,
    noticeUrl: results.find(r => r.notice)?.noticeUrl,
    confirmedPage: results.some(r => r.confirmedPage),
    debug: results[results.length - 1].debug,
  };
}

async function syncAll(): Promise<SyncResult[]> {
  await mutate<any[]>("navLog", [], () => []);
  const results: SyncResult[] = [await syncPlatform("chrome")];
  for (const platform of SYNC_ORDER) results.push(await syncPlatform(platform));
  return results;
}

// ── Permission enrichment (Google, Microsoft) ─────────────────────────────────
// List pages only show app name + icon; the actual permissions live on each
// app's detail page. We collect them after sync (background pass) and on demand
// when the user opens an app, then recompute its risk.

type DetailMeta = { scopes: string[]; authorizedDate: string | null };

// { app name -> absolute detail-page URL } from a platform's list page.
async function collectDetailHrefs(platform: string, tabId: number, listUrl: string): Promise<Record<string, string>> {
  // Do not reload a newly opened X list while its first document is still
  // rendering: that destroys the in-flight extraction context.
  if (platform !== "x" || (await chrome.tabs.get(tabId)).url !== listUrl) {
    await chrome.tabs.update(tabId, { url: listUrl });
  }
  if (platform === "google") {
    await sleep(4500);
    return (await execIn<Record<string, string>>(tabId, googlePage, ["hrefs"])) || {};
  }
  if (platform === "x") {
    await waitForTabReady(tabId, listUrl, 20000);
    // Navigation can invalidate an injected read. Retry only that read;
    // no page action or revocation is repeated.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const list = await execIn<PageListResult>(tabId, xPage, ["list"]);
        return list?.ready ? (await execIn<Record<string, string>>(tabId, xPage, ["hrefs"])) || {} : {};
      } catch (error) {
        if (attempt === 2) throw error;
        await waitForTabReady(tabId, listUrl, 20000);
      }
    }
    return {};
  }
  if (platform === "microsoft") {
    await sleep(4000);
    for (let i = 0; i < 20; i++) {
      const st = await execIn<{ rows: number }>(tabId, microsoftPage, ["count"]).catch(() => null);
      if (st && st.rows > 0) break;
      await sleep(1000);
    }
    return (await execIn<Record<string, string>>(tabId, microsoftPage, ["hrefs"])) || {};
  }
  return {};
}

// Navigate to one app's detail page and scrape its permissions + authorized date.
async function scrapeDetailMeta(platform: string, tabId: number, href: string, listUrl: string, appName?: string): Promise<DetailMeta> {
  const detailUrl = new URL(href, listUrl).href;
  if (platform === "google") {
    // Bounce through about:blank to force a fresh document load so the lazy
    // "has some access" card hydrates (an in-SPA soft nav leaves it empty).
    await chrome.tabs.update(tabId, { url: "about:blank" });
    await sleep(400);
    await chrome.tabs.update(tabId, { url: detailUrl });
    await sleep(5000);
    let best: string[] = [];
    let stable = 0;
    for (let i = 0; i < 8; i++) {
      const s = (await execIn<string[]>(tabId, scrapeScopes)) || [];
      if (s.length > best.length) { best = s; stable = 0; }
      else if (best.length > 0 && ++stable >= 3) break;
      await sleep(1500);
    }
    // The "Linked on" date — and the complete (non-collapsed) scope list — live
    // on the "See details" sub-page, reached by a real click on Google's
    // obfuscated control (synthetic clicks are ignored).
    let authorizedDate = await execIn<string | null>(tabId, scrapeAuthDate);
    if (!authorizedDate || best.length === 0) {
      const details = await googleSeeDetails(tabId);
      authorizedDate = authorizedDate || details.date;
      // Prefer the fuller list from the details page (overview collapses extras
      // behind "+N more").
      if (details.scopes.length > best.length) best = details.scopes;
    }
    return { scopes: best, authorizedDate: authorizedDate || null };
  }
  if (platform === "x") {
    await chrome.tabs.update(tabId, { url: detailUrl });
    await waitForTabReady(tabId, detailUrl, 20000);
    for (let i = 0; i < 30; i++) {
      const meta = await execIn<DetailMeta | null>(tabId, xPage, ["detail", appName]).catch(() => null);
      if (meta?.scopes.length) return meta;
      await sleep(400);
    }
    return { scopes: [], authorizedDate: null };
  }
  if (platform === "microsoft") {
    await chrome.tabs.update(tabId, { url: detailUrl });
    await sleep(4000);
    return { scopes: (await execIn<string[]>(tabId, scrapeScopes)) || [], authorizedDate: null };
  }
  return { scopes: [], authorizedDate: null };
}

// Real-click Google's "See details" control via CDP, then scrape the sub-page.
// The caller owns the debugger session (attached once per enrichment tab).
async function googleSeeDetails(tabId: number): Promise<{ date: string | null; scopes: string[] }> {
  const box = await execIn<{ x: number; y: number } | null>(tabId, googlePage, ["seeDetailsBox"]);
  if (!box) return { date: null, scopes: [] };
  try {
    await ensureDebuggerAttached(tabId);
    await cdpClick(tabId, box.x, box.y);
    await sleep(3500);
    const date = (await execIn<string | null>(tabId, scrapeAuthDate)) || null;
    const scopes = (await execIn<string[]>(tabId, scrapeScopes)) || [];
    return { date, scopes };
  } catch {
    return { date: null, scopes: [] };
  }
}

const ENRICHABLE = new Set(["google", "microsoft", "x"]);
function canEnrichScopes(platform: string): boolean {
  return ENRICHABLE.has(platform);
}

type EnrichResponse = { scopes: string[]; riskLevel: string; authorizedDate: string | null; enriched: boolean; error?: string };

// On demand, for one app (the app detail screen calls this).
async function enrichAppScopes(given: AppEntry): Promise<EnrichResponse> {
  const app = (await getApps()).find(a => a.id === given.id) || given;
  const unchanged = (error?: string): EnrichResponse =>
    ({ scopes: app.scopes || [], riskLevel: app.riskLevel, authorizedDate: app.authorizedDate || null, enriched: false, error });
  if (!canEnrichScopes(app.platform)) return unchanged();
  let tabId: number | undefined;
  try {
    const listUrl = getSettingsUrl(app.platform, app);
    const tab = await chrome.tabs.create({ url: listUrl, active: false });
    tabId = tab.id;
    if (!tabId) return unchanged();
    await sleep(1500);
    if (app.platform === "google") await ensureDebuggerAttached(tabId);
    const hrefs = await collectDetailHrefs(app.platform, tabId, listUrl);
    const href = hrefs[app.revokeUrl || ""] || hrefs[app.name];
    if (!href) return unchanged();
    const meta = await withTimeout(
      scrapeDetailMeta(app.platform, tabId, href, listUrl, app.name),
      ENRICH_APP_TIMEOUT_MS, `enrich timeout: ${app.platform} ${app.name}`,
    );
    if (meta.scopes.length === 0 && !meta.authorizedDate) return unchanged();
    let saved: AppEntry | undefined;
    await mutateApps(apps => {
      const e = apps.find(a => a.id === app.id);
      if (!e) return;
      if (meta.scopes.length) {
        e.scopes = meta.scopes;
        if (!e.riskOverride) e.riskLevel = inferRisk(meta.scopes);
      }
      if (meta.authorizedDate) e.authorizedDate = meta.authorizedDate;
      e.enrichedAt = new Date().toISOString();
      saved = e;
    });
    const cur = saved || app;
    return { scopes: cur.scopes || [], riskLevel: cur.riskLevel, authorizedDate: cur.authorizedDate || null, enriched: true };
  } catch (e: any) {
    return unchanged(e?.message || String(e));
  } finally {
    if (tabId != null) {
      await releaseDebugger(tabId);
      chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

// Per-app enrichment budget. A full Google detail scrape (load + "See details"
// CDP click) normally finishes in ~10-20s; 60s bounds a wedged CDP or
// executeScript call that would otherwise freeze the whole background pass.
const ENRICH_APP_TIMEOUT_MS = 60_000;

const enrichInFlight = new Set<string>();
// Publish progress so the UI can show a "collecting permissions" indicator.
// Keyed by platform; the storage key disappears when nothing is in progress.
function setEnrichProgress(platform: string, p: { done: number; total: number } | null): Promise<void> {
  return withLock("enrichProgress", async () => {
    const { enrichProgress = {} } = await chrome.storage.local.get({ enrichProgress: {} });
    if (p) enrichProgress[platform] = p; else delete enrichProgress[platform];
    if (Object.keys(enrichProgress).length) await chrome.storage.local.set({ enrichProgress });
    else await chrome.storage.local.remove("enrichProgress");
  });
}

// Progressive, non-blocking enrichment after a sync: walk each not-yet-enriched
// app's detail page in a single reused background tab and fill in scopes/risk,
// saving incrementally so the UI updates live. Apps already marked `enrichedAt`
// are skipped, so it resumes where it left off and re-syncs stay cheap.
async function enrichPlatformInBackground(platform: string): Promise<void> {
  if (!canEnrichScopes(platform) || enrichInFlight.has(platform)) return;
  enrichInFlight.add(platform);
  const epoch = dataEpoch;
  let tabId: number | undefined;
  const pending = async () => (await getApps()).filter(a =>
    a.platform === platform && a.status !== "revoked" && !a.enrichedAt,
  );
  try {
    // Apps can arrive while a pass is running (another account, a re-sync), so
    // keep going until nothing is left. Every app a pass looks at gets
    // `enrichedAt`, so this always terminates; the cap is a backstop.
    for (let pass = 0; pass < 10; pass++) {
      const todo = await pending();
      if (todo.length === 0 || epoch !== dataEpoch) break;
      await setEnrichProgress(platform, { done: 0, total: todo.length });
      if (tabId == null) {
        const tab = await chrome.tabs.create({ url: getSettingsUrl(platform, todo[0]), active: false });
        tabId = tab.id;
        if (!tabId) return;
        await sleep(1500);
        if (platform === "google") await ensureDebuggerAttached(tabId);
      }

      // One group per account: detail links come from that account's own list page.
      const groups = new Map<string, AppEntry[]>();
      for (const a of todo) {
        const k = accountKey(a);
        groups.set(k, [...(groups.get(k) || []), a]);
      }
      let done = 0;
      for (const apps of groups.values()) {
        const listUrl = getSettingsUrl(platform, apps[0]);
        const hrefs = await collectDetailHrefs(platform, tabId, listUrl);
        for (const app of apps) {
          if (epoch !== dataEpoch) return; // data was reset mid-pass
          let meta: DetailMeta = { scopes: [], authorizedDate: null };
          const href = hrefs[app.revokeUrl || ""] || hrefs[app.name];
          if (href) {
            try {
              meta = await withTimeout(
                scrapeDetailMeta(platform, tabId, href, listUrl, app.name),
                ENRICH_APP_TIMEOUT_MS, `enrich timeout: ${platform} ${app.name}`,
              );
            } catch (e: any) {
              // Timed out or threw — leave scopes empty; the app is still marked
              // enriched below so the loop advances and we don't retry forever.
              console.warn(`[Revoke] enrich skip ${platform} "${app.name}":`, e?.message);
            }
          }
          if (epoch !== dataEpoch) return;
          await mutateApps(cur => {
            const e = cur.find(a => a.id === app.id);
            if (!e) return;
            if (meta.scopes.length && !(e.scopes && e.scopes.length)) {
              e.scopes = meta.scopes;
              if (!e.riskOverride) e.riskLevel = inferRisk(meta.scopes);
            }
            if (meta.authorizedDate && !e.authorizedDate) e.authorizedDate = meta.authorizedDate;
            e.enrichedAt = new Date().toISOString();
          });
          await setEnrichProgress(platform, { done: ++done, total: todo.length });
        }
      }
    }
  } catch (e: any) {
    console.warn(`[Revoke] background enrich ${platform} failed:`, e?.message);
  } finally {
    if (tabId != null) {
      await releaseDebugger(tabId);
      chrome.tabs.remove(tabId).catch(() => {});
    }
    enrichInFlight.delete(platform);
    if (epoch === dataEpoch) await setEnrichProgress(platform, null);
  }
}

// MV3 terminates the service worker on idle/hard-cap timeouts, so a long
// enrichment pass is usually cut off partway — leaving `enrichProgress` frozen
// with nothing to resume it. On every worker spawn, browser start, and
// extension update, re-launch any platform that still shows pending progress.
// enrichPlatformInBackground is idempotent (skips apps already `enrichedAt`).
async function resumePendingEnrichment(): Promise<void> {
  let enrichProgress: Record<string, unknown> = {};
  try {
    ({ enrichProgress = {} } = await chrome.storage.local.get({ enrichProgress: {} }));
  } catch { return; }
  for (const platform of Object.keys(enrichProgress)) {
    if (canEnrichScopes(platform)) void enrichPlatformInBackground(platform);
    else await setEnrichProgress(platform, null); // drop progress for an unknown platform
  }
}

chrome.runtime.onStartup.addListener(() => { void resumePendingEnrichment(); });
chrome.runtime.onInstalled.addListener(() => { void resumePendingEnrichment(); });
// Cold worker spawn mid-session (the common recovery path).
void resumePendingEnrichment();

// ── Real input via CDP (for UIs that ignore synthetic clicks) ─────────────────
// One debugger session per tab, so Chrome does not flash "started debugging
// this browser" on every app during multi-app enrichment.
const debuggerHeldTabs = new Set<number>();

async function ensureDebuggerAttached(tabId: number): Promise<void> {
  if (debuggerHeldTabs.has(tabId)) return;
  await new Promise<void>((resolve, reject) => {
    chrome.debugger.attach({ tabId }, "1.3", () => {
      const err = chrome.runtime.lastError;
      if (err && !/already attached/i.test(err.message || "")) {
        reject(new Error(err.message));
        return;
      }
      debuggerHeldTabs.add(tabId);
      resolve();
    });
  });
}

async function releaseDebugger(tabId: number): Promise<void> {
  if (!debuggerHeldTabs.has(tabId)) return;
  debuggerHeldTabs.delete(tabId);
  await new Promise<void>(r => chrome.debugger.detach({ tabId }, () => { void chrome.runtime.lastError; r(); }));
}

function dbgSend(tabId: number, method: string, params: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (res) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(res);
    });
  });
}
async function cdpClick(tabId: number, x: number, y: number): Promise<void> {
  await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 0 });
  await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await sleep(60);
  await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
}

// ── Revocation ────────────────────────────────────────────────────────────────
// Deterministic, per-platform DOM flows. Rules every revoker follows:
//   • the target row is matched by EXACT app name (the same name derivation the
//     extractor used) — never by substring;
//   • confirm buttons are only clicked inside a confirmation dialog;
//   • a login wall is an error, never "already absent";
//   • success is only reported after re-reading the list and seeing the app gone.

type PageState = { needsLogin: boolean; rows: number; present?: boolean; ready?: boolean; ambiguous?: boolean; targetHref?: string; loadedRows?: number };
const UNREAD: PageState = { needsLogin: false, rows: 0, present: false, ready: false };

/** The tab finished loading and is on the app-list page it was sent to. */
async function onListPage(tabId: number, listUrl: string): Promise<boolean> {
  try {
    const tab = await chrome.tabs.get(tabId);
    const at = new URL(tab.url || "");
    const want = new URL(listUrl);
    const norm = (p: string) => p.replace(/\/+$/, "");
    const googleAlias = want.hostname === "myaccount.google.com" && norm(at.pathname).replace(/linkedapps$/, 'connections') === norm(want.pathname);
    const linkedinAlias = want.hostname === "www.linkedin.com" && norm(want.pathname) === "/psettings/permitted-services" &&
      ["/mypreferences/d/permitted-services", "/mypreferences/d/data-sharing-for-permitted-services"].includes(norm(at.pathname));
    return at.hostname === want.hostname && (norm(at.pathname) === norm(want.pathname) || googleAlias || linkedinAlias) && (want.searchParams.get('tab') === null || at.searchParams.get('tab') === want.searchParams.get('tab'));
  } catch {
    return false;
  }
}

// Poll a page's "state" op until its list has rendered (or a login wall shows).
// The result is always the latest read: a page that can no longer be read
// (connection lost, script blocked) is UNREAD, never an earlier, stale answer.
// `ready` additionally requires the tab to be on `listUrl`.
async function waitForList(
  tabId: number,
  page: (op: any, name?: string) => any,
  name: string,
  listUrl: string,
  tries = 10,
  targetHref?: string,
): Promise<PageState> {
  if (page === facebookPage) await expandFacebookList(tabId);
  let st: PageState = UNREAD;
  // `tries` reads about a second apart. A reader that waits for its page
  // itself (Google's takes up to 16 s to give up on one that is not ready)
  // counts against the same time, so an unreadable page is reported in well
  // under a minute instead of after `tries` such waits.
  const deadline = Date.now() + tries * 1500;
  for (let i = 0; i < tries; i++) {
    st = (await execIn<PageState>(tabId, page, ["state", name, targetHref]).catch(() => null)) || UNREAD;
    if (st.needsLogin || st.present || st.rows > 0 || Date.now() >= deadline) break;
    await sleep(1000);
  }
  return { ...st, ready: !!st.ready && (await onListPage(tabId, listUrl)) };
}
// How long the second read of an only-app revoke watches the reloaded list
// for rows that arrive late (polls, about one second apart).
const PATIENT_POLLS = 30;

/**
 * After a revoke, the app must be absent from a list we could actually read.
 * "Absent" from a list that shows no apps at all proves nothing by itself —
 * the page may not have rendered, or its rows may not have arrived yet. An
 * empty list is accepted only when
 *   • the app was the only one listed before, and
 *   • the list page positively rendered (`ready`: loaded, on the list URL,
 *     with its headings, no sign-in form, no error message, no loading
 *     indicator), and
 *   • `reread` — the list loaded a second time and watched for about half a
 *     minute — still shows the same thing.
 * A page that could not be read at all is never a success.
 */
async function verifyGone(
  name: string, label: string, rowsBefore: number, after: PageState | null | undefined, how: string,
  reread: () => Promise<PageState | null | undefined>,
): Promise<RevokeResult> {
  const unverified: RevokeResult = { ok: false, error: `Could not verify the revoke on ${label}: the app list did not load afterwards. Sync ${label} to check whether "${name}" is still connected.` };
  const judge = (st: PageState | null | undefined): RevokeResult | null => {
    if (!st) return { ok: false, error: `Could not verify the revoke on ${label}` };
    if (st.needsLogin) return { ok: false, error: `Could not verify: ${label} asked to sign in again` };
    if (st.present) return { ok: false, error: `"${name}" still present after revoke` };
    if (st.ready === false || st.ambiguous) return unverified;
    if (st.rows > 0) return { ok: true, detail: `${how} (verified gone)` };
    return null; // an empty list: needs more evidence
  };
  const first = judge(after);
  if (first) return first;
  if (rowsBefore !== 1 || !after!.ready) return unverified;
  const again = await reread().catch(() => null);
  const second = judge(again);
  if (second) return second;
  if (!again!.ready) return unverified;
  return { ok: true, detail: `${how} (it was the only app; ${label} now shows an empty list)` };
}
const notLoaded = (platform: string): RevokeResult =>
  ({ ok: false, error: `Could not read the app list on ${platform} — the page may not have finished loading. Try again.` });
const signInFirst = (label: string): RevokeResult =>
  ({ ok: false, error: `Sign in to ${label} in this browser first, then try again.` });

// Google: open the app's detail page from its row, "Delete all", confirm, verify.
async function googleDomRevoke(tabId: number, app: AppEntry): Promise<RevokeResult> {
  const name = app.name;
  if (app.externalId?.startsWith("ambiguous:")) return { ok: false, error: "Google has multiple grants with this name. Review them manually; no unique revocation identity is available." };
  const listUrl = getSettingsUrl("google", app);
  await chrome.tabs.update(tabId, { url: listUrl });
  await sleep(4500);
  const before = await waitForList(tabId, googlePage, name, listUrl, 10, app.revokeUrl || undefined);
  if (before.needsLogin) return signInFirst("Google");
  if (!before.ready || before.ambiguous || !before.present || !before.targetHref) return notLoaded("google");
  const targetHref = before.targetHref;

  if (!(await execIn<boolean>(tabId, googlePage, ["open", name, targetHref]))) {
    return { ok: false, error: `"${name}" not found on connections page` };
  }
  await sleep(3500);

  if (!(await execIn<boolean>(tabId, googlePage, ["deleteAll", name, targetHref]))) {
    return { ok: false, error: `"Delete all" not found for "${name}"` };
  }
  await sleep(2000);

  if (!(await execIn<boolean>(tabId, googlePage, ["confirm", name, targetHref]))) {
    return { ok: false, error: "Confirm button not found in dialog" };
  }
  await sleep(4000);

  const reread = async (tries: number) => {
    await chrome.tabs.update(tabId, { url: listUrl });
    await sleep(4500);
    return waitForList(tabId, googlePage, name, listUrl, tries, app.revokeUrl || undefined);
  };
  return verifyGone(name, "Google", before.rows, await reread(5), "removed via deterministic DOM revoke", () => reread(PATIENT_POLLS));
}

// GitHub: three lists (OAuth apps, authorized GitHub Apps, installed GitHub
// Apps) with different controls; see src/page/github.ts.
async function githubDomRevoke(tabId: number, app: AppEntry): Promise<RevokeResult> {
  const name = app.name;
  type Found = { needsLogin: boolean; href: string | null; kind: GithubKind | null; rows: number; ready?: boolean; error?: string };
  const find = (kind?: GithubKind) => execIn<Found>(tabId, githubPage, ["find", name, kind]);

  // 1) Locate the app (exact name, in the list it was synced from).
  await chrome.tabs.update(tabId, { url: PLATFORMS.github.listUrl });
  await sleep(2500);
  // Records from before kinds existed (and AI-synced ones) came from the OAuth list.
  const found = await find((app.kind as GithubKind | undefined) ?? "oauth");
  if (!found) return { ok: false, error: "Could not read GitHub's application lists" };
  if (found.needsLogin) return signInFirst("GitHub");
  if (found.error) return { ok: false, error: found.error };
  if (!found.ready) return notLoaded("github");
  if (!found.href || !found.kind) return { ok: false, error: `"${name}" not found in GitHub apps` };

  await chrome.tabs.update(tabId, { url: found.href });
  await sleep(2500);

  // 2) Click the kind-specific control ("Revoke" / "Uninstall"), then 3) confirm.
  const clicked = await execIn<{ ok: boolean; label?: string; wrongPage?: boolean; needsLogin?: boolean }>(
    tabId, githubPage, ["revoke", name, found.kind],
  );
  if (clicked?.needsLogin) return signInFirst("GitHub");
  if (clicked?.wrongPage) return { ok: false, error: `GitHub opened a page that is not "${name}" — nothing was changed` };
  if (!clicked?.ok) return { ok: false, error: `Revoke control not found for "${name}"` };
  await sleep(1500);
  const confirmed = await execIn<{ ok: boolean; needed: boolean }>(tabId, githubPage, ["confirm", name, found.kind]).catch(() => null);
  if (confirmed?.needed && !confirmed.ok) return { ok: false, error: "Confirm button not found in dialog" };
  await sleep(3500);

  // 4) Verify against the same list the app came from.
  const kind = found.kind;
  const reread = async (settleMs: number): Promise<PageState | null> => {
    await chrome.tabs.update(tabId, { url: PLATFORMS.github.listUrl });
    await sleep(settleMs);
    const st = await find(kind).catch(() => null);
    if (!st || st.error) return null;
    return { needsLogin: st.needsLogin, rows: st.rows, present: !!st.href, ready: !!st.ready };
  };
  return verifyGone(
    name, "GitHub", found.rows, await reread(2500),
    `revoked via GitHub "${clicked.label || "Revoke"}"`,
    () => reread(8000),
  );
}

// LinkedIn: each permitted service has a "Remove" control that revokes
// immediately (no confirm dialog).
async function linkedinDomRevoke(tabId: number, app: AppEntry): Promise<RevokeResult> {
  const name = app.name;
  await chrome.tabs.update(tabId, { url: PLATFORMS.linkedin.listUrl });
  await sleep(4500);
  const before = await waitForList(tabId, linkedinPage, name, PLATFORMS.linkedin.listUrl);
  if (before.needsLogin) return signInFirst("LinkedIn");
  if (!before.ready || !before.present || before.ambiguous) return notLoaded("linkedin");

  if (!(await execIn<boolean>(tabId, linkedinPage, ["remove", name]))) {
    return { ok: false, error: `Remove control not found for "${name}"` };
  }
  await sleep(3500);

  // Re-read the list from the server: the page drops the row itself, which
  // says nothing about whether LinkedIn actually removed the permission.
  const reread = async (tries: number) => {
    await chrome.tabs.update(tabId, { url: PLATFORMS.linkedin.listUrl });
    await sleep(4500);
    return waitForList(tabId, linkedinPage, name, PLATFORMS.linkedin.listUrl, tries);
  };
  return verifyGone(name, "LinkedIn", before.rows, await reread(5), "removed via LinkedIn permitted-services", () => reread(PATIENT_POLLS));
}

// Exhaust pagination using the actual visible button. A stalled expansion is
// an error, never an authoritative partial list.
async function expandFacebookList(tabId: number): Promise<void> {
  await ensureDebuggerAttached(tabId);
  // Activate the renderer as well as the Chrome tab before real pointer input.
  // This happens once; never bring it back after the user switches away.
  await dbgSend(tabId, "Page.bringToFront");
  type Pagination = { needsLogin: boolean; hydrated: boolean; loading: boolean; visible: boolean; moreCount: number;
    loadedRows: number; parsedRows: number; ready: boolean; point: { x: number; y: number } | null };
  let quiet = 0, actions = 0, loaded = -1, stableRows = 0, scrolled = false;
  let attempts = 0, clickedAt = 0, stablePoint = 0, repositions = 0, missingPoint = 0;
  let progressedAt = Date.now();
  let lastState: Pagination | undefined;
  let previousPoint: Pagination["point"] = null;
  // Large accounts can need hundreds of small pages. Bound both total work
  // and time without growth; a stalled loader must not consume ten minutes.
  const deadline = Date.now() + 580000;
  while (Date.now() < deadline && actions < 200) {
    const st = await execIn<Pagination>(tabId, facebookPage, ["pagination"]);
    lastState = st;
    if (st?.needsLogin) return;
    const tab = await chrome.tabs.get(tabId);
    if (!st) throw new Error("Facebook pagination could not be read; no partial list accepted");
    const lastWindow = await chrome.windows.getLastFocused();
    // Chrome can report all windows unfocused under native automation. CDP
    // input is scoped to this tab, not the desktop. Still stop on tab/window
    // switches, minimization or a hidden document; never reclaim user focus.
    if (!tab.active || lastWindow.id !== tab.windowId || lastWindow.state === "minimized" || !st.visible) {
      throw new Error("Facebook scan tab is no longer visible and active; return and retry. No partial list saved");
    }
    if (st.loadedRows < loaded) throw new Error("Facebook list changed during pagination; no partial list accepted");
    if (st.loadedRows !== loaded) {
      loaded = st.loadedRows; progressedAt = Date.now();
      stableRows = 0; scrolled = false; attempts = 0; stablePoint = 0; previousPoint = null;
      repositions = 0; missingPoint = 0;
    }
    if (Date.now() - progressedAt > 45000) break;
    if (!st.hydrated || st.loading) {
      quiet = 0; stableRows = 0; stablePoint = 0; previousPoint = null;
    } else if (st.moreCount > 1) {
      throw new Error("Facebook has ambiguous See more controls; no partial list accepted");
    } else if (st.moreCount === 1) {
      quiet = 0;
      // Hydration and row count settle before scrolling. A loader may appear
      // between observations, so only a successful fresh scroll counts.
      // Reposition at most three times per row count if layout moves away;
      // geometry observations themselves never scroll.
      if (++stableRows >= 3 && !scrolled) {
        if (repositions >= 3) throw new Error(`Facebook See more remained offscreen or occluded after ${loaded} rows; no partial list accepted`);
        const after = await execIn<Pagination>(tabId, facebookPage, ["scrollMore"]);
        repositions++;
        scrolled = !!after?.hydrated && !after.loading && after.moreCount === 1 && after.loadedRows === loaded && !!after.point;
        stableRows = 0; previousPoint = null; stablePoint = 0; missingPoint = 0;
      } else if (scrolled) {
        const pt = st.point;
        missingPoint = pt ? 0 : missingPoint + 1;
        if (missingPoint >= 3) { scrolled = false; stableRows = 0; }
        stablePoint = pt && previousPoint && Math.abs(pt.x - previousPoint.x) < 1 && Math.abs(pt.y - previousPoint.y) < 1 ? stablePoint + 1 : 0;
        previousPoint = pt;
        const backoff = [0, 2000, 4000, 8000][attempts];
        if (attempts >= 4 && Date.now() - clickedAt >= 8000) throw new Error(`Facebook pagination stalled after ${loaded} rows; no partial list accepted`);
        if (pt && stablePoint >= 2 && attempts < 4 && Date.now() - clickedAt >= backoff) {
          // Revalidate the unique, unoccluded, read-only button and unchanged
          // rows immediately before each bounded retry. Deletions never retry.
          const fresh = await execIn<Pagination>(tabId, facebookPage, ["pagination"]);
          if (fresh?.hydrated && !fresh.loading && fresh.moreCount === 1 && fresh.loadedRows === loaded && fresh.point &&
            Math.abs(fresh.point.x - pt.x) < 1 && Math.abs(fresh.point.y - pt.y) < 1) {
            await cdpClick(tabId, fresh.point.x, fresh.point.y);
            attempts++; actions++; clickedAt = Date.now(); stablePoint = 0;
          }
        }
      }
    } else {
      stablePoint = 0; previousPoint = null;
      if (st.ready && ++quiet >= 3) return;
      if (!st.ready) quiet = 0;
    }
    await sleep(400);
  }
  throw new Error(`Facebook pagination did not complete after ${actions} page actions (${loaded} loaded, ${lastState?.parsedRows ?? "unknown"} parsed; hydrated=${lastState?.hydrated}, loading=${lastState?.loading}, more=${lastState?.moreCount}, hitTarget=${!!lastState?.point}); no partial list accepted`);
}

// Facebook's React UI ignores synthetic clicks, so we deliver real mouse input
// via CDP at the button's viewport coordinates. Handles both the confirm-dialog
// and app-detail-page variants of the remove flow.
async function facebookDomRevoke(tabId: number, app: AppEntry): Promise<RevokeResult> {
  const name = app.name;
  const listUrl = PLATFORMS.facebook.listUrl;
  type Pt = { x: number; y: number } | null;
  try {
    await ensureDebuggerAttached(tabId);

    await chrome.tabs.update(tabId, { url: listUrl });
    await sleep(5500);
    const before = await waitForList(tabId, facebookPage, name, listUrl, 6, app.revokeUrl || undefined);
    if (before.needsLogin) return signInFirst("Facebook");
    if (!before.ready || before.ambiguous) return notLoaded("facebook");
    if (!before.present) {
      // Other apps are listed but this one is not: it was already removed.
      // An empty list is ambiguous (it may simply not have rendered), so that
      // is reported as a failure rather than recorded as a successful revoke.
      return before.rows > 0
        ? { ok: true, detail: "already removed on the platform" }
        : notLoaded(app.platform);
    }

    const c = await execIn<Pt>(tabId, facebookPage, ["listRemoveCoords", name, app.revokeUrl]);
    if (!c) return { ok: false, error: `Remove control not found for "${name}"` };
    await cdpClick(tabId, c.x, c.y);
    await sleep(3000);

    // Confirm dialog, or detail-page remove → confirm.
    const notification = await execIn<Pt>(tabId, facebookPage, ["notificationCoords", name]);
    if (notification) { await cdpClick(tabId, notification.x, notification.y); await sleep(300); }
    let dc = await execIn<Pt>(tabId, facebookPage, ["dialogRemoveCoords", name]);
    if (dc) {
      await cdpClick(tabId, dc.x, dc.y);
      await sleep(3500);
    } else {
      const det = await execIn<Pt>(tabId, facebookPage, ["detailRemoveCoords", name, app.revokeUrl]);
      if (det) {
        await cdpClick(tabId, det.x, det.y);
        await sleep(2500);
        const notification = await execIn<Pt>(tabId, facebookPage, ["notificationCoords", name]);
        if (notification) { await cdpClick(tabId, notification.x, notification.y); await sleep(300); }
        dc = await execIn<Pt>(tabId, facebookPage, ["dialogRemoveCoords", name]);
        if (dc) { await cdpClick(tabId, dc.x, dc.y); await sleep(3500); }
      }
    }

    if (!dc) return { ok: false, error: "No unique safe Facebook confirmation; nothing confirmed" };
    // The removal has been confirmed by now. A list that cannot be paged
    // through afterwards is "could not verify", like any other unread list —
    // not a pagination error that leaves the user guessing what happened.
    const reread = async (tries: number) => {
      await chrome.tabs.update(tabId, { url: listUrl });
      await sleep(5500);
      return waitForList(tabId, facebookPage, name, listUrl, tries, app.revokeUrl || undefined).catch(() => UNREAD);
    };
    return await verifyGone(name, "Facebook", before.rows, await reread(4), "removed via Facebook (CDP real click)", () => reread(PATIENT_POLLS));
  } finally {
    await releaseDebugger(tabId);
  }
}

// Microsoft (personal account): each app links to /consent/Edit?client_id=...,
// whose page has a "Remove these permissions" button.
async function microsoftDomRevoke(tabId: number, app: AppEntry): Promise<RevokeResult> {
  const name = app.name;
  const listUrl = PLATFORMS.microsoft.listUrl;
  const loadList = async (tries = 20) => {
    await chrome.tabs.update(tabId, { url: listUrl });
    await sleep(4000);
    let st: PageState = UNREAD;
    // Tolerate SSO redirect hops before deciding the list is empty. Always the
    // latest read: a page that stopped answering is unread, not "empty".
    for (let i = 0; i < tries; i++) {
      st = (await execIn<PageState>(tabId, microsoftPage, ["count"]).catch(() => null)) || UNREAD;
      if (st.rows > 0) break;
      await sleep(1000);
    }
    return { ...st, ready: !!st.ready && (await onListPage(tabId, listUrl)) };
  };

  const before = await loadList();
  if (before.rows === 0 && before.needsLogin) return signInFirst("Microsoft");
  const href = await execIn<string | null>(tabId, microsoftPage, ["href", name]);
  if (!href) return { ok: false, error: `"${name}" not found in consent manager` };

  await chrome.tabs.update(tabId, { url: new URL(href, listUrl).href });
  await sleep(4000);

  if (!(await execIn<boolean>(tabId, microsoftPage, ["remove"]))) {
    return { ok: false, error: `"Remove these permissions" not found for "${name}"` };
  }
  await sleep(3000);
  await execIn(tabId, microsoftPage, ["confirm"]).catch(() => false); // only if a dialog appears
  await sleep(3500);

  const reread = async (tries: number): Promise<PageState> => {
    const st = await loadList(tries);
    const stillThere = !!(await execIn<string | null>(tabId, microsoftPage, ["href", name]).catch(() => null));
    return { needsLogin: st.rows === 0 && st.needsLogin, rows: st.rows, present: stillThere, ready: st.ready };
  };
  return verifyGone(
    name, "Microsoft", before.rows, await reread(20),
    "removed via Microsoft consent manager",
    () => reread(PATIENT_POLLS),
  );
}

// X: revoke from the list row ("Revoke access") or the app's detail page
// ("Revoke app permissions"), then confirm in X's confirmation sheet.
async function xDomRevoke(tabId: number, app: AppEntry): Promise<RevokeResult> {
  const name = app.name;
  const listUrl = PLATFORMS.x.listUrl;
  await chrome.tabs.update(tabId, { url: listUrl });
  await sleep(5500);
  const before = await waitForList(tabId, xPage, name, listUrl, 6);
  if (before.needsLogin) return signInFirst("X");
  if (!before.ready || before.ambiguous) return notLoaded("x");
  if (!before.present) {
      // Other apps are listed but this one is not: it was already removed.
      // An empty list is ambiguous (it may simply not have rendered), so that
      // is reported as a failure rather than recorded as a successful revoke.
      return before.rows > 0
        ? { ok: true, detail: "already removed on the platform" }
        : notLoaded(app.platform);
    }

  const r = await execIn<{ clicked?: boolean; href?: string; notFound?: boolean }>(tabId, xPage, ["revoke", name]);
  if (r?.href) {
    await chrome.tabs.update(tabId, { url: r.href });
    await sleep(4500);
    if (!(await execIn<boolean>(tabId, xPage, ["revokeOnPage", name]))) {
      return { ok: false, error: `"Revoke access" not found on X detail page for "${name}"` };
    }
  } else if (!r?.clicked) {
    return { ok: false, error: `Revoke control not found for "${name}"` };
  }
  await sleep(2000);
  await execIn(tabId, xPage, ["confirm"]).catch(() => false); // only inside a confirmation dialog
  await sleep(3500);

  const reread = async (tries: number) => {
    await chrome.tabs.update(tabId, { url: listUrl });
    await sleep(4500);
    return waitForList(tabId, xPage, name, listUrl, tries);
  };
  return verifyGone(name, "X", before.rows, await reread(4), "revoked via X connected apps", () => reread(PATIENT_POLLS));
}

// Discord: Deauthorize on the Authorized Apps settings page (+ confirm modal).
async function discordDomRevoke(tabId: number, app: AppEntry): Promise<RevokeResult> {
  const name = app.name;
  await chrome.tabs.update(tabId, { url: DISCORD_AUTHORIZED_APPS_URL });
  await sleep(8000);
  const before = await waitForList(tabId, discordPage, name, DISCORD_AUTHORIZED_APPS_URL, 6);
  if (before.needsLogin) return signInFirst("Discord");
  if (!before.present) {
      // Other apps are listed but this one is not: it was already removed.
      // An empty list is ambiguous (it may simply not have rendered), so that
      // is reported as a failure rather than recorded as a successful revoke.
      return before.rows > 0
        ? { ok: true, detail: "already removed on the platform" }
        : notLoaded(app.platform);
    }

  if (!(await execIn<boolean>(tabId, discordPage, ["deauthorize", name]))) {
    return { ok: false, error: `Deauthorize button not found for "${name}"` };
  }
  await sleep(2000);
  await execIn(tabId, discordPage, ["confirm"]).catch(() => false); // only inside a confirm modal
  await sleep(4000);

  const reread = async (tries: number) => {
    await chrome.tabs.update(tabId, { url: DISCORD_AUTHORIZED_APPS_URL });
    await sleep(6000);
    return waitForList(tabId, discordPage, name, DISCORD_AUTHORIZED_APPS_URL, tries);
  };
  return verifyGone(name, "Discord", before.rows, await reread(4), "deauthorized via Discord Authorized Apps", () => reread(PATIENT_POLLS));
}

const DOM_REVOKERS: Record<string, (tabId: number, app: AppEntry) => Promise<RevokeResult>> = {
  google: googleDomRevoke,
  github: githubDomRevoke,
  linkedin: linkedinDomRevoke,
  facebook: facebookDomRevoke,
  microsoft: microsoftDomRevoke,
  x: xDomRevoke,
  discord: discordDomRevoke,
};

// Record a revocation attempt in the sync/debug log so revokes are debuggable.
async function logRevoke(app: AppEntry, tier: "chrome" | "data-first", startedAt: number, res: RevokeResult) {
  await saveDebugLog({
    platform: app.platform,
    timestamp: new Date().toISOString(),
    mode: "revoke",
    tier: "revoke",
    settingsUrl: app.platform === "chrome" ? null : getSettingsUrl(app.platform, app),
    durationMs: Date.now() - startedAt,
    result: { ok: res.ok, error: res.error ?? null },
    steps: [],
    scraperInput: null,
    scraperRaw: { revoke: app.name, via: tier, detail: res.detail ?? null },
    scraperError: null,
    buildResult: res.ok ? 1 : 0,
    finalError: res.ok ? null : (res.error ?? "revoke failed"),
  });
}

async function revokeApp(given: AppEntry): Promise<RevokeResult> {
  const revokeStart = Date.now();
  // Act on the stored record, not on whatever copy the caller holds.
  const app = (await getApps()).find(a => a.id === given?.id) || given;
  if (!app?.platform || !app.name) return { ok: false, error: "Unknown app" };

  if (app.platform === "chrome") {
    const res = await revokeChromeExtension(app);
    if (res.ok) {
      await addAuditEntry({ platform: app.platform, action: "revoke", appName: app.name, detail: res.detail || "Chrome management API" });
    }
    await logRevoke(app, "chrome", revokeStart, res);
    return res;
  }

  const domRevoker = DOM_REVOKERS[app.platform];
  if (!domRevoker) return { ok: false, error: `Revoking is not supported for ${app.platform}` };

  let tab: chrome.tabs.Tab | undefined;
  try {
    tab = await chrome.tabs.create({ url: getSettingsUrl(app.platform, app), active: app.platform === "facebook" });
    await sleep(1500);
    const res = await domRevoker(tab.id!, app);
    if (res.ok) {
      await markRevoked(app);
      await addAuditEntry({ platform: app.platform, action: "revoke", appName: app.name, detail: res.detail || "Deterministic DOM revoke" });
    }
    await logRevoke(app, "data-first", revokeStart, res);
    return res;
  } catch (e: any) {
    const res = { ok: false, error: e?.message || String(e) };
    await logRevoke(app, "data-first", revokeStart, res);
    return res;
  } finally {
    if (tab?.id) {
      await releaseDebugger(tab.id);
      chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}

async function setStatus(app: AppEntry, status: AppEntry["status"]) {
  await mutateApps(apps => {
    const e = apps.find(a => a.id === app.id);
    if (e) e.status = status;
  });
}
const markRevoked = (app: AppEntry) => setStatus(app, "revoked");

function chromeExtensionId(app: AppEntry): string | null {
  if (app.platform !== "chrome") return null;
  if (app.externalId) return app.externalId;
  if (app.id.startsWith("chrome_")) return app.id.slice("chrome_".length);
  return null;
}

/**
 * The side panel uninstalled a Chrome extension itself (the click happens
 * there). Record it only once Chrome agrees the extension is gone.
 */
async function markChromeRevoked(given: AppEntry): Promise<RevokeResult> {
  const startedAt = Date.now();
  const app = (await getApps()).find(a => a.id === given?.id) || given;
  if (app?.platform !== "chrome" || !app.name) return { ok: false, error: "Unknown app" };
  const extId = chromeExtensionId(app);
  if (!extId) return { ok: false, error: "Missing Chrome extension ID — try syncing Chrome again." };

  let res: RevokeResult;
  if (await chrome.management.get(extId).catch(() => null)) {
    res = { ok: false, error: `"${app.name}" is still installed in Chrome.` };
  } else {
    await markRevoked(app);
    res = { ok: true, detail: `Uninstalled "${app.name}"` };
    await addAuditEntry({ platform: app.platform, action: "revoke", appName: app.name, detail: res.detail! });
  }
  await logRevoke(app, "chrome", startedAt, res);
  return res;
}

/** Uninstall via management API; fall back to disable or chrome://extensions for policy blocks. */
async function revokeChromeExtension(app: AppEntry): Promise<RevokeResult> {
  const extId = chromeExtensionId(app);
  if (!extId) return { ok: false, error: "Missing Chrome extension ID — try syncing Chrome again." };
  if (extId === chrome.runtime.id) {
    return { ok: false, error: "Revoke cannot uninstall itself from here." };
  }

  const info = await chrome.management.get(extId).catch(() => null);
  if (!info) {
    await markRevoked(app);
    return { ok: true, detail: "Extension was already removed from Chrome." };
  }

  // Chrome always shows its own confirmation dialog when one extension
  // uninstalls another, whatever showConfirmDialog says.
  const uninstall = (showConfirmDialog: boolean) => chrome.management.uninstall(extId, { showConfirmDialog });

  try {
    await uninstall(false);
    await markRevoked(app);
    return { ok: true, detail: `Uninstalled "${app.name}"` };
  } catch (first: any) {
    const msg = first?.message || String(first);
    if (/not removable|cannot uninstall|policy|admin/i.test(msg)) {
      try {
        await chrome.management.setEnabled(extId, false);
        await setStatus(app, "disabled");
        return {
          ok: true,
          detail: `"${app.name}" disabled — Chrome policy blocks uninstall. Remove it under chrome://extensions if needed.`,
        };
      } catch {
        await chrome.tabs.create({ url: `chrome://extensions/?id=${extId}`, active: true });
        return { ok: false, error: `${msg} Opened Chrome Extensions so you can remove it manually.` };
      }
    }
    try {
      await uninstall(true);
      await markRevoked(app);
      return { ok: true, detail: `Uninstalled "${app.name}" (Chrome confirmation)` };
    } catch (second: any) {
      const m2 = second?.message || msg;
      // The user dismissing Chrome's dialog is a decision, not a failure to fix.
      if (/cancel/i.test(m2)) return { ok: false, error: "Uninstall cancelled." };
      await chrome.tabs.create({ url: `chrome://extensions/?id=${extId}`, active: true });
      return { ok: false, error: m2 + " Opened Chrome Extensions — remove it there." };
    }
  }
}

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { ChevronRight, Clock, LayoutGrid, Loader2, RefreshCw, Search, ShieldCheck, SlidersHorizontal } from "lucide-react";
import type { AppEntry, AuditEntry, SyncResult } from "../lib/types";
import { accountKey } from "../lib/merge";
import { summarizeScopes } from "../lib/risk";
import { timeAgo } from "../lib/activity";
import { DEFAULT_BUG_REPORT_EMAIL } from "../lib/bug-report";
import { BugReportModal } from "./BugReportModal";
import { ActivityView } from "./ActivityView";
import { DebugView } from "./DebugView";
import { Detail, type EnrichResult } from "./Detail";
import { ConfirmSheet, RevokeScreen, type RevokeJob } from "./RevokeFlow";
import { SettingsView } from "./SettingsView";
import { SyncScreen, type NavStatus, type SyncRow } from "./SyncScreen";
import {
  AppIcon, PLATFORMS, PlatformIcon, RISK_LEVELS, RISK_META, SYNC_PLATFORMS, type RevokeOutcome, type RiskKey,
  accountLabel, canRevokeApp, msg, platformLabel, plural, riskKey, uninstallChromeExtension,
} from "./shared";

type View = "apps" | "audit" | "settings";
type EnrichMap = Record<string, { done: number; total: number }>;

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] || "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function App() {
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const [enrich, setEnrich] = useState<EnrichMap>({});
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => new Date());

  const [view, setView] = useState<View>("apps");
  const [showDebug, setShowDebug] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [platformFilter, setPlatformFilter] = useState("all");
  const [riskFilter, setRiskFilter] = useState<"all" | RiskKey>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [syncing, setSyncing] = useState(false);
  const [syncRows, setSyncRows] = useState<SyncRow[]>([]);
  const [showSync, setShowSync] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [navStatus, setNavStatus] = useState<NavStatus | null>(null);
  const stopRef = useRef(false);
  const showSyncRef = useRef(false);
  showSyncRef.current = showSync;

  const [revokeJobs, setRevokeJobs] = useState<RevokeJob[] | null>(null);
  const [showRevoke, setShowRevoke] = useState(false);
  const [confirm, setConfirm] = useState<{ apps: AppEntry[]; selectable: boolean } | null>(null);
  const jobsRef = useRef<RevokeJob[]>([]);
  const revokeBusy = useRef(false);
  const showRevokeRef = useRef(false);
  showRevokeRef.current = showRevoke;

  const [showBugReport, setShowBugReport] = useState(false);
  const [bugReportEmail, setBugReportEmail] = useState(DEFAULT_BUG_REPORT_EMAIL);
  const [toast, setToast] = useState<{ msg: string; type: "ok" | "err" } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string, type: "ok" | "err" = "ok") => {
    setToast({ msg: text, type });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const load = useCallback(async () => {
    const [a, log] = await Promise.all([msg<AppEntry[]>("GET_APPS"), msg<AuditEntry[]>("GET_AUDIT_LOG")]);
    setApps(a || []);
    setAuditLog(log || []);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Reflect background updates (such as progressive permission enrichment) live.
  useEffect(() => {
    chrome.storage.local.get({ enrichProgress: {} }).then(d => setEnrich((d.enrichProgress as EnrichMap) || {}));
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      if (changes.apps) setApps((changes.apps.newValue as AppEntry[] | undefined) || []);
      if (changes.enrichProgress) setEnrich((changes.enrichProgress.newValue as EnrichMap | undefined) || {});
      if (changes.auditLog) setAuditLog((changes.auditLog.newValue as AuditEntry[] | undefined) || []);
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  // While the sync screen is open, show what the AI fallback is doing (if it runs).
  useEffect(() => {
    if (!showSync) {
      setNavStatus(null);
      chrome.storage.local.remove("navStatus").catch(() => {});
      return;
    }
    const t = setInterval(async () => {
      const status = await msg("GET_NAV_STATUS");
      if (status && Date.now() - status.ts < 30000) setNavStatus(status);
    }, 500);
    return () => clearInterval(t);
  }, [showSync]);

  // ── What the list shows ─────────────────────────────────────────────────
  const inScope = useMemo(
    () => apps.filter(a => platformFilter === "all" || a.platform === platformFilter),
    [apps, platformFilter],
  );
  const connected = useMemo(() => inScope.filter(a => a.status !== "revoked"), [inScope]);
  const counts = useMemo(() => {
    const c: Record<RiskKey, number> = { high: 0, medium: 0, unknown: 0, low: 0 };
    for (const a of connected) c[riskKey(a.riskLevel)]++;
    return c;
  }, [connected]);
  const platformCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const a of apps) if (a.status !== "revoked") c[a.platform] = (c[a.platform] || 0) + 1;
    return c;
  }, [apps]);

  const visible = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return inScope.filter(a => {
      if (riskFilter !== "all" && (a.status === "revoked" || riskKey(a.riskLevel) !== riskFilter)) return false;
      if (q) return a.name.toLowerCase().includes(q) || (a.description || "").toLowerCase().includes(q);
      return true;
    });
  }, [inScope, riskFilter, searchQuery]);

  const groups = useMemo(() => {
    const byName = (a: AppEntry, b: AppEntry) => a.name.localeCompare(b.name);
    const live = visible.filter(a => a.status !== "revoked");
    const out: { key: string; label: string; apps: AppEntry[] }[] = RISK_LEVELS
      .map(level => ({ key: level as string, label: RISK_META[level].group, apps: live.filter(a => riskKey(a.riskLevel) === level).sort(byName) }));
    out.push({ key: "revoked", label: "Revoked", apps: visible.filter(a => a.status === "revoked").sort(byName) });
    return out.filter(g => g.apps.length > 0);
  }, [visible]);

  // Platforms whose stored apps span more than one account: rows there say which.
  const multiAccountPlatforms = useMemo(() => {
    const keys = new Map<string, Set<string>>();
    for (const a of apps) {
      if (a.status === "revoked") continue;
      if (!keys.has(a.platform)) keys.set(a.platform, new Set());
      keys.get(a.platform)!.add(accountKey(a));
    }
    return new Set([...keys].filter(([, k]) => k.size > 1).map(([p]) => p));
  }, [apps]);

  const lastSync = useMemo(() => {
    let latest: string | null = null;
    for (const e of auditLog) if (e.action === "sync" && (!latest || e.timestamp > latest)) latest = e.timestamp;
    return timeAgo(latest, now);
  }, [auditLog, now]);

  const enriching = useMemo(() => {
    const active = Object.entries(enrich).filter(([, p]) => p && p.total > 0 && p.done < p.total);
    if (!active.length) return null;
    return {
      names: joinNames(active.map(([p]) => platformLabel(p))),
      done: active.reduce((n, [, p]) => n + (p.done || 0), 0),
      total: active.reduce((n, [, p]) => n + (p.total || 0), 0),
    };
  }, [enrich]);

  const detailApp = detailId ? apps.find(a => a.id === detailId) || null : null;
  const scopeLabel = platformFilter === "all" ? null : platformLabel(platformFilter);
  const platformsConnected = Object.keys(platformCounts).length;

  // ── Sync ────────────────────────────────────────────────────────────────
  const syncOne = async (platform: string): Promise<SyncRow> => {
    try {
      const result = await msg<SyncResult>("SYNC_PLATFORM", { platform });
      return { ...result, synced: result?.synced ?? 0, platform, pending: false };
    } catch (e: any) {
      return { platform, synced: 0, error: e?.message || "Sync failed", pending: false };
    }
  };

  const runSync = async (platforms: string[]) => {
    stopRef.current = false;
    setStopping(false);
    setSyncing(true);
    setSyncRows(platforms.map(p => ({ platform: p, synced: 0, pending: true, queued: true })));
    setShowSync(true);
    let found = 0;
    for (const platform of platforms) {
      if (stopRef.current) {
        setSyncRows(prev => prev.map(r => (r.platform === platform && r.queued ? { platform, synced: 0, skipped: true } : r)));
        continue;
      }
      setSyncRows(prev => prev.map(r => (r.platform === platform ? { ...r, queued: false } : r)));
      const row = await syncOne(platform);
      if (!row.error && !row.needsLogin && !row.wrongPage) found += row.synced || 0;
      setSyncRows(prev => prev.map(r => (r.platform === platform ? row : r)));
    }
    await load();
    setSyncing(false);
    setStopping(false);
    if (!showSyncRef.current) {
      setSyncRows([]);
      showToast(`Sync finished: ${plural(found, "app")} found`);
    }
  };

  const retrySync = async (platform: string) => {
    setSyncRows(prev => prev.map(r => (r.platform === platform ? { platform, synced: 0, pending: true } : r)));
    const row = await syncOne(platform);
    setSyncRows(prev => prev.map(r => (r.platform === platform ? row : r)));
    await load();
  };

  const syncFromUi = () => {
    if (syncing) { setShowSync(true); return; }
    void runSync(platformFilter === "all" ? SYNC_PLATFORMS : [platformFilter]);
  };

  // ── Revoke ──────────────────────────────────────────────────────────────
  // Each revoke opens the platform's settings page and can take a moment, so a
  // progress screen lists every app in the run. Jobs run one at a time.
  const setJobs = (next: RevokeJob[]) => { jobsRef.current = next; setRevokeJobs(next); };
  const patchJob = (id: string, patch: Partial<RevokeJob>) =>
    setJobs(jobsRef.current.map(j => (j.app.id === id ? { ...j, ...patch } : j)));

  const runOne = async (app: AppEntry) => {
    patchJob(app.id, { status: "revoking", error: undefined, detail: undefined });
    let result: RevokeOutcome;
    try {
      result = app.platform === "chrome"
        ? await uninstallChromeExtension(app)
        : await msg<RevokeOutcome>("REVOKE_APP", { app });
    } catch (e: any) {
      result = { ok: false, error: e?.message || "Revoke failed" };
    }
    if (!result || typeof result.ok !== "boolean") result = { ok: false, error: (result as any)?.error || "Revoke failed" };
    patchJob(app.id, { status: result.ok ? "done" : "failed", error: result.error, detail: result.detail });
    if (result.ok) {
      const disabled = app.platform === "chrome" && !!result.detail?.includes("disabled");
      setApps(prev => prev.map(a => (a.id === app.id ? { ...a, status: disabled ? "disabled" as const : "revoked" as const } : a)));
    }
    if (!showRevokeRef.current) {
      if (result.ok) showToast(result.detail || (app.platform === "chrome" ? `Uninstalled ${app.name}` : `Revoked ${app.name}`));
      else showToast(result.error || `${app.name} wasn't revoked`, "err");
    }
  };

  const drainRevokes = async () => {
    if (revokeBusy.current) return;
    revokeBusy.current = true;
    try {
      for (;;) {
        const next = jobsRef.current.find(j => j.status === "pending");
        if (!next) break;
        await runOne(next.app);
      }
    } finally {
      revokeBusy.current = false;
    }
    await load();
  };

  const runRevoke = (list: AppEntry[]) => {
    const toRevoke = list.filter(canRevokeApp);
    if (toRevoke.length === 0) return;
    const keep = revokeBusy.current ? jobsRef.current : [];
    const queued = new Set(keep.map(j => j.app.id));
    setJobs([...keep, ...toRevoke.filter(a => !queued.has(a.id)).map(a => ({ app: a, status: "pending" as const }))]);
    setShowRevoke(true);
    setDetailId(null);
    void drainRevokes();
  };

  const retryRevoke = (id: string) => {
    patchJob(id, { status: "pending", error: undefined });
    void drainRevokes();
  };

  // Every revoke goes through an explicit confirmation listing exactly what
  // will be removed. A Chrome extension on its own is the exception: Chrome
  // shows its own uninstall dialog, so a second prompt would be redundant.
  const requestRevoke = (list: AppEntry[], selectable = false) => {
    const toRevoke = list.filter(canRevokeApp);
    if (toRevoke.length === 0) return;
    if (!selectable && toRevoke.every(a => a.platform === "chrome")) { runRevoke(toRevoke); return; }
    setConfirm({ apps: toRevoke, selectable });
  };

  // ── App edits ───────────────────────────────────────────────────────────
  const enrichApp = async (app: AppEntry) => {
    const res = await msg<EnrichResult>("ENRICH_APP", { app });
    if (res?.enriched) {
      setApps(prev => prev.map(a => a.id === app.id
        ? {
            ...a,
            scopes: res.scopes?.length ? res.scopes : a.scopes,
            riskLevel: (a.riskOverride ? a.riskLevel : (res.scopes?.length ? res.riskLevel : a.riskLevel)) as AppEntry["riskLevel"],
            authorizedDate: res.authorizedDate || a.authorizedDate,
          }
        : a));
    }
    return res;
  };

  const updateNotes = async (id: string, notes: string) => {
    if (!apps.some(a => a.id === id)) return;
    await msg("UPDATE_APP", { app: { id, notes } }); // patch: the background merges it into the stored record
    setApps(prev => prev.map(a => (a.id === id ? { ...a, notes } : a)));
    showToast("Note saved");
  };

  const updateRisk = async (id: string, riskLevel: string) => {
    const app = apps.find(a => a.id === id);
    if (!app) return;
    if (riskLevel === "auto") {
      // Drop the manual level; the background re-rates from the app's permissions.
      const stored = await msg<AppEntry>("UPDATE_APP", { app: { id, riskOverride: false } });
      const level = stored?.riskLevel ?? app.riskLevel;
      setApps(prev => prev.map(a => (a.id === id ? { ...a, riskLevel: level, riskOverride: false } : a)));
      return;
    }
    await msg("UPDATE_APP", { app: { id, riskLevel, riskOverride: true } });
    setApps(prev => prev.map(a => (a.id === id ? { ...a, riskLevel: riskLevel as AppEntry["riskLevel"], riskOverride: true } : a)));
  };

  // ── Settings actions ────────────────────────────────────────────────────
  const openBugReport = useCallback(async () => {
    const s = await msg<Record<string, string>>("GET_SETTINGS");
    setBugReportEmail((s?.bugReportEmail || DEFAULT_BUG_REPORT_EMAIL).trim());
    setShowBugReport(true);
  }, []);

  const resetData = useCallback(async () => {
    if (!window.confirm("Clear all synced apps, activity and logs? Your API key and account settings are kept.")) return;
    await msg("RESET_DATA");
    setApps([]);
    setAuditLog([]);
    showToast("Data cleared");
  }, [showToast]);

  // ── Render ──────────────────────────────────────────────────────────────
  const jobs = revokeJobs || [];
  const jobsFinished = jobs.filter(j => j.status === "done" || j.status === "failed").length;
  const jobsFailed = jobs.filter(j => j.status === "failed").length;
  const syncFinished = syncRows.filter(r => !r.pending).length;
  const hasFilters = riskFilter !== "all" || searchQuery.trim() !== "";
  const covered = !!detailApp || showDebug || showSync || (!!revokeJobs && showRevoke) || !!confirm || showBugReport;

  const headline = apps.length === 0
    ? "See what has access"
    : counts.high > 0
      ? `${plural(counts.high, "app")} need${counts.high === 1 ? "s" : ""} a look`
      : connected.length > 0 ? "No high-risk apps" : "Nothing connected";

  const rowSub = (app: AppEntry): (string | JSX.Element)[] => {
    const parts: (string | JSX.Element)[] = [];
    if (app.status === "revoked") parts.push("Revoked");
    if (app.status === "disabled") parts.push("Disabled");
    if (multiAccountPlatforms.has(app.platform)) parts.push(<span key="account" data-testid="app-account">{accountLabel(app)}</span>);
    if (app.kind && app.kind !== "oauth") parts.push(app.kind === "github-app-installation" ? "Installed app" : "Authorized app");
    parts.push(summarizeScopes(app.scopes) ?? `Permissions not shown by ${platformLabel(app.platform)}`);
    return parts.flatMap((p, i) => (i === 0 ? [p] : [" · ", p]));
  };

  return (
    <div className="app" data-testid="app-root">
      {/* Whatever is underneath a full-screen view is out of reach of the keyboard and screen readers. */}
      <div className="base" {...(covered ? { inert: "" } : {})}>
      {view === "apps" && (
        <div className="view view-apps">
          <header className="topbar">
            <ShieldCheck size={26} color="var(--brand)" aria-hidden style={{ flex: "none" }} />
            <span className="wordmark">Revoke</span>
            <span className="grow" />
            {lastSync && !scopeLabel && <span className="tiny clip" data-testid="last-sync">Synced {lastSync}</span>}
            <button type="button" className="btn" onClick={syncFromUi}
              data-testid={platformFilter === "all" ? "sync-all" : `sync-platform-${platformFilter}`}
              aria-label={syncing ? "Show sync progress" : scopeLabel ? `Sync ${scopeLabel}` : "Sync all platforms"}>
              <RefreshCw size={15} aria-hidden className={syncing ? "spin" : undefined} />
              {syncing ? "Syncing" : scopeLabel ? `Sync ${scopeLabel}` : "Sync"}
            </button>
          </header>

          <section className="summary">
            <div className="stack" style={{ gap: 4 }}>
              <h1 className="h1" data-testid="stat-high-risk" data-count={counts.high}>{headline}</h1>
              <p className="sub" data-testid="apps-tracked">
                {apps.length === 0 ? (
                  <><span data-testid="stat-total">0</span> apps listed so far. Sync to see every app, extension and integration that can reach your accounts.</>
                ) : (
                  <>
                    {counts.high > 0 && "They can change, send or delete things in your accounts. "}
                    <span data-testid="stat-total" className="num">{connected.length}</span> connected
                    {scopeLabel ? ` on ${scopeLabel}` : ` across ${plural(platformsConnected, "platform")}`}
                    {counts.unknown > 0 ? `, ${counts.unknown} not rated yet` : ""}.
                  </>
                )}
              </p>
            </div>
            {connected.length > 0 && (
              <>
                <div className="riskbar" aria-hidden>
                  {RISK_LEVELS.filter(l => counts[l] > 0).map(l => <span key={l} style={{ flex: counts[l], ...RISK_META[l].dot }} />)}
                </div>
                <div className="filters" role="group" aria-label="Filter by risk" data-count={RISK_LEVELS.filter(l => counts[l] > 0).length}>
                  {RISK_LEVELS.filter(l => counts[l] > 0).map(l => (
                    <button key={l} type="button" className="chip" data-testid={`risk-filter-${l}`} aria-pressed={riskFilter === l}
                      onClick={() => setRiskFilter(riskFilter === l ? "all" : l)}>
                      <span className="dot" aria-hidden style={RISK_META[l].dot} />{RISK_META[l].label} <span className="count num">{counts[l]}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>

          {apps.length > 0 && (
            <div className="toolbar">
              <label className="search">
                <Search size={16} color="var(--ink-2)" aria-hidden style={{ flex: "none" }} />
                <input type="search" data-testid="search-input" aria-label="Search apps" placeholder="Search apps"
                  value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
              </label>
              <select className="select" data-testid="platform-filter" aria-label="Platform" value={platformFilter}
                onChange={e => { setPlatformFilter(e.target.value); setRiskFilter("all"); }}>
                <option value="all">All platforms</option>
                {Object.entries(PLATFORMS).map(([key, meta]) => (
                  <option key={key} value={key}>{meta.label}{platformCounts[key] ? ` (${platformCounts[key]})` : ""}</option>
                ))}
              </select>
            </div>
          )}

          {enriching && (
            <div className="progress-row" data-testid="enrich-progress">
              <span className="clip">Reading {enriching.names} permissions</span>
              <span className="bar" aria-hidden><span style={{ width: `${Math.round((enriching.done / enriching.total) * 100)}%` }} /></span>
              <span className="num" style={{ whiteSpace: "nowrap" }}>{enriching.done} of {enriching.total}</span>
            </div>
          )}

          {loading ? (
            <div className="empty" style={{ alignItems: "center" }}>
              <Loader2 size={20} className="spin" color="var(--ink-2)" aria-label="Loading" />
            </div>
          ) : groups.length === 0 ? (
            <div className="empty" data-testid="empty-state" data-reason={inScope.length ? "filtered" : "none"}>
              <h2 className="h2">{inScope.length ? "No apps match your filters" : scopeLabel ? `Nothing from ${scopeLabel} yet` : "Nothing here yet"}</h2>
              <p className="sub" data-testid="empty-state-text">
                {inScope.length
                  ? `${inScope.length} ${inScope.length === 1 ? "app is" : "apps are"} hidden by your search or filters. Clear them to see ${inScope.length === 1 ? "it" : "them"}.`
                  : scopeLabel
                    ? `Sync ${scopeLabel} to list the apps connected there.`
                    : "Revoke opens each platform's own settings page in a background tab and reads the list. Nothing is changed until you say so."}
              </p>
              {inScope.length > 0 && hasFilters ? (
                <button type="button" className="btn btn-lg" data-testid="clear-filters" style={{ alignSelf: "stretch" }}
                  onClick={() => { setRiskFilter("all"); setSearchQuery(""); }}>Clear filters</button>
              ) : (
                <button type="button" className="btn btn-lg btn-primary" style={{ alignSelf: "stretch" }} onClick={syncFromUi}
                  data-testid={platformFilter === "all" ? "sync-all-empty" : `sync-platform-empty-${platformFilter}`}>
                  {syncing ? "Show sync progress" : scopeLabel ? `Sync ${scopeLabel}` : "Sync all platforms"}
                </button>
              )}
            </div>
          ) : (
            <main className="list" data-testid="app-list">
              {groups.map(g => {
                const revocable = g.key === "revoked" ? [] : g.apps.filter(canRevokeApp);
                return (
                  <section key={g.key} data-testid={`group-${g.key}`}>
                    <div className="group-head">
                      <h2 className="label num" style={g.key === "high" ? { color: "var(--danger-ink)" } : undefined}>{g.label} · {g.apps.length}</h2>
                      {revocable.length >= 2 && (
                        <button type="button" className="btn-text" data-testid={`group-review-${g.key}`}
                          aria-label={`Review all ${revocable.length} ${g.label.toLowerCase()} apps to revoke`}
                          onClick={() => requestRevoke(revocable, true)}>Review all</button>
                      )}
                    </div>
                    {g.apps.map(app => (
                      <button key={app.id} type="button" className="row" data-testid="app-row" data-app-id={app.id} data-app-name={app.name}
                        data-platform={app.platform} data-status={app.status} data-risk={app.riskLevel} data-account={accountKey(app)}
                        data-kind={app.kind || ""} onClick={() => setDetailId(app.id)}>
                        <AppIcon iconUrl={app.iconUrl} name={app.name} />
                        <span className="grow stack" style={{ gap: 2 }}>
                          <span className="row-title clip">{app.name}</span>
                          <span className="small clip">{rowSub(app)}</span>
                        </span>
                        <span className="row-meta"><PlatformIcon platform={app.platform} size={13} />{platformLabel(app.platform)}</span>
                        <ChevronRight size={16} color="var(--ink-3)" aria-hidden style={{ flex: "none" }} />
                      </button>
                    ))}
                  </section>
                );
              })}
            </main>
          )}
        </div>
      )}

      {view === "audit" && <ActivityView entries={auditLog} />}
      {view === "settings" && <SettingsView onReportBug={openBugReport} onResetData={resetData} onOpenDebug={() => setShowDebug(true)} />}

      {revokeJobs && !showRevoke && (
        <div className="statusbar" data-testid="revoke-status" role="status">
          <span className="grow clip">
            {jobsFinished < jobs.length
              ? `Revoking ${jobsFinished + 1} of ${jobs.length}`
              : `Revoke finished: ${jobs.length - jobsFailed} gone${jobsFailed ? `, ${jobsFailed} need${jobsFailed === 1 ? "s" : ""} you` : ""}`}
          </span>
          <button type="button" className="btn-text" data-testid="revoke-show" onClick={() => setShowRevoke(true)}>View</button>
        </div>
      )}
      {syncing && !showSync && (
        <div className="statusbar" data-testid="sync-status" role="status">
          <span className="grow clip">Syncing {Math.min(syncFinished + 1, syncRows.length)} of {plural(syncRows.length, "platform")}</span>
          <button type="button" className="btn-text" data-testid="sync-show" onClick={() => setShowSync(true)}>View</button>
        </div>
      )}

      <nav className="nav" aria-label="Sections">
        {([["apps", "Apps", LayoutGrid], ["audit", "Activity", Clock], ["settings", "Settings", SlidersHorizontal]] as const).map(([key, label, Icon]) => (
          <button key={key} type="button" data-testid={`tab-${key}`} aria-current={view === key ? "page" : undefined}
            onClick={() => {
              setView(key);
              if (key === "audit") msg<AuditEntry[]>("GET_AUDIT_LOG").then(log => setAuditLog(log || []));
            }}>
            <Icon size={20} aria-hidden />{label}
          </button>
        ))}
      </nav>
      </div>

      {detailApp && (
        <Detail key={detailApp.id} app={detailApp} onClose={() => setDetailId(null)} onRevoke={a => requestRevoke([a])}
          onUpdateNotes={updateNotes} onUpdateRisk={updateRisk} onEnrich={enrichApp} />
      )}
      {showDebug && <DebugView onClose={() => setShowDebug(false)} onReportBug={openBugReport} onToast={showToast} />}
      {showSync && (
        <SyncScreen rows={syncRows} navStatus={navStatus} stopping={stopping}
          onDone={() => { setShowSync(false); setSyncRows([]); }}
          onHide={() => setShowSync(false)}
          onStop={() => { stopRef.current = true; setStopping(true); }}
          onRetry={retrySync} />
      )}
      {revokeJobs && showRevoke && (
        <RevokeScreen jobs={revokeJobs} onRetry={retryRevoke} onHide={() => setShowRevoke(false)}
          onClose={() => { setShowRevoke(false); setJobs([]); setRevokeJobs(null); }} />
      )}
      {confirm && (
        <ConfirmSheet apps={confirm.apps} selectable={confirm.selectable} onCancel={() => setConfirm(null)}
          onConfirm={list => { setConfirm(null); runRevoke(list); }} />
      )}
      {showBugReport && <BugReportModal recipientEmail={bugReportEmail} onClose={() => setShowBugReport(false)} onToast={showToast} />}

      {toast && <div className={`toast${toast.type === "err" ? " toast-err" : ""}`} data-testid="toast" role="status">{toast.msg}</div>}
    </div>
  );
}

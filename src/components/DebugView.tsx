import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { buildDebugSummary } from "../lib/bug-report";
import { PlatformIcon, msg, platformLabel } from "./shared";

export function DebugView({ onClose, onReportBug, onToast }: {
  onClose: () => void;
  onReportBug: () => void;
  onToast: (text: string, type?: "ok" | "err") => void;
}) {
  const [tab, setTab] = useState<"navlog" | "synclog">("navlog");
  const [navLog, setNavLog] = useState<any[]>([]);
  const [syncLog, setSyncLog] = useState<any[]>([]);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  // The step log is live: poll it while this screen is open.
  useEffect(() => {
    const poll = () => msg<any[]>("GET_NAV_LOG").then(log => setNavLog((log || []).slice().reverse()));
    poll();
    const t = setInterval(poll, 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { msg<any[]>("GET_DEBUG_LOGS").then(logs => setSyncLog(logs || [])); }, [tab]);

  const copySummary = async () => {
    const summary = buildDebugSummary((await msg<any[]>("GET_DEBUG_LOGS")) || []);
    try { await navigator.clipboard.writeText(summary); onToast("Debug summary copied"); }
    catch { onToast("Copy failed — see console", "err"); console.log(summary); }
  };

  const exportAll = async () => {
    const [nl, sl] = await Promise.all([msg<any[]>("GET_NAV_LOG"), msg<any[]>("GET_DEBUG_LOGS")]);
    // Strip base64 screenshots so the export stays small and shareable.
    const slim = (nl || []).map((e: any) => { const { screenshot, ...rest } = e; return rest; });
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), summary: buildDebugSummary(sl || []), syncLog: sl, navLog: slim }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `revoke-debug-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.json`;
    a.click();
  };

  const clear = () => tab === "navlog"
    ? msg("CLEAR_NAV_LOG").then(() => setNavLog([]))
    : msg("CLEAR_DEBUG_LOGS").then(() => setSyncLog([]));

  return (
    <div className="screen" data-testid="debug-view" style={{ zIndex: 100 }}>
      <div style={{ padding: "8px 6px 0" }}>
        <button type="button" className="back" data-testid="debug-close" autoFocus onClick={onClose}>
          <ChevronLeft size={18} aria-hidden /> Settings
        </button>
      </div>
      <div className="screen-top" style={{ paddingTop: 6, paddingBottom: 12 }}>
        <div className="stack" style={{ gap: 4 }}>
          <h1 className="h2">Debug log</h1>
          <p className="sub">Build {chrome.runtime.getManifest().version}. Share this when something goes wrong.</p>
        </div>
        <div className="filters">
          <button type="button" className="chip" aria-pressed={tab === "navlog"} onClick={() => setTab("navlog")}>Live steps <span className="count num">{navLog.length}</span></button>
          <button type="button" className="chip" aria-pressed={tab === "synclog"} onClick={() => setTab("synclog")}>Sync runs <span className="count num">{syncLog.length}</span></button>
        </div>
        <div className="hstack" style={{ gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn" style={{ flex: "1 1 auto" }} onClick={copySummary}>Copy summary</button>
          <button type="button" className="btn" style={{ flex: "1 1 auto" }} onClick={exportAll}>Export</button>
          <button type="button" className="btn" style={{ flex: "1 1 auto" }} onClick={clear}>Clear</button>
        </div>
        <button type="button" className="btn-text" data-testid="debug-report-bug" style={{ alignSelf: "flex-start", marginTop: -8 }} onClick={onReportBug}>Report a bug with this log</button>
      </div>

      <div className="screen-body mono" style={{ gap: 6, fontSize: 12, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
        {tab === "navlog" && navLog.length === 0 && <p className="sub" style={{ fontFamily: "Inter, system-ui, sans-serif" }}>Nothing yet. Run a sync to see each step here as it happens.</p>}
        {tab === "navlog" && navLog.map((entry: any, i: number) => {
          const isNav = entry.phase === "navigate";
          const isExtract = entry.phase === "extract";
          const isPass = entry.phase === "extract_pass";
          const bad = entry.type === "failed" || !!entry.error;
          const good = entry.type === "done" || isExtract;
          const color = bad ? "var(--danger)" : good ? "var(--brand)" : "var(--line-strong)";
          return (
            <div key={i} style={{ padding: "6px 10px", borderLeft: `3px solid ${color}`, background: "var(--bg)", borderRadius: 6, overflowWrap: "anywhere" }}>
              <div className="hstack" style={{ gap: 6, flexWrap: "wrap", color: "var(--ink-2)" }}>
                <span>{new Date(entry.ts).toLocaleTimeString()}</span>
                {entry.platform && <PlatformIcon platform={entry.platform} size={12} />}
                {isNav && <span>step {entry.step}</span>}
                <span className="strong" style={{ color: bad ? "var(--danger-ink)" : "var(--ink)", textTransform: "uppercase" }}>
                  {isNav ? entry.type : isExtract ? "extract done" : isPass ? `pass ${entry.pass}` : entry.phase}
                </span>
                {isPass && <span>{entry.appsThisPass} apps · hasMore={String(entry.hasMore)}</span>}
                {isExtract && <span>{entry.appsFound} total · {entry.passes} passes</span>}
              </div>
              {entry.thinking && <div>{entry.thinking}</div>}
              {entry.selector && <div><span style={{ color: "var(--ink-2)" }}>selector: </span>{entry.selector}</div>}
              {entry.url && <div><span style={{ color: "var(--ink-2)" }}>url: </span>{entry.url}</div>}
              {entry.text && <div><span style={{ color: "var(--ink-2)" }}>type: </span>"{entry.text}"</div>}
              {entry.scrollY && <div><span style={{ color: "var(--ink-2)" }}>scroll: </span>{entry.scrollY}px</div>}
              {entry.reason && <div style={{ color: "var(--danger-ink)" }}>reason: {entry.reason}</div>}
              {entry.pageDescription && <div style={{ color: "var(--brand-ink)" }}>confirmed: {entry.pageDescription}</div>}
              {entry.screenshot && (
                <details style={{ marginTop: 4 }}>
                  <summary style={{ cursor: "pointer", color: "var(--ink-2)" }}>screenshot{entry.pageUrl ? ` · ${entry.pageUrl.slice(0, 50)}` : ""}</summary>
                  <img src={entry.screenshot} alt={`Step ${entry.step} screenshot`} style={{ width: "100%", borderRadius: 6, marginTop: 4, border: "1px solid var(--line)" }} />
                </details>
              )}
              {isPass && entry.newApps?.length > 0 && (
                <div style={{ color: "var(--ink-2)" }}>{entry.newApps.slice(0, 5).join(", ")}{entry.newApps.length > 5 ? ` +${entry.newApps.length - 5} more` : ""}</div>
              )}
              {isExtract && entry.appNames?.length > 0 && (
                <div style={{ color: "var(--ink-2)" }}>{entry.appNames.slice(0, 8).join(", ")}{entry.appNames.length > 8 ? ` +${entry.appNames.length - 8} more` : ""}</div>
              )}
            </div>
          );
        })}

        {tab === "synclog" && syncLog.length === 0 && <p className="sub" style={{ fontFamily: "Inter, system-ui, sans-serif" }}>No sync runs yet.</p>}
        {tab === "synclog" && syncLog.map((log: any, idx: number) => (
          <div key={idx} className="card" style={{ flex: "none" }}>
            <button type="button" className="card-row" aria-expanded={!!expanded[idx]} onClick={() => setExpanded(p => ({ ...p, [idx]: !p[idx] }))} style={{ gap: 8 }}>
              <PlatformIcon platform={log.platform} size={14} />
              <span className="grow strong clip">{platformLabel(log.platform)}</span>
              <span style={{ color: log.finalError ? "var(--danger-ink)" : "var(--ink)" }}>
                {log.buildResult > 0 ? `${log.buildResult} apps` : log.finalError ? "failed" : "0 apps"}
              </span>
              {log.needsLogin && <span className="pill pill-medium">sign-in</span>}
              <span style={{ color: "var(--ink-2)" }}>{log.tier || log.mode}{log.durationMs != null ? ` · ${(log.durationMs / 1000).toFixed(1)}s` : ""}</span>
              <ChevronRight size={14} color="var(--ink-3)" aria-hidden style={{ flex: "none", transform: expanded[idx] ? "rotate(90deg)" : "none" }} />
            </button>
            {expanded[idx] && (
              <div style={{ padding: "8px 14px 12px", overflowWrap: "anywhere" }}>
                <div style={{ color: "var(--ink-2)" }}>{new Date(log.timestamp).toLocaleString()}</div>
                {log.settingsUrl && <div><span style={{ color: "var(--ink-2)" }}>target: </span>{log.settingsUrl}</div>}
                {(log.pageTotal != null || log.appsFound != null) && (
                  <div>found {log.appsFound ?? log.buildResult}{log.pageTotal ? ` of ${log.pageTotal} advertised` : ""} apps</div>
                )}
                {log.fallbackReason && <div><span style={{ color: "var(--ink-2)" }}>fallback: </span>{log.fallbackReason}</div>}
                {log.scraperInput && <div><span style={{ color: "var(--ink-2)" }}>page: </span>{log.scraperInput.url} · {log.scraperInput.title} · {log.scraperInput.readyState}</div>}
                {log.scraperRaw && <pre style={{ margin: "6px 0", whiteSpace: "pre-wrap", maxHeight: 180, overflowY: "auto", background: "var(--bg)", padding: 8, borderRadius: 6 }}>{JSON.stringify(log.scraperRaw, null, 2)}</pre>}
                {log.scraperError && <div style={{ color: "var(--danger-ink)" }}>error: {log.scraperError}</div>}
                {log.finalError && <div style={{ color: "var(--danger-ink)" }}>final: {log.finalError}</div>}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

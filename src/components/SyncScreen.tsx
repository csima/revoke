import { Check, Loader2, RefreshCw, Sparkles } from "lucide-react";
import type { SyncResult } from "../lib/types";
import { PlatformIcon, platformLabel, plural } from "./shared";

/** One platform's place in a sync run. `queued` rows have not started; `skipped` rows were stopped before they did. */
export type SyncRow = SyncResult & { pending?: boolean; queued?: boolean; skipped?: boolean };
export type NavStatus = { platform: string; step: number; thinking: string; actionType: string };

function rowState(r: SyncRow): "pending" | "skipped" | "needs-login" | "wrong-page" | "error" | "ok" {
  if (r.pending) return "pending";
  if (r.skipped) return "skipped";
  if (r.needsLogin) return "needs-login";
  if (r.wrongPage) return "wrong-page";
  if (r.error) return "error";
  return "ok";
}

export function SyncScreen({ rows, navStatus, stopping, onDone, onHide, onStop, onRetry }: {
  rows: SyncRow[];
  navStatus: NavStatus | null;
  stopping: boolean;
  onDone: () => void;
  onHide: () => void;
  onStop: () => void;
  onRetry: (platform: string) => void;
}) {
  const allDone = rows.length > 0 && rows.every(r => !r.pending);
  const finished = rows.filter(r => !r.pending).length;
  const found = rows.reduce((n, r) => n + (rowState(r) === "ok" ? r.synced || 0 : 0), 0);
  const needLogin = rows.filter(r => rowState(r) === "needs-login");
  const failed = rows.filter(r => ["wrong-page", "error"].includes(rowState(r)));
  const partial = rows.filter(r => rowState(r) === "ok" && r.notice);
  const partialNote = partial.length
    ? `${partial.map(r => platformLabel(r.platform)).join(", ")} ${partial.length === 1 ? "was" : "were"} read in part — see the note below.`
    : "";
  const queued = rows.some(r => r.pending && r.queued);
  const pct = rows.length ? Math.round((finished / rows.length) * 100) : 0;

  const summary = !allDone
    ? "Revoke reads each platform's settings page. Facebook opens visibly for pagination; leave Chrome and its tab active until scanning finishes. Nothing is changed."
    : needLogin.length || failed.length
      ? [
          needLogin.length ? `${needLogin.map(r => platformLabel(r.platform)).join(", ")} need${needLogin.length === 1 ? "s" : ""} sign-in or account verification first.` : "",
          failed.length ? `${failed.map(r => platformLabel(r.platform)).join(", ")} couldn't be read.` : "",
          "Fix those, then retry just that platform.",
          partialNote,
        ].filter(Boolean).join(" ")
      : partialNote || "Every platform was read.";

  return (
    <div className="screen" data-testid="sync-overlay" data-all-done={allDone ? "true" : "false"} style={{ zIndex: 200 }}>
      <div className="screen-top">
        <div className="stack" style={{ gap: 6 }}>
          <h1 className="h1 num">{plural(found, "app")} found{allDone ? "" : " so far"}</h1>
          <p className="sub">{summary}</p>
        </div>
        <div className="hstack tiny" style={{ gap: 10 }}>
          <span className="bar" aria-hidden><span style={{ width: `${pct}%` }} /></span>
          <span className="num">{finished} of {rows.length}</span>
        </div>
        {navStatus && (
          <div className="ticker">
            <span className="hstack strong" style={{ gap: 6, color: "var(--ink)" }}>
              <Sparkles size={13} aria-hidden /> Gemini is reading {platformLabel(navStatus.platform)} · step {navStatus.step}
            </span>
            <span className="clip">{navStatus.thinking || "Thinking…"}</span>
          </div>
        )}
      </div>

      <div className="screen-body" style={{ gap: 0, paddingTop: 8 }}>
        {rows.map(r => {
          const state = rowState(r);
          const label = platformLabel(r.platform);
          const scanning = state === "pending" && !r.queued;
          return (
            <div key={r.platform} className="job" data-testid={`sync-row-${r.platform}`} data-state={state}
              data-phase={state === "pending" ? (r.queued ? "queued" : "scanning") : state}
              data-synced={state === "ok" ? r.synced : ""}>
              <div className="hstack" style={{ gap: 12, minHeight: 44 }}>
                <PlatformIcon platform={r.platform} size={22} />
                <div className="grow stack" style={{ gap: 2 }}>
                  <span className="row-title">{label}</span>
                  <span className="small">
                    {scanning && "Reading the app list…"}
                    {state === "pending" && r.queued && "Queued"}
                    {state === "skipped" && "Not synced — stopped"}
                    {state === "ok" && `${plural(r.synced, "app")} found`}
                    {state === "needs-login" && "Sign-in or account verification is required before this list can be read"}
                    {state === "wrong-page" && `Landed on ${r.pageTitle ? `"${r.pageTitle}"` : "an unexpected page"}`}
                    {state === "error" && (r.error || "Couldn't read this platform")}
                  </span>
                </div>
                {scanning && <Loader2 size={18} className="spin" color="var(--brand)" aria-label="Scanning" />}
                {state === "ok" && (
                  <>
                    <Check size={18} color="var(--brand)" aria-hidden />
                    <button type="button" className="btn-icon" data-testid={`sync-refresh-${r.platform}`}
                      aria-label={`Sync ${label} again`} title={`Sync ${label} again`} onClick={() => onRetry(r.platform)}>
                      <RefreshCw size={16} aria-hidden />
                    </button>
                  </>
                )}
                {(state === "wrong-page" || state === "error" || state === "skipped") && (
                  <button type="button" className="btn" data-testid={`sync-refresh-${r.platform}`} onClick={() => onRetry(r.platform)}>
                    {state === "skipped" ? "Sync" : "Retry"}
                  </button>
                )}
              </div>
              {state === "needs-login" && (
                <div className="hstack" style={{ gap: 8 }}>
                  <button type="button" className="btn btn-ink grow"
                    onClick={() => { void chrome.tabs.create({ url: r.loginUrl!, active: true }); }}>Sign in to {label}</button>
                  <button type="button" className="btn" data-testid={`sync-refresh-${r.platform}`} onClick={() => onRetry(r.platform)}>Retry</button>
                </div>
              )}
              {state === "ok" && r.notice && (
                <div className="stack" style={{ gap: 8 }} data-testid={`sync-notice-${r.platform}`}>
                  <p className="small">{r.notice}</p>
                  {r.noticeUrl && (
                    <button type="button" className="btn"
                      onClick={() => { void chrome.tabs.create({ url: r.noticeUrl!, active: true }); }}>Open it on {label}</button>
                  )}
                </div>
              )}
              {state === "wrong-page" && (
                <p className="small">A two-step prompt, CAPTCHA or redirect got in the way. Open {label}, finish any prompts, then retry.</p>
              )}
            </div>
          );
        })}
      </div>

      <div className="screen-footer">
        {allDone ? (
          <button type="button" className="btn btn-lg btn-primary" data-testid="sync-done" onClick={onDone}>
            {found > 0 ? "See what's found" : "Done"}
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-lg" data-testid="sync-hide" onClick={onHide}>Keep syncing in the background</button>
            {queued && (
              <button type="button" className="btn-text ink" data-testid="sync-stop" style={{ alignSelf: "center" }} disabled={stopping} onClick={onStop}>
                {stopping ? "Stopping after this platform…" : "Stop after this platform"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

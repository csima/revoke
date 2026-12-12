import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2 } from "lucide-react";
import type { AppEntry } from "../lib/types";
import { AppIcon, KIND_LABELS, platformLabel, plural } from "./shared";

export type RevokeJob = {
  app: AppEntry;
  status: "pending" | "revoking" | "done" | "failed";
  error?: string;
  detail?: string;
};

// ── Confirmation sheet ──────────────────────────────────────────────────────
// Revoking is irreversible from here (the user would have to authorize the app
// again), so nothing is sent to a platform until the exact list is confirmed.
export function ConfirmSheet({ apps, selectable, onCancel, onConfirm }: {
  apps: AppEntry[];
  /** Reviewing a whole group: each app can be unticked before confirming. */
  selectable: boolean;
  onCancel: () => void;
  onConfirm: (apps: AppEntry[]) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(apps.map(a => a.id)));
  // The sheet opens under the pointer that just pressed a Revoke control. Its
  // red button can sit exactly there, so the second click of a double-click
  // would confirm before anything was read. The confirm button therefore
  // ignores clicks for a moment after the sheet appears.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), 800);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onCancel(); } };
    document.addEventListener("keydown", onKey, true);
    return () => { clearTimeout(t); document.removeEventListener("keydown", onKey, true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const chosen = apps.filter(a => picked.has(a.id));
  const one = apps.length === 1;
  const hasInstall = chosen.some(a => a.kind === "github-app-installation");
  const hasChrome = chosen.some(a => a.platform === "chrome");
  const toggle = (id: string) => setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="backdrop" data-testid="revoke-confirm" role="dialog" aria-modal="true" aria-label="Confirm revoke"
      onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="sheet">
        <span className="grabber" aria-hidden />
        <div className="stack" style={{ gap: 6 }}>
          <h1 className="h2">{one ? `Revoke ${apps[0].name}?` : `Revoke ${plural(chosen.length, "app")}?`}</h1>
          <p className="sub">
            Revoke opens {one ? "the platform's" : "each platform's"} settings page and removes {one ? "it" : "them"} there
            {hasInstall ? " (an installed GitHub App is uninstalled)" : ""}{hasChrome ? "; Chrome asks before it uninstalls an extension" : ""}.
            {" "}This can't be undone from here — you would have to {hasInstall ? "authorize or install" : "authorize"} {one ? "it" : "them"} again.
          </p>
        </div>
        <div className="sheet-list">
          {apps.map(a => {
            const sub = [platformLabel(a.platform), a.kind && a.kind !== "oauth" ? KIND_LABELS[a.kind] : "", a.accountEmail || ""].filter(Boolean).join(" · ");
            const body = (
              <>
                <AppIcon iconUrl={a.iconUrl} name={a.name} size={32} />
                <span className="grow stack" style={{ gap: 2 }}>
                  <span className="row-title clip">{a.name}</span>
                  <span className="small clip">{sub}</span>
                </span>
              </>
            );
            return selectable ? (
              <label key={a.id} className="sheet-item" data-testid="revoke-confirm-item" data-app-name={a.name}
                data-picked={picked.has(a.id) ? "true" : "false"} style={{ cursor: "pointer" }}>
                {body}
                <input type="checkbox" data-testid="revoke-confirm-pick" aria-label={`Revoke ${a.name}`}
                  checked={picked.has(a.id)} onChange={() => toggle(a.id)} />
              </label>
            ) : (
              <div key={a.id} className="sheet-item" data-testid="revoke-confirm-item" data-app-name={a.name}>{body}</div>
            );
          })}
        </div>
        <div className="stack" style={{ gap: 8 }}>
          <button type="button" className="btn btn-lg btn-danger" data-testid="revoke-confirm-ok"
            disabled={!armed || chosen.length === 0} data-armed={armed ? "true" : "false"}
            onClick={() => { if (armed && chosen.length) onConfirm(chosen); }}>
            {one ? "Revoke" : `Revoke ${plural(chosen.length, "app")}`}
          </button>
          <button type="button" className="btn btn-lg" data-testid="revoke-confirm-cancel" autoFocus onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ── Progress ────────────────────────────────────────────────────────────────
function doneText(job: RevokeJob): string {
  const d = job.detail || "";
  if (/disabled/i.test(d)) return "Disabled — Chrome policy blocks uninstalling it";
  if (/already removed/i.test(d)) return "Already removed there";
  if (/verified gone|only app/i.test(d)) return "Verified gone";
  if (job.app.platform === "chrome") return "Uninstalled";
  return "Revoked";
}

export function RevokeScreen({ jobs, onClose, onHide, onRetry }: {
  jobs: RevokeJob[];
  onClose: () => void;
  onHide: () => void;
  onRetry: (id: string) => void;
}) {
  const total = jobs.length;
  const okCount = jobs.filter(j => j.status === "done").length;
  const failCount = jobs.filter(j => j.status === "failed").length;
  const finished = okCount + failCount;
  const allDone = total > 0 && finished === total;
  const current = jobs.find(j => j.status === "revoking");
  const pct = total ? Math.round((finished / total) * 100) : 0;

  const headline = total === 1
    ? (jobs[0].status === "done" ? `${jobs[0].app.name} is gone` : jobs[0].status === "failed" ? `${jobs[0].app.name} wasn't revoked` : `Revoking ${jobs[0].app.name}`)
    : `${okCount} of ${total} gone${failCount ? `, ${failCount} need${failCount === 1 ? "s" : ""} you` : ""}`;
  const sub = current
    ? current.app.platform === "chrome"
      ? `Waiting for Chrome to confirm ${current.app.name}.`
      : `Removing ${current.app.name} on its ${platformLabel(current.app.platform)} settings page, then checking that it's gone. This can take a moment.`
    : allDone
      ? failCount ? "Nothing is marked revoked unless the platform's own list confirms it." : "Each one was checked against the platform's own list."
      : "Getting ready…";

  return (
    <div className="screen" data-testid="revoke-overlay" data-all-done={allDone ? "true" : "false"} style={{ zIndex: 200 }}>
      <div className="screen-top">
        <div className="stack" style={{ gap: 6 }}>
          <h1 className="h1" style={{ overflowWrap: "anywhere" }}>{headline}</h1>
          <p className="sub">{sub}</p>
        </div>
        <div className="hstack tiny" style={{ gap: 10 }}>
          <span className="bar" aria-hidden><span style={{ width: `${pct}%` }} /></span>
          <span className="num" data-testid="revoke-progress">{finished} of {total}</span>
        </div>
      </div>

      <div className="screen-body" style={{ gap: 0, paddingTop: 8 }}>
        {jobs.map(j => {
          const label = platformLabel(j.app.platform);
          const signIn = j.status === "failed" && /sign in/i.test(j.error || "") && j.app.revokeUrl;
          return (
            <div key={j.app.id} className="job" data-testid={`revoke-row-${j.app.id}`} data-status={j.status}>
              <div className="hstack" style={{ gap: 12, minHeight: 44 }}>
                <AppIcon iconUrl={j.app.iconUrl} name={j.app.name} />
                <div className="grow stack" style={{ gap: 2 }}>
                  <span className="row-title clip">{j.app.name}</span>
                  <span className="small clip">
                    {label}
                    {j.status === "pending" && " · Queued"}
                    {j.status === "revoking" && " · Revoking…"}
                    {j.status === "done" && ` · ${doneText(j)}`}
                    {j.status === "failed" && " · Not revoked"}
                  </span>
                </div>
                {j.status === "revoking" && <Loader2 size={18} className="spin" color="var(--brand)" aria-hidden />}
                {j.status === "done" && <Check size={18} color="var(--brand)" aria-hidden />}
                {j.status === "failed" && <AlertTriangle size={18} color="var(--danger)" aria-hidden />}
              </div>
              {j.status === "failed" && (
                <>
                  <p className="small" title={j.error || "Revoke failed"} style={{ color: "var(--danger-ink)" }}>{j.error || "Revoke failed"}</p>
                  <div className="hstack" style={{ gap: 8 }}>
                    {signIn && (
                      <button type="button" className="btn btn-ink grow"
                        onClick={() => { void chrome.tabs.create({ url: j.app.revokeUrl!, active: true }); }}>Sign in to {label}</button>
                    )}
                    <button type="button" className={`btn${signIn ? "" : " grow"}`} data-testid={`revoke-retry-${j.app.id}`}
                      disabled={!!current} onClick={() => onRetry(j.app.id)}>Try again</button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      <div className="screen-footer">
        {allDone
          ? <button type="button" className="btn btn-lg btn-primary" data-testid="revoke-done" onClick={onClose}>Done</button>
          : <button type="button" className="btn btn-lg" data-testid="revoke-hide" onClick={onHide}>Keep running in the background</button>}
      </div>
    </div>
  );
}

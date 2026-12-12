import { useEffect, useState } from "react";
import { ChevronLeft, ExternalLink, Loader2 } from "lucide-react";
import type { AppEntry } from "../lib/types";
import { rankScopes } from "../lib/risk";
import {
  AppIcon, ENRICHABLE, KIND_LABELS, PlatformIcon, RISK_META, RiskPill,
  canRevokeApp, platformLabel, revokeActionLabel, riskKey,
} from "./shared";

export type EnrichResult = { scopes: string[]; riskLevel: string; authorizedDate: string | null; enriched: boolean; error?: string };

const SCOPE_LABEL: Record<string, string> = { high: "Sensitive", medium: "Moderate", low: "Basic" };

function shortDate(value: string | null | undefined): string | null {
  if (!value) return null;
  // A bare date ("2024-03-12") has no time zone: read it as that calendar day everywhere.
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (!dateOnly && !/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", ...(dateOnly ? { timeZone: "UTC" } : {}) });
}

export function Detail({ app, onClose, onRevoke, onUpdateNotes, onUpdateRisk, onEnrich }: {
  app: AppEntry;
  onClose: () => void;
  onRevoke: (a: AppEntry) => void;
  onUpdateNotes: (id: string, notes: string) => void;
  onUpdateRisk: (id: string, level: string) => void;
  onEnrich: (a: AppEntry) => Promise<EnrichResult>;
}) {
  const [notes, setNotes] = useState(app.notes || "");
  const [liveScopes, setLiveScopes] = useState<string[] | null>(app.scopes.length ? app.scopes : null);
  const [liveRisk, setLiveRisk] = useState<string>(app.riskLevel);
  const [liveDate, setLiveDate] = useState<string | null>(app.authorizedDate || null);
  const [enriching, setEnriching] = useState(false);

  // Follow the stored level when it changes underneath the open screen
  // (manual rating, back to automatic, a sync).
  useEffect(() => { setLiveRisk(app.riskLevel); }, [app.riskLevel]);
  useEffect(() => { setNotes(app.notes || ""); }, [app.notes]);

  // Fetch real permissions on open when the list-page sync didn't capture them.
  useEffect(() => {
    let cancelled = false;
    const needsScopes = app.scopes.length === 0;
    const needsDate = app.platform === "google" && !app.authorizedDate;
    if ((needsScopes || needsDate) && ENRICHABLE.has(app.platform)) {
      if (needsScopes) setEnriching(true);
      onEnrich(app)
        .then(res => {
          if (cancelled) return;
          if (res.scopes?.length) { setLiveScopes(res.scopes); if (!app.riskOverride) setLiveRisk(res.riskLevel); }
          if (res.authorizedDate) setLiveDate(res.authorizedDate);
        })
        .catch(() => {})
        .finally(() => { if (!cancelled) setEnriching(false); });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.id]);

  const platform = platformLabel(app.platform);
  const scopes = rankScopes(liveScopes ?? app.scopes);
  const sensitive = scopes.filter(s => s.level === "high").length;
  const risk = riskKey(liveRisk);
  const dirty = notes !== (app.notes || "");
  const revocable = canRevokeApp(app);

  const facts: [string, string][] = [];
  if (liveDate) facts.push(["Connected", shortDate(liveDate)!]);
  else if (app.firstSeen) facts.push(["First seen", shortDate(app.firstSeen)!]);
  facts.push(["Last used", app.lastUsed || app.lastUsedRaw || `Not shown by ${platform}`]);
  if (app.accountEmail) facts.push(["Account", app.accountEmail]);
  facts.push(["Type", app.platform === "chrome" ? "Chrome extension" : (app.kind && KIND_LABELS[app.kind]) || "Connected app"]);
  if (app.version) facts.push(["Version", app.version]);

  return (
    <div className="screen" style={{ zIndex: 100 }}>
      <div style={{ padding: "8px 6px 0" }}>
        <button type="button" className="back" data-testid="detail-close" autoFocus onClick={onClose}>
          <ChevronLeft size={18} aria-hidden /> All apps
        </button>
      </div>

      <div className="screen-body">
        <div className="hstack" style={{ gap: 12, alignItems: "flex-start" }}>
          <AppIcon iconUrl={app.iconUrl} name={app.name} size={48} />
          <div className="grow stack" style={{ gap: 4 }}>
            <h1 className="h2" style={{ overflowWrap: "anywhere" }}>{app.name}</h1>
            <div className="hstack small" style={{ gap: 6 }}>
              <PlatformIcon platform={app.platform} size={13} />
              <span className="clip">{platform}{app.accountEmail ? ` · ${app.accountEmail}` : ""}</span>
            </div>
          </div>
        </div>

        <div className="hstack" style={{ gap: 6, flexWrap: "wrap" }}>
          <span data-testid="detail-risk" data-risk={liveRisk} style={{ display: "inline-flex" }}><RiskPill level={liveRisk} /></span>
          {app.status === "revoked" && <span className="pill pill-quiet">Revoked</span>}
          {app.status === "disabled" && <span className="pill pill-quiet">Disabled</span>}
          {app.riskOverride && <span className="pill pill-unknown">Rated by you</span>}
        </div>

        {app.description && <p className="sub">{app.description}</p>}

        {risk === "high" && (
          <div className="note note-danger">
            <strong>Why this is high risk</strong>
            <span>
              {sensitive > 0
                ? `${sensitive} of its ${scopes.length} permission${scopes.length === 1 ? "" : "s"} can change, send, delete or administer things in your account.`
                : app.riskOverride
                  ? "You rated this app high yourself."
                  : "Its permissions reach sensitive parts of your account."}
            </span>
          </div>
        )}
        {risk === "unknown" && (
          <div className="note note-plain" data-testid="risk-unknown-hint">
            <strong style={{ color: "var(--ink)" }}>Not rated yet</strong>
            <span>Revoke couldn't read this app's permissions, so it hasn't been rated. Set a level yourself below if you know what it can access.</span>
          </div>
        )}

        <section className="stack" style={{ gap: 6 }}>
          <h2 className="label">What it can do{scopes.length > 0 ? ` · ${scopes.length}` : ""}</h2>
          {enriching ? (
            <div className="hstack sub" style={{ gap: 8, minHeight: 44 }}>
              <Loader2 size={15} className="spin" aria-hidden /> Reading permissions from {platform}…
            </div>
          ) : scopes.length > 0 ? (
            <div className="stack">
              {scopes.map((s, i) => (
                <div key={i} className="scope">
                  <span className="dot" aria-hidden style={RISK_META[riskKey(s.level)].dot} />
                  <span className="grow" style={{ overflowWrap: "anywhere" }}>{s.scope}</span>
                  <span className="tiny" style={s.level === "high" ? { color: "var(--danger-ink)", fontWeight: 600 } : undefined}>{SCOPE_LABEL[s.level] || "Moderate"}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="sub">
              {ENRICHABLE.has(app.platform)
                ? "No permission details found yet."
                : `${platform} doesn't list this app's permissions on its settings page.`}
            </p>
          )}
        </section>

        <dl className="facts">
          {facts.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
        </dl>

        <section className="stack" style={{ gap: 8 }}>
          <h2 className="label">Risk level</h2>
          <div className="segments" role="group" aria-label="Risk level">
            <button type="button" data-testid="risk-set-auto" aria-pressed={!app.riskOverride}
              onClick={() => { if (app.riskOverride) onUpdateRisk(app.id, "auto"); }}>Auto</button>
            {(["low", "medium", "high"] as const).map(level => (
              <button key={level} type="button" data-testid={`risk-set-${level}`}
                aria-pressed={!!app.riskOverride && liveRisk === level}
                onClick={() => { setLiveRisk(level); onUpdateRisk(app.id, level); }}>{level}</button>
            ))}
          </div>
          {app.riskOverride
            ? <p className="small" data-testid="risk-manual-hint">Set by you. Choose Auto to go back to the rating from its permissions.</p>
            : <p className="small">{risk === "unknown" ? "Auto can't rate it without permissions." : "Set from its permissions."}</p>}
        </section>

        <section className="stack" style={{ gap: 8 }}>
          <label className="label" htmlFor="detail-notes">Your note</label>
          <textarea id="detail-notes" data-testid="detail-notes" className="field" rows={2} value={notes}
            placeholder="Why you keep it, who set it up…" onChange={e => setNotes(e.target.value)} />
          {dirty && (
            <div className="hstack" style={{ gap: 8 }}>
              <button type="button" className="btn btn-primary grow" data-testid="detail-notes-save"
                onClick={() => onUpdateNotes(app.id, notes.trim())}>Save note</button>
              <button type="button" className="btn" data-testid="detail-notes-cancel"
                onClick={() => setNotes(app.notes || "")}>Cancel</button>
            </div>
          )}
        </section>
      </div>

      <div className="screen-footer">
        {revocable ? (
          <>
            <button type="button" className="btn btn-lg btn-danger" data-testid="detail-revoke" onClick={() => onRevoke(app)}>
              {revokeActionLabel(app)}
            </button>
            <p className="small" style={{ textAlign: "center" }}>
              {app.platform === "chrome" ? "Chrome asks you to confirm before it is removed." : "You confirm on the next step. Nothing is removed yet."}
            </p>
          </>
        ) : (
          <p className="sub" style={{ textAlign: "center", padding: "6px 0" }}>
            {app.platform === "chrome" && app.status === "disabled" ? "This extension is disabled." : "Access is already revoked."}
          </p>
        )}
        {app.revokeUrl && (
          <button type="button" className="btn-text" style={{ alignSelf: "center" }}
            onClick={() => { void chrome.tabs.create({ url: app.revokeUrl!, active: true }); }}>
            Open in {platform} settings <ExternalLink size={14} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import type { AppEntry, AuditEntry, SyncResult, AccountConfig, Settings as StoredSettings } from "../lib/types";
import { accountKey } from "../lib/merge";
import { buildDebugSummary, DEFAULT_BUG_REPORT_EMAIL } from "../lib/bug-report";
import { BugReportModal } from "./BugReportModal";
import {
  Shield, AlertTriangle, CheckCircle2, RefreshCw, Ban, RotateCcw,
  Search, X, History, Lock, Globe, Loader2, Check, Settings,
  Eye, EyeOff, Sparkles, Mail, Bug, HelpCircle, ChevronRight
} from "lucide-react";

// ── msg helper ────────────────────────────────────────────────────────────────
function msg<T = any>(type: string, extra: object = {}): Promise<T> {
  return chrome.runtime.sendMessage({ type, ...extra });
}

/** Chrome extensions use uninstall (active or disabled); OAuth apps use revoke when active. */
function canRevokeApp(app: AppEntry): boolean {
  if (app.status === "revoked") return false;
  if (app.platform === "chrome") return app.status === "active" || app.status === "disabled";
  return app.status === "active";
}

type RevokeOutcome = { ok: boolean; error?: string; detail?: string };

/**
 * Uninstall a Chrome extension from the side panel, where the user's click
 * happened: Chrome may refuse to let a background worker uninstall another
 * extension without a user gesture. Chrome shows its own confirmation dialog.
 * The background records the result once Chrome agrees the extension is gone.
 */
async function uninstallChromeExtension(app: AppEntry): Promise<RevokeOutcome> {
  const extId = app.externalId || (app.id.startsWith("chrome_") ? app.id.slice("chrome_".length) : "");
  if (!extId) return { ok: false, error: "Missing Chrome extension ID — sync Chrome again." };
  if (extId === chrome.runtime.id) return { ok: false, error: "Revoke can't uninstall itself here." };

  // Already removed in Chrome: the background records that without a dialog.
  const installed = await chrome.management.get(extId).then(() => true, () => false);
  if (!installed) return msg<RevokeOutcome>("REVOKE_APP", { app });

  try {
    await chrome.management.uninstall(extId, { showConfirmDialog: true });
  } catch (e: any) {
    const m = e?.message || String(e);
    // The user dismissing Chrome's dialog is a decision, not a failure to fix.
    if (/cancel/i.test(m)) return { ok: false, error: "Uninstall cancelled." };
    // Policy-installed extensions cannot be removed; the background disables them instead.
    if (/not removable|cannot uninstall|policy|admin/i.test(m)) return msg<RevokeOutcome>("REVOKE_APP", { app });
    void chrome.tabs.create({ url: `chrome://extensions/?id=${extId}`, active: true });
    return { ok: false, error: `${m} Opened Chrome Extensions — remove it there.` };
  }
  return msg<RevokeOutcome>("MARK_CHROME_REVOKED", { app });
}

function revokeActionLabel(app: AppEntry): string {
  return app.platform === "chrome" ? "Uninstall Extension" : "Revoke Access";
}

/** Save a partial settings object. The background merges it over what is stored,
 *  so one section saving can never erase another section's fields. */
async function saveSettingsPatch(patch: Partial<StoredSettings>): Promise<void> {
  try {
    const res = await msg<{ ok?: boolean; error?: string }>("SAVE_SETTINGS", { settings: patch });
    if (res?.ok) return;
  } catch { /* service worker unavailable — fall through to a direct merge */ }
  const { settings = {} } = await chrome.storage.local.get({ settings: {} });
  await chrome.storage.local.set({ settings: { ...settings, ...patch } });
}

/** Short label for the account an app belongs to (only shown when a platform has several). */
function accountLabel(app: AppEntry): string {
  return app.accountEmail || (accountKey(app) ? `account ${app.accountIndex! + 1}` : "default account");
}

const KIND_LABELS: Record<string, string> = {
  "oauth": "OAuth app",
  "github-app-authorization": "GitHub App (authorized)",
  "github-app-installation": "GitHub App (installed)",
};

const RISK_ORDER: Record<string, number> = { high: 0, medium: 1, unknown: 2, low: 3 };

// ── Platform config ───────────────────────────────────────────────────────────
const PLATFORMS: Record<string, { label: string; color: string }> = {
  all: { label: "All Platforms", color: "#1f2937" },
  google: { label: "Google", color: "#4285f4" },
  github: { label: "GitHub", color: "#1f2937" },
  chrome: { label: "Chrome", color: "#fbbc05" },
  linkedin: { label: "LinkedIn", color: "#0a66c2" },
  facebook: { label: "Facebook", color: "#1877f2" },
  microsoft: { label: "Microsoft", color: "#00a4ef" },
  x: { label: "X", color: "#000000" },
  discord: { label: "Discord", color: "#5865F2" },
};

function PlatformIcon({ platform, size = 14 }: { platform: string; size?: number }) {
  const s = size;
  switch (platform) {
    case "google": return (<svg width={s} height={s} viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>);
    case "github": return (<svg width={s} height={s} viewBox="0 0 24 24" fill="#1f2937"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844a9.59 9.59 0 012.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"/></svg>);
    case "chrome": return (<svg width={s} height={s} viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" fill="#fff"/><circle cx="12" cy="12" r="3" fill="#4285F4"/><path d="M12 8h8.66A10 10 0 003.55 6.5L7.5 13.5A4 4 0 0112 8z" fill="#EA4335"/><path d="M20.66 8H12a4 4 0 013.46 6L19.45 21A10 10 0 0020.66 8z" fill="#FBBC05"/><path d="M15.46 14L11.5 21a10 10 0 01-7.95-14.5L7.5 13.5A4 4 0 0015.46 14z" fill="#34A853"/></svg>);
    case "linkedin": return (<svg width={s} height={s} viewBox="0 0 24 24" fill="#0A66C2"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>);
    case "facebook": return (<svg width={s} height={s} viewBox="0 0 24 24" fill="#1877f2"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>);
    case "microsoft": return (<svg width={s} height={s} viewBox="0 0 24 24"><path fill="#f25022" d="M1 1h10v10H1z"/><path fill="#00a4ef" d="M13 1h10v10H13z"/><path fill="#7fba00" d="M1 13h10v10H1z"/><path fill="#ffb900" d="M13 13h10v10H13z"/></svg>);
    case "x": return (<svg width={s} height={s} viewBox="0 0 24 24" fill="#000"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>);
    case "discord": return (<svg width={s} height={s} viewBox="0 0 24 24" fill="#5865F2"><path d="M20.317 4.37a19.791 19.791 0 00-4.885-1.515.074.074 0 00-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 00-5.487 0 12.64 12.64 0 00-.617-1.25.077.077 0 00-.079-.037A19.736 19.736 0 003.677 4.37a.07.07 0 00-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 00.031.057 19.9 19.9 0 005.993 3.03.078.078 0 00.084-.028 14.09 14.09 0 001.226-1.994.076.076 0 00-.041-.106 13.107 13.107 0 01-1.872-.892.077.077 0 01-.008-.128 10.2 10.2 0 00.372-.292.074.074 0 01.077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 01.078.01c.12.098.246.198.373.292a.077.077 0 01-.006.127 12.299 12.299 0 01-1.873.892.077.077 0 00-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 00.084.028 19.839 19.839 0 006.002-3.03.077.077 0 00.032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 00-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>);
    default: return <Globe size={s} color="#6b7280" />;
  }
}

// ── Sub-components ────────────────────────────────────────────────────────────
function RiskPill({ level }: { level: string }) {
  const cfg = {
    high: { bg: "rgba(239,68,68,0.12)", color: "#dc2626", border: "rgba(239,68,68,0.25)" },
    medium: { bg: "rgba(251,191,36,0.1)", color: "#d97706", border: "rgba(251,191,36,0.25)" },
    low: { bg: "rgba(52,211,153,0.1)", color: "#059669", border: "rgba(52,211,153,0.25)" },
  }[level] || { bg: "rgba(107,114,128,0.1)", color: "#6b7280", border: "rgba(107,114,128,0.2)" };
  // "unknown" = the platform shows no permission data for this app. It is not "low".
  const known = level === "high" || level === "medium" || level === "low";
  return (
    <span data-testid="risk-pill" data-level={known ? level : "unknown"}
      title={known ? `${level} risk` : "Risk unknown — this platform doesn't list the app's permissions"}
      style={{ background: cfg.bg, color: cfg.color, border: `1px solid ${cfg.border}`, borderRadius: 4, padding: "2px 6px", fontSize: 10, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3 }}>
      {level === "high" || level === "medium" ? <AlertTriangle size={9} /> : level === "low" ? <CheckCircle2 size={9} /> : <HelpCircle size={9} />}
      {known ? level : "unknown"}
    </span>
  );
}

function StatusPill({ status }: { status: string }) {
  const cfg = {
    active: { bg: "rgba(20,184,166,0.1)", color: "#0d9488", border: "rgba(20,184,166,0.2)" },
    revoked: { bg: "rgba(107,114,128,0.1)", color: "#6b7280", border: "rgba(107,114,128,0.2)" },
    disabled: { bg: "rgba(107,114,128,0.1)", color: "#6b7280", border: "rgba(107,114,128,0.2)" },
  }[status] || { bg: "rgba(107,114,128,0.1)", color: "#6b7280", border: "rgba(107,114,128,0.2)" };
  return <span style={{ background: cfg.bg, color: cfg.color, border: `1px solid ${cfg.border}`, borderRadius: 4, padding: "2px 6px", fontSize: 10, fontWeight: 600 }}>{status}</span>;
}

function AppIconEl({ iconUrl, name }: { iconUrl: string | null; name: string }) {
  const [err, setErr] = useState(false);
  if (iconUrl && !err) return <img src={iconUrl} alt={name} style={{ width: 28, height: 28, borderRadius: 5, objectFit: "cover", flexShrink: 0 }} onError={() => setErr(true)} />;
  return <div style={{ width: 28, height: 28, borderRadius: 5, background: "#eaedf1", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, color: "#6b7280", flexShrink: 0 }}>{name.slice(0, 2).toUpperCase()}</div>;
}

// Platforms whose per-app permissions can be fetched on demand (detail pages).
const ENRICHABLE = new Set(["google", "microsoft"]);

// ── Detail drawer ─────────────────────────────────────────────────────────────
function DetailDrawer({ app, onClose, onRevoke, onUpdateNotes, onUpdateRisk, onEnrich }: {
  app: AppEntry;
  onClose: () => void;
  onRevoke: (a: AppEntry) => void;
  onUpdateNotes: (id: string, notes: string) => void;
  onUpdateRisk: (id: string, level: string) => void;
  onEnrich: (a: AppEntry) => Promise<{ scopes: string[]; riskLevel: string; authorizedDate: string | null; enriched: boolean; error?: string }>;
}) {
  const [notes, setNotes] = useState(app.notes || "");
  const [editNotes, setEditNotes] = useState(false);
  const [liveScopes, setLiveScopes] = useState<string[] | null>(app.scopes.length ? app.scopes : null);
  const [liveRisk, setLiveRisk] = useState(app.riskLevel);
  const [liveDate, setLiveDate] = useState<string | null>(app.authorizedDate || null);
  const [enriching, setEnriching] = useState(false);

  // Follow the stored level when it changes underneath the open drawer
  // (manual rating, "Use automatic rating", a sync).
  useEffect(() => { setLiveRisk(app.riskLevel); }, [app.riskLevel]);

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
          if (res.scopes?.length) { setLiveScopes(res.scopes); if (!app.riskOverride) setLiveRisk(res.riskLevel as any); }
          if (res.authorizedDate) setLiveDate(res.authorizedDate);
        })
        .finally(() => { if (!cancelled) setEnriching(false); });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.id]);

  const scopes = liveScopes ?? app.scopes;

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 100, display: "flex", flexDirection: "column", background: "#ffffff" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px", borderBottom: "1px solid #eaedf1" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <AppIconEl iconUrl={app.iconUrl} name={app.name} />
          <div>
            <div style={{ fontWeight: 600, fontSize: 13 }}>{app.name}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 2 }}>
              <PlatformIcon platform={app.platform} size={11} />
              <span style={{ fontSize: 11, color: "#6b7280" }}>{PLATFORMS[app.platform]?.label}</span>
            </div>
          </div>
        </div>
        <button data-testid="detail-close" onClick={onClose} style={{ background: "none", border: "none", color: "#6b7280", cursor: "pointer", padding: 4 }}><X size={16} /></button>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "12px 14px" }}>
        <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
          <StatusPill status={app.status} />
          <span data-testid="detail-risk" data-risk={liveRisk}><RiskPill level={liveRisk} /></span>
        </div>

        {app.description && <p style={{ fontSize: 12, color: "#64748b", marginBottom: 12 }}>{app.description}</p>}

        {/* Meta */}
        <div style={{ fontSize: 11, marginBottom: 14, display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px" }}>
          {app.accountEmail && <><span style={{ color: "#6b7280" }}>Account</span><span>{app.accountEmail}</span></>}
          {app.kind && <><span style={{ color: "#6b7280" }}>Type</span><span>{KIND_LABELS[app.kind] || app.kind}</span></>}
          {liveDate && <><span style={{ color: "#6b7280" }}>Authorized</span><span>{liveDate}</span></>}
          {app.lastUsed && <><span style={{ color: "#6b7280" }}>Last used</span><span>{app.lastUsed}</span></>}
        </div>

        {/* Permissions */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "#6b7280", marginBottom: 6, display: "flex", alignItems: "center", gap: 4 }}>
            <Lock size={10} /> Permissions{scopes.length > 0 ? ` (${scopes.length})` : ""}
          </div>
          {enriching ? (
            <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px", background: "#f1f3f5", borderRadius: 6, fontSize: 11, color: "#6b7280" }}>
              <Loader2 size={13} style={{ animation: "spin 1s linear infinite" }} /> Loading permissions from {PLATFORMS[app.platform]?.label}…
            </div>
          ) : scopes.length > 0 ? (
            scopes.map((s, i) => (
              <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 6, padding: "6px 8px", background: "#f1f3f5", borderRadius: 5, marginBottom: 3, fontSize: 11, color: "#1f2937" }}>
                <span style={{ width: 4, height: 4, borderRadius: "50%", background: "#0d9488", marginTop: 5, flexShrink: 0 }} />
                {s}
              </div>
            ))
          ) : (
            <div style={{ fontSize: 11, color: "#6b7280", padding: "2px 0" }}>
              {ENRICHABLE.has(app.platform)
                ? "No permission details found yet."
                : <>Permission details aren't listed on this page. {app.revokeUrl && <a href={app.revokeUrl} target="_blank" rel="noreferrer" style={{ color: "#0d9488" }}>View on {PLATFORMS[app.platform]?.label}</a>}</>}
            </div>
          )}
        </div>

        {/* Risk level override */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "#6b7280", marginBottom: 6 }}>Risk Level</div>
          {liveRisk === "unknown" && (
            <div data-testid="risk-unknown-hint" style={{ fontSize: 11, color: "#6b7280", marginBottom: 6, lineHeight: 1.4 }}>
              Unknown — Revoke couldn't read this app's permissions, so it hasn't been rated. Set a level yourself if you know what it can access.
            </div>
          )}
          {app.riskOverride && (
            <div data-testid="risk-manual-hint" style={{ fontSize: 11, color: "#6b7280", marginBottom: 6, lineHeight: 1.4 }}>
              Set by you.{" "}
              <button data-testid="risk-set-auto" onClick={() => onUpdateRisk(app.id, "auto")}
                style={{ background: "none", border: "none", padding: 0, color: "#0d9488", fontSize: 11, cursor: "pointer" }}>Use automatic rating</button>
            </div>
          )}
          <div style={{ display: "flex", gap: 5 }}>
            {(["low", "medium", "high"] as const).map(level => (
              <button key={level} data-testid={`risk-set-${level}`} onClick={() => { setLiveRisk(level); onUpdateRisk(app.id, level); }}
                style={{ flex: 1, padding: "5px 0", borderRadius: 5, border: `1px solid ${liveRisk === level ? "#0d9488" : "#d8dde3"}`, background: liveRisk === level ? "rgba(20,184,166,0.1)" : "#f1f3f5", color: liveRisk === level ? "#0d9488" : "#6b7280", fontSize: 11, cursor: "pointer", fontWeight: 600 }}>
                {level}
              </button>
            ))}
          </div>
        </div>

        {/* Notes */}
        <div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "#6b7280" }}>Notes</div>
            <button data-testid="detail-notes-edit" onClick={() => { if (editNotes) setNotes(app.notes || ""); setEditNotes(!editNotes); }} style={{ background: "none", border: "none", color: "#0d9488", fontSize: 11, cursor: "pointer" }}>{editNotes ? "Cancel" : "Edit"}</button>
          </div>
          {editNotes ? (
            <div>
              <textarea data-testid="detail-notes" value={notes} onChange={e => setNotes(e.target.value)}
                style={{ width: "100%", background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 5, padding: 8, color: "#1f2937", fontSize: 11, resize: "vertical", minHeight: 70, fontFamily: "inherit" }} />
              <button data-testid="detail-notes-save" onClick={() => { onUpdateNotes(app.id, notes); setEditNotes(false); }}
                style={{ marginTop: 5, width: "100%", background: "#0d9488", color: "#ffffff", border: "none", borderRadius: 5, padding: "6px 0", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
                Save
              </button>
            </div>
          ) : <p data-testid="detail-notes-text" style={{ fontSize: 11, color: notes ? "#1f2937" : "#6b7280" }}>{notes || "No notes"}</p>}
        </div>
      </div>

      {/* Actions */}
      <div style={{ padding: "10px 14px", borderTop: "1px solid #eaedf1", display: "flex", flexDirection: "column", gap: 6 }}>
        {canRevokeApp(app) ? (
          <button
            data-testid="detail-revoke"
            onClick={() => { onRevoke(app); onClose(); }}
            style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, width: "100%", background: "#dc2626", color: "#fff", border: "none", borderRadius: 6, padding: "9px 0", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
            <Ban size={14} />
            {revokeActionLabel(app)}
          </button>
        ) : (
          <div style={{ textAlign: "center", fontSize: 12, color: "#6b7280", padding: "8px 0" }}>
            {app.platform === "chrome" && app.status === "disabled" ? "Extension disabled" : "Access already revoked"}
          </div>
        )}
        {app.revokeUrl && (
          <a href={app.revokeUrl} target="_blank" rel="noreferrer"
            style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 5, textDecoration: "none", color: "#6b7280", fontSize: 11, padding: "4px 0" }}>
            <PlatformIcon platform={app.platform} size={11} />
            {app.platform === "chrome" ? "Open in Chrome Extensions" : `Also revoke at ${PLATFORMS[app.platform]?.label}`}
          </a>
        )}
      </div>
    </div>
  );
}

// ── Sync progress overlay ──────────────────────────────────────────────────────
function SyncRefreshButton({ platform, onRefresh, label = "Refresh" }: {
  platform: string;
  onRefresh: (platform: string) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      data-testid={`sync-refresh-${platform}`}
      title="Re-sync this platform only"
      onClick={() => onRefresh(platform)}
      style={{
        display: "flex", alignItems: "center", gap: 4,
        background: "transparent", color: "#6b7280",
        border: "1px solid #d8dde3", borderRadius: 4,
        padding: "3px 8px", fontSize: 10, fontWeight: 600, cursor: "pointer",
        flexShrink: 0,
      }}
    >
      <RefreshCw size={11} />
      {label}
    </button>
  );
}

function SyncOverlay({ results, navStatus, onDone, onRetry }: {
  results: (SyncResult & { pending?: boolean })[];
  navStatus: { platform: string; step: number; thinking: string; actionType: string } | null;
  onDone: () => void;
  onRetry: (platform: string) => void;
}) {
  const platforms = results.length > 0
    ? results.map(r => r.platform)
    : Object.keys(PLATFORMS).filter(p => p !== "all");
  const allDone = results.length > 0 && results.every(r => !r.pending);
  const anyRefreshing = results.some(r => r.pending);
  const loginNeeded = results.filter(r => !r.pending && r.needsLogin);

  return (
    <div data-testid="sync-overlay" data-all-done={allDone ? "true" : "false"} style={{ position: "absolute", inset: 0, zIndex: 200, background: "#ffffff", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "14px 14px 12px", borderBottom: "1px solid #eaedf1" }}>
        <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 3 }}>
          {platforms.length === 1 ? `Syncing ${PLATFORMS[platforms[0]]?.label}` : "Syncing Permissions"}
        </div>
        <div style={{ fontSize: 11, color: "#6b7280" }}>
          {platforms.length === 1
            ? "Opening a background tab to scan this platform..."
            : "Opening background tabs to scan each platform..."}
        </div>
      </div>

      {/* Live AI navigation status ticker */}
      {navStatus && (() => {
        const actionIcon: Record<string, string> = {
          click: "👆", type: "⌨️", scroll: "↕️",
          navigate: "→", wait: "⏳", done: "✓", failed: "✗",
        };
        return (
          <div style={{
            margin: "0", padding: "7px 14px",
            background: "rgba(167,139,250,0.06)",
            borderBottom: "1px solid rgba(167,139,250,0.15)",
            display: "flex", alignItems: "flex-start", gap: 8,
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0, paddingTop: 1 }}>
              <Sparkles size={11} color="#7c3aed" style={{ animation: "pulse 1.5s ease-in-out infinite" }} />
              <span style={{ fontSize: 9, fontWeight: 700, color: "#7c3aed", textTransform: "uppercase", letterSpacing: "0.05em" }}>AI</span>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 10, color: "#7c3aed", marginBottom: 1 }}>
                {PLATFORMS[navStatus.platform]?.label} · step {navStatus.step} · {actionIcon[navStatus.actionType] || ""} {navStatus.actionType}
              </div>
              <div style={{
                fontSize: 11, color: "#6d28d9",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              }}>
                {navStatus.thinking || "Thinking..."}
              </div>
            </div>
          </div>
        );
      })()}

      <div style={{ flex: 1, overflowY: "auto" }}>
        {platforms.map(p => {
          const result = results.find(r => r.platform === p);
          const pending = !result || result.pending;
          const isDone = result && !result.pending;
          const needsLogin = isDone && result.needsLogin;
          const wrongPage = isDone && !needsLogin && result.wrongPage;
          const hasError = isDone && !needsLogin && !wrongPage && !!result.error;
          const ok = isDone && !needsLogin && !wrongPage && !hasError;

          return (
            <div key={p} data-testid={`sync-row-${p}`} data-state={pending ? "pending" : needsLogin ? "needs-login" : wrongPage ? "wrong-page" : hasError ? "error" : "ok"} data-synced={ok ? result.synced : ""} style={{
              display: "flex", alignItems: "center", gap: 10,
              padding: "10px 14px",
              borderBottom: "1px solid #f1f3f5",
              background: needsLogin ? "rgba(251,191,36,0.04)" : "transparent",
            }}>
              <PlatformIcon platform={p} size={15} />
              <span style={{ flex: 1, fontSize: 13 }}>{PLATFORMS[p]?.label}</span>

              {/* Pending */}
              {pending && (
                <Loader2 size={14} color="#6b7280" style={{ animation: "spin 1s linear infinite" }} />
              )}

              {/* Success */}
              {ok && (
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 4, color: "#059669", fontSize: 12 }}>
                    <Check size={12} /> {result.synced} app{result.synced !== 1 ? "s" : ""}
                  </span>
                  <SyncRefreshButton platform={p} onRefresh={onRetry} />
                </div>
              )}

              {/* Needs login — the key new state */}
              {needsLogin && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <span style={{
                    fontSize: 10, fontWeight: 600, color: "#d97706",
                    background: "rgba(251,191,36,0.12)", border: "1px solid rgba(251,191,36,0.25)",
                    borderRadius: 4, padding: "2px 6px",
                  }}>Login required</span>
                  <button
                    onClick={() => {
                      chrome.tabs.create({ url: result.loginUrl!, active: true });
                    }}
                    style={{
                      background: "#d97706", color: "#ffffff", border: "none",
                      borderRadius: 4, padding: "3px 8px", fontSize: 11,
                      fontWeight: 700, cursor: "pointer",
                    }}
                  >
                    Sign In
                  </button>
                  <SyncRefreshButton platform={p} onRefresh={onRetry} />
                </div>
              )}

              {/* Wrong page — landed somewhere unexpected */}
              {wrongPage && (
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{
                    fontSize: 10, fontWeight: 600, color: "#dc2626",
                    background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.25)",
                    borderRadius: 4, padding: "2px 6px",
                  }}>Wrong page</span>
                  <SyncRefreshButton platform={p} onRefresh={onRetry} label="Retry" />
                </div>
              )}

              {/* Generic error */}
              {hasError && (
                <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  <span style={{ fontSize: 10, color: "#dc2626", maxWidth: 110, textAlign: "right", lineHeight: 1.3 }}>
                    {result.error?.slice(0, 40)}
                  </span>
                  <SyncRefreshButton platform={p} onRefresh={onRetry} label="Retry" />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Wrong-page summary banner */}
      {allDone && results.some(r => !r.pending && r.wrongPage) && (
        <div style={{
          margin: "8px 14px 0",
          padding: "10px 12px",
          background: "rgba(239,68,68,0.06)",
          border: "1px solid rgba(239,68,68,0.2)",
          borderRadius: 6,
          fontSize: 12,
          color: "#dc2626",
          lineHeight: 1.5,
        }}>
          <strong style={{ display: "block", marginBottom: 3 }}>Unexpected page detected</strong>
          {results.filter(r => r.wrongPage).map(r => {
            const title = r.pageTitle ? `"${r.pageTitle}"` : PLATFORMS[r.platform]?.label;
            return <div key={r.platform} style={{ fontSize: 11 }}>{PLATFORMS[r.platform]?.label}: landed on {title}</div>;
          })}
          <div style={{ marginTop: 5, color: "#ef4444", fontSize: 11 }}>
            This usually means a 2FA prompt, CAPTCHA, or redirect intercepted the page. Try opening the page manually first, complete any prompts, then retry.
          </div>
        </div>
      )}

      {/* Login-required summary banner */}
      {allDone && loginNeeded.length > 0 && (
        <div style={{
          margin: "0 14px",
          padding: "10px 12px",
          background: "rgba(251,191,36,0.08)",
          border: "1px solid rgba(251,191,36,0.2)",
          borderRadius: 6,
          fontSize: 12,
          color: "#d97706",
          lineHeight: 1.5,
        }}>
          <strong style={{ display: "block", marginBottom: 3 }}>Action needed</strong>
          {loginNeeded.map(r => PLATFORMS[r.platform]?.label).join(", ")} require{loginNeeded.length === 1 ? "s" : ""} you to sign in first.
          Click <strong>Sign In</strong> above, log in, then use <strong>Refresh</strong> on that platform (or Sync All again).
        </div>
      )}

      {allDone && (
        <div style={{ padding: 14 }}>
          {!anyRefreshing && (
            <div style={{ fontSize: 10, color: "#6b7280", textAlign: "center", marginBottom: 8 }}>
              Use <strong>Refresh</strong> on any row to re-scan that platform only.
            </div>
          )}
          <button data-testid="sync-done" onClick={onDone} style={{
            width: "100%", background: "#0d9488", color: "#ffffff",
            border: "none", borderRadius: 6, padding: "10px 0",
            fontSize: 13, fontWeight: 700, cursor: "pointer",
          }}>
            Done — View Results
          </button>
        </div>
      )}

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// ── Bulk revoke progress overlay ───────────────────────────────────────────────
export type RevokeJob = { app: AppEntry; status: "pending" | "revoking" | "done" | "failed"; error?: string };

function RevokeOverlay({ jobs, onClose }: { jobs: RevokeJob[]; onClose: () => void }) {
  const total = jobs.length;
  const finished = jobs.filter(j => j.status === "done" || j.status === "failed").length;
  const okCount = jobs.filter(j => j.status === "done").length;
  const failCount = jobs.filter(j => j.status === "failed").length;
  const current = jobs.find(j => j.status === "revoking");
  const allDone = total > 0 && finished === total;
  const pct = total ? Math.round((finished / total) * 100) : 0;

  const StatusEl = ({ s }: { s: RevokeJob["status"] }) => {
    if (s === "pending") return <span style={{ fontSize: 10, color: "#6b7280" }}>Queued</span>;
    if (s === "revoking") return <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#0d9488", fontWeight: 600 }}><Loader2 size={13} style={{ animation: "spin 1s linear infinite" }} /> Revoking…</span>;
    if (s === "done") return <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#059669", fontWeight: 600 }}><Check size={13} /> Revoked</span>;
    return <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#dc2626", fontWeight: 600 }}><AlertTriangle size={12} /> Failed</span>;
  };

  return (
    <div data-testid="revoke-overlay" data-all-done={allDone ? "true" : "false"} style={{ position: "absolute", inset: 0, zIndex: 200, background: "#ffffff", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "14px 14px 12px", borderBottom: "1px solid #eaedf1" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <Ban size={15} color="#dc2626" />
          <div style={{ fontWeight: 700, fontSize: 14 }}>{allDone ? "Revocation Complete" : "Revoking Access"}</div>
          <div style={{ flex: 1 }} />
          <span data-testid="revoke-progress" style={{ fontSize: 12, color: "#64748b", fontVariantNumeric: "tabular-nums" }}>{finished} / {total}</span>
        </div>
        <div style={{ height: 6, background: "#f1f3f5", borderRadius: 3, overflow: "hidden" }}>
          <div style={{ width: `${pct}%`, height: "100%", background: allDone && failCount > 0 ? "#f59e0b" : "#0d9488", transition: "width 0.3s ease" }} />
        </div>
        {!allDone && current && (
          <div style={{ fontSize: 11, color: "#6b7280", marginTop: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            Working on <span style={{ color: "#1f2937" }}>{current.app.name}</span>
            {current.app.platform === "chrome"
              ? " — uninstalling via Chrome…"
              : ` — this opens its ${PLATFORMS[current.app.platform]?.label} settings page, so it can take a moment.`}
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflowY: "auto" }}>
        {jobs.map(j => (
          <div key={j.app.id} data-testid={`revoke-row-${j.app.id}`} data-status={j.status}
            style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderBottom: "1px solid #f1f3f5",
              background: j.status === "revoking" ? "rgba(20,184,166,0.06)" : "transparent",
              borderLeft: j.status === "revoking" ? "2px solid #0d9488" : "2px solid transparent",
              opacity: j.status === "pending" ? 0.55 : 1, transition: "opacity 0.2s" }}>
            <AppIconEl iconUrl={j.app.iconUrl} name={j.app.name} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{j.app.name}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 2 }}>
                <PlatformIcon platform={j.app.platform} size={10} />
                <span style={{ fontSize: 10, color: "#6b7280" }}>{PLATFORMS[j.app.platform]?.label}</span>
                {j.status === "failed" && j.error && <span title={j.error} style={{ fontSize: 10, color: "#dc2626", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 150 }}>· {j.error}</span>}
              </div>
            </div>
            <StatusEl s={j.status} />
          </div>
        ))}
      </div>

      {allDone && (
        <div style={{ padding: 14, borderTop: "1px solid #eaedf1" }}>
          <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8, textAlign: "center" }}>
            {okCount} revoked{failCount > 0 ? ` · ${failCount} failed` : ""}
          </div>
          <button data-testid="revoke-done" onClick={onClose} style={{ width: "100%", background: "#0d9488", color: "#ffffff", border: "none", borderRadius: 6, padding: "10px 0", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
            Done
          </button>
        </div>
      )}
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// ── Revoke confirmation ───────────────────────────────────────────────────────
// Revoking is irreversible from here (the user would have to re-authorize the
// app), so nothing is sent to a platform until the exact list is confirmed.
function RevokeConfirm({ apps, onCancel, onConfirm }: { apps: AppEntry[]; onCancel: () => void; onConfirm: () => void }) {
  const one = apps.length === 1;
  // The dialog opens under the pointer that just clicked a Revoke control. In a
  // narrow panel its red button can sit exactly there, so the second click of
  // a double-click would confirm before anything was read. The confirm button
  // therefore ignores clicks for a moment after the dialog appears.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), 800);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onCancel(); } };
    document.addEventListener("keydown", onKey, true);
    return () => { clearTimeout(t); document.removeEventListener("keydown", onKey, true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const hasInstall = apps.some(a => a.kind === "github-app-installation");
  return (
    <div data-testid="revoke-confirm" role="dialog" aria-modal="true" aria-label="Confirm revoke"
      onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}
      style={{ position: "absolute", inset: 0, zIndex: 250, background: "rgba(15,23,42,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ background: "#fff", borderRadius: 10, width: "100%", maxWidth: 340, maxHeight: "80vh", display: "flex", flexDirection: "column", boxShadow: "0 12px 32px rgba(15,23,42,0.25)" }}>
        <div style={{ padding: "14px 14px 8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 14 }}>
            <Ban size={15} color="#dc2626" />
            {one ? "Revoke this app's access?" : `Revoke access for ${apps.length} apps?`}
          </div>
          <div style={{ fontSize: 11, color: "#6b7280", marginTop: 6, lineHeight: 1.5 }}>
            Revoke will open each platform's settings page and remove the app there{hasInstall ? " (an installed GitHub App is uninstalled)" : ""}. This can't be undone from here — you would have to {hasInstall ? "authorize or install" : "authorize"} the app again.
          </div>
        </div>
        <div style={{ overflowY: "auto", padding: "0 14px", flex: 1 }}>
          {apps.map(a => (
            <div key={a.id} data-testid="revoke-confirm-item" data-app-name={a.name}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0", borderTop: "1px solid #f1f3f5" }}>
              <AppIconEl iconUrl={a.iconUrl} name={a.name} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}</div>
                <div style={{ fontSize: 10, color: "#6b7280", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {PLATFORMS[a.platform]?.label}
                  {a.kind ? ` · ${KIND_LABELS[a.kind]}` : ""}
                  {a.accountEmail ? ` · ${a.accountEmail}` : ""}
                </div>
              </div>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, padding: 14 }}>
          <button data-testid="revoke-confirm-cancel" onClick={onCancel} autoFocus
            style={{ flex: 1, background: "#f1f3f5", border: "1px solid #d8dde3", color: "#374151", borderRadius: 6, padding: "8px 0", fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
            Cancel
          </button>
          <button data-testid="revoke-confirm-ok" disabled={!armed} data-armed={armed ? "true" : "false"}
            onClick={() => { if (armed) onConfirm(); }}
            style={{ flex: 1, background: "#dc2626", border: "none", color: "#fff", borderRadius: 6, padding: "8px 0", fontSize: 12, fontWeight: 700, cursor: armed ? "pointer" : "default", opacity: armed ? 1 : 0.55 }}>
            {one ? "Revoke" : `Revoke ${apps.length}`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Accounts Section ─────────────────────────────────────────────────────
// Only Google keeps several accounts signed in side by side (addressed as
// /u/0/, /u/1/, …), so it is the only platform with multi-account sync. Every
// other platform has one session per browser profile.
function AccountsSection() {
  const [accounts, setAccounts] = useState<AccountConfig[]>([]);
  const [adding, setAdding] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [newIndex, setNewIndex] = useState("");
  const [newNote, setNewNote] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    msg<StoredSettings>("GET_SETTINGS").then(s => setAccounts(s?.accounts?.google || []));
  }, []);

  const saveAccounts = async (updated: AccountConfig[]) => {
    setAccounts(updated);
    await saveSettingsPatch({ accounts: { google: updated } });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const reset = () => { setAdding(false); setNewEmail(""); setNewIndex(""); setNewNote(""); setError(""); };

  const addAccount = async () => {
    const email = newEmail.trim();
    const idx = Number(newIndex.trim());
    if (!email) { setError("Enter the account's email (used as a label)."); return; }
    if (newIndex.trim() === "" || !Number.isInteger(idx) || idx < 0 || idx > 9) { setError("Position must be a number from 0 to 9."); return; }
    if (accounts.some(a => a.accountIndex === idx)) { setError(`Position ${idx} is already added.`); return; }
    const entry: AccountConfig = { email, accountIndex: idx };
    if (newNote.trim()) entry.note = newNote.trim();
    await saveAccounts([...accounts, entry].sort((a, b) => (a.accountIndex ?? 0) - (b.accountIndex ?? 0)));
    reset();
  };

  const inputStyle = { background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 5, padding: "5px 8px", color: "#1f2937", fontSize: 11, outline: "none" } as const;

  return (
    <div data-testid="accounts-section" style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "#111827", marginBottom: 6, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}><PlatformIcon platform="google" size={13} /> Google accounts</span>
        {saved && <span data-testid="accounts-saved" style={{ fontSize: 10, color: "#059669" }}>Saved ✓</span>}
      </div>
      <p style={{ fontSize: 11, color: "#6b7280", marginBottom: 10, lineHeight: 1.5 }}>
        Your default Google account is always synced. Signed in to more than one in this browser? Add the others and Revoke syncs them all.
        The position is the account's place in Google's account switcher: 0 is the default account, 1 the second, and so on.
        Other platforms only have one signed-in account per browser, so Revoke syncs whichever account is signed in.
      </p>

      {accounts.length === 0 && (
        <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 8 }}>None added — Revoke syncs your default Google account.</div>
      )}
      {accounts.map((a, i) => (
        <div key={i} data-testid="account-row" style={{ display: "flex", alignItems: "center", gap: 6, padding: "5px 8px", background: "#f1f3f5", borderRadius: 5, marginBottom: 4, fontSize: 11 }}>
          <span style={{ flex: 1, color: "#1f2937", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.email}{a.note ? ` · ${a.note}` : ""}</span>
          <span style={{ color: "#6b7280", fontSize: 10 }}>position {a.accountIndex ?? 0}</span>
          <button data-testid="account-remove" aria-label={`Remove ${a.email}`} onClick={() => saveAccounts(accounts.filter((_, j) => j !== i))}
            style={{ background: "none", border: "none", color: "#dc2626", cursor: "pointer", padding: "1px 4px", fontSize: 12 }}>×</button>
        </div>
      ))}

      {adding ? (
        <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 5 }}>
          <input data-testid="account-email" value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="Email (label)" style={inputStyle} />
          <input data-testid="account-index" value={newIndex} onChange={e => setNewIndex(e.target.value)} placeholder="Position in account switcher (0, 1, 2…)" inputMode="numeric" style={inputStyle} />
          <input data-testid="account-note" value={newNote} onChange={e => setNewNote(e.target.value)} placeholder="Note, e.g. 'work' (optional)" style={inputStyle} />
          {error && <div data-testid="account-error" style={{ fontSize: 10, color: "#dc2626" }}>{error}</div>}
          <div style={{ display: "flex", gap: 6 }}>
            <button data-testid="account-add" onClick={addAccount}
              style={{ flex: 1, background: "#0d9488", color: "#ffffff", border: "none", borderRadius: 5, padding: "5px 0", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>Add</button>
            <button onClick={reset}
              style={{ background: "#f1f3f5", border: "1px solid #d8dde3", color: "#6b7280", borderRadius: 5, padding: "5px 10px", fontSize: 11, cursor: "pointer" }}>Cancel</button>
          </div>
        </div>
      ) : (
        <button data-testid="accounts-add" onClick={() => setAdding(true)}
          style={{ marginTop: 4, width: "100%", background: "#f1f3f5", border: "1px dashed #d8dde3", borderRadius: 5, padding: "5px 0", fontSize: 11, color: "#6b7280", cursor: "pointer" }}
        >+ Add Google account</button>
      )}
    </div>
  );
}

// ── Settings Panel ───────────────────────────────────────────────────────────
function SettingsPanel({
  bugReportEmail,
  setBugReportEmail,
  onReportBug,
  onResetData,
}: {
  bugReportEmail: string;
  setBugReportEmail: (v: string) => void;
  onReportBug: () => void;
  onResetData: () => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("gemini-3.5-flash");
  const [aiEnabled, setAiEnabled] = useState(true);
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    msg("GET_SETTINGS").then((s: any) => {
      if (s?.geminiApiKey) setApiKey(s.geminiApiKey);
      if (s?.geminiModel) setModel(s.geminiModel);
      if (s?.aiEnabled !== undefined) setAiEnabled(s.aiEnabled);
      if (s?.bugReportEmail != null) setBugReportEmail(s.bugReportEmail);
      setLoading(false);
    });
  }, [setBugReportEmail]);

  const save = async () => {
    // Only this section's fields are sent; the background merges them over the
    // stored settings, so configured accounts are left untouched.
    await saveSettingsPatch({ geminiApiKey: apiKey.trim(), geminiModel: model, aiEnabled, bugReportEmail: bugReportEmail.trim() });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  if (loading) return <div style={{ padding: 20, color: "#6b7280", fontSize: 12 }}>Loading...</div>;

  return (
    <div style={{ padding: "12px 14px", overflowY: "auto", height: "100%" }}>

      {/* AI Navigator section */}
      <div style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
          <Sparkles size={13} color="#7c3aed" />
          <span style={{ fontSize: 12, fontWeight: 700, color: "#111827" }}>AI fallback</span>
          <span style={{
            fontSize: 9, fontWeight: 700, background: "rgba(167,139,250,0.15)",
            color: "#7c3aed", border: "1px solid rgba(167,139,250,0.3)",
            borderRadius: 3, padding: "1px 5px", textTransform: "uppercase", letterSpacing: "0.05em"
          }}>Gemini 3.5</span>
        </div>
        <p style={{ fontSize: 11, color: "#6b7280", marginBottom: 12, lineHeight: 1.5 }}>
          Sync reads each platform's settings page directly, with no AI. If a page can't be read that way, Gemini can look at screenshots of it to find the app list instead. It never signs in for you and never sees your passwords. When it runs, screenshots of that settings page are sent to Google's Gemini API using your key.
        </p>

        {/* Enable toggle */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12, padding: "8px 10px", background: "#f1f3f5", borderRadius: 6, border: "1px solid #eaedf1" }}>
          <span style={{ fontSize: 12, color: "#1f2937" }}>Enable AI fallback</span>
          <button
            data-testid="settings-ai-toggle" role="switch" aria-checked={aiEnabled} aria-label="Enable AI fallback"
            onClick={() => setAiEnabled(!aiEnabled)}
            style={{
              width: 36, height: 20, borderRadius: 10, border: "none", cursor: "pointer", position: "relative",
              background: aiEnabled ? "#0d9488" : "#d8dde3", transition: "background 0.2s",
            }}
          >
            <span style={{
              position: "absolute", top: 2, left: aiEnabled ? 18 : 2,
              width: 16, height: 16, borderRadius: "50%", background: "#fff",
              transition: "left 0.2s",
            }} />
          </button>
        </div>

        {/* API key */}
        <div style={{ marginBottom: 10 }}>
          <label style={{ display: "block", fontSize: 10, fontWeight: 600, color: "#6b7280", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 5 }}>Gemini API Key</label>
          <div style={{ position: "relative" }}>
            <input
              data-testid="settings-api-key"
              type={showKey ? "text" : "password"}
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              placeholder="AIza..."
              style={{
                width: "100%", background: "#f1f3f5", border: "1px solid #d8dde3",
                borderRadius: 6, padding: "7px 32px 7px 10px", color: "#1f2937",
                fontSize: 12, fontFamily: "monospace", outline: "none",
              }}
            />
            <button
              onClick={() => setShowKey(!showKey)}
              style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "#6b7280", cursor: "pointer", padding: 0 }}
            >
              {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
          </div>
          <p style={{ fontSize: 10, color: "#6b7280", marginTop: 4 }}>
            Get your key at <a href="https://aistudio.google.com/app/apikey" target="_blank" style={{ color: "#0d9488" }}>aistudio.google.com</a> — stored locally, never sent anywhere except Google.
          </p>
        </div>

        {/* Model selector */}
        <div style={{ marginBottom: 14 }}>
          <label style={{ display: "block", fontSize: 10, fontWeight: 600, color: "#6b7280", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 5 }}>Model</label>
          <select
            data-testid="settings-model"
            value={model}
            onChange={e => setModel(e.target.value)}
            style={{ width: "100%", background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 6, padding: "7px 10px", color: "#1f2937", fontSize: 12, outline: "none" }}
          >
            <option value="gemini-3.5-flash">gemini-3.5-flash (recommended)</option>
            <option value="gemini-3.1-pro-preview">gemini-3.1-pro-preview (most accurate · paid)</option>
            <option value="gemini-2.5-flash">gemini-2.5-flash (stable fallback)</option>
          </select>
        </div>

        {/* Save */}
        <button
          data-testid="settings-save"
          onClick={save}
          style={{
            width: "100%", background: saved ? "#0d9488" : "#eaedf1",
            color: saved ? "#ffffff" : "#1f2937", border: "1px solid #d8dde3",
            borderRadius: 6, padding: "8px 0", fontSize: 12, fontWeight: 600,
            cursor: "pointer", transition: "background 0.2s, color 0.2s",
            display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
          }}
        >
          {saved ? <><Check size={13} /> Saved</> : "Save Settings"}
        </button>
      </div>

      <div style={{ height: 1, background: "#eaedf1", margin: "4px 0 14px" }} />

      {/* Account Management */}
      <AccountsSection />

      <div style={{ height: 1, background: "#eaedf1", margin: "4px 0 14px" }} />

      {/* Bug reports */}
      <div style={{ marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
          <Bug size={13} color="#6b7280" />
          <span style={{ fontSize: 12, fontWeight: 700, color: "#111827" }}>Bug reports</span>
        </div>
        <p style={{ fontSize: 11, color: "#6b7280", marginBottom: 8, lineHeight: 1.5 }}>
          Reports strip API keys, screenshots, account emails, app names, and similar data automatically, then show what was checked and removed. Set the developer inbox below.
        </p>
        <input
          type="email"
          value={bugReportEmail}
          onChange={e => setBugReportEmail(e.target.value)}
          placeholder="developer@example.com"
          style={{
            width: "100%", boxSizing: "border-box", background: "#f1f3f5",
            border: "1px solid #d8dde3", borderRadius: 6, padding: "7px 10px",
            fontSize: 12, color: "#1f2937", outline: "none", marginBottom: 8,
          }}
        />
        <button
          type="button"
          data-testid="settings-report-bug"
          onClick={onReportBug}
          style={{
            width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
            background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 6,
            padding: "8px 0", fontSize: 12, fontWeight: 600, color: "#374151", cursor: "pointer",
          }}
        >
          <Mail size={13} /> Report a bug…
        </button>
      </div>

      <div style={{ height: 1, background: "#eaedf1", margin: "4px 0 14px" }} />

      {/* No-AI mode note */}
      <div style={{ padding: "10px 12px", background: "rgba(20,184,166,0.06)", border: "1px solid rgba(20,184,166,0.15)", borderRadius: 6 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: "#0d9488", marginBottom: 4 }}>Without an API key</div>
        <div style={{ fontSize: 11, color: "#6b7280", lineHeight: 1.5 }}>
          Syncing and revoking work without AI. If you aren't signed in to a platform you'll get a Sign In prompt, and if a page can't be read you'll see an error with a Retry button.
        </div>
      </div>

      <div style={{ height: 1, background: "#eaedf1", margin: "14px 0" }} />

      {/* Danger zone */}
      <div style={{ marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
          <AlertTriangle size={13} color="#dc2626" />
          <span style={{ fontSize: 12, fontWeight: 700, color: "#dc2626" }}>Danger zone</span>
        </div>
        <button
          type="button"
          data-testid="settings-clear-data"
          onClick={onResetData}
          style={{
            width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
            background: "#dc2626", color: "#ffffff", border: "none", borderRadius: 6,
            padding: "8px 0", fontSize: 12, fontWeight: 600, cursor: "pointer",
          }}
        >
          <Ban size={13} /> Clear all data
        </button>
        <p style={{ fontSize: 10, color: "#6b7280", marginTop: 6, lineHeight: 1.5 }}>
          Removes synced apps, history, and logs. Keeps your API key and account settings.
        </p>
      </div>
    </div>
  );
}

// Aggregate the per-platform enrichment progress map into a single {done,total}.
function aggregateEnrich(map: Record<string, { done: number; total: number }> | undefined): { done: number; total: number } | null {
  const entries = Object.values(map || {});
  if (!entries.length) return null;
  return entries.reduce((acc, p) => ({ done: acc.done + (p.done || 0), total: acc.total + (p.total || 0) }), { done: 0, total: 0 });
}

// ── Main App ──────────────────────────────────────────────────────────────────
export function App() {
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [enrichProgress, setEnrichProgress] = useState<{ done: number; total: number } | null>(null);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncResults, setSyncResults] = useState<(SyncResult & { pending?: boolean })[]>([]);
  const [showSyncOverlay, setShowSyncOverlay] = useState(false);
  const [platformFilter, setPlatformFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [riskFilter, setRiskFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [detailApp, setDetailApp] = useState<AppEntry | null>(null);
  const [activeView, setActiveView] = useState<"apps" | "audit" | "settings" | "debug">("apps");
  const [debugLogs, setDebugLogs] = useState<any[]>([]);
  const [debugExpanded, setDebugExpanded] = useState<Record<number, boolean>>({});
  const [navLog, setNavLog] = useState<any[]>([]);
  const [debugSubTab, setDebugSubTab] = useState<"navlog" | "synclog">("navlog");
  const [showBugReport, setShowBugReport] = useState(false);
  const [bugReportEmail, setBugReportEmail] = useState(DEFAULT_BUG_REPORT_EMAIL);
  const navLogRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [navStatus, setNavStatus] = useState<{ platform: string; step: number; thinking: string; actionType: string } | null>(null);
  const navStatusRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [revoking, setRevoking] = useState<Set<string>>(new Set());
  const [revokeJobs, setRevokeJobs] = useState<RevokeJob[] | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<AppEntry[] | null>(null);
  const [toast, setToast] = useState<{ msg: string; type: "ok" | "err" } | null>(null);

  const showToast = (msg: string, type: "ok" | "err" = "ok") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const openBugReport = useCallback(async () => {
    const s = await msg<Record<string, string>>("GET_SETTINGS");
    setBugReportEmail((s?.bugReportEmail || DEFAULT_BUG_REPORT_EMAIL).trim());
    setShowBugReport(true);
  }, []);

  const resetData = useCallback(async () => {
    if (!window.confirm("Clear all synced apps, history, and logs? Your API key and account settings are kept.")) return;
    await msg("RESET_DATA");
    setApps([]);
    setAuditLog([]);
    setDebugLogs([]);
    setNavLog([]);
    showToast("Data cleared");
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const [a, log, settings] = await Promise.all([
      msg<AppEntry[]>("GET_APPS"),
      msg<AuditEntry[]>("GET_AUDIT_LOG"),
      msg<Record<string, string>>("GET_SETTINGS"),
    ]);
    setApps(a || []);
    setAuditLog(log || []);
    if (settings?.bugReportEmail != null) {
      setBugReportEmail((settings.bugReportEmail || DEFAULT_BUG_REPORT_EMAIL).trim());
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Reflect background updates (e.g. progressive permission enrichment) live.
  useEffect(() => {
    chrome.storage.local.get({ enrichProgress: {} }).then(d => setEnrichProgress(aggregateEnrich(d.enrichProgress)));
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      if (changes.apps) setApps((changes.apps.newValue as AppEntry[] | undefined) || []);
      if (changes.enrichProgress) setEnrichProgress(aggregateEnrich(changes.enrichProgress.newValue));
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  // Poll nav log when debug tab is open
  useEffect(() => {
    if (activeView === "debug") {
      const poll = () => msg("GET_NAV_LOG").then((log: any) => setNavLog((log || []).slice().reverse()));
      poll();
      navLogRef.current = setInterval(poll, 1000);
    } else {
      if (navLogRef.current) clearInterval(navLogRef.current);
    }
    return () => { if (navLogRef.current) clearInterval(navLogRef.current); };
  }, [activeView]);

  // Poll nav status from storage while sync overlay is open
  useEffect(() => {
    if (showSyncOverlay) {
      navStatusRef.current = setInterval(async () => {
        const status = await msg("GET_NAV_STATUS");
        if (status && Date.now() - status.ts < 30000) { // ignore stale status
          setNavStatus(status);
        }
      }, 500);
    } else {
      if (navStatusRef.current) clearInterval(navStatusRef.current);
      setNavStatus(null);
      // Clear nav status from storage when done
      chrome.storage.local.remove("navStatus").catch(() => {});
    }
    return () => { if (navStatusRef.current) clearInterval(navStatusRef.current); };
  }, [showSyncOverlay]);

  // Apps on the selected platform that the search / risk / status filters hide.
  const hiddenByFilters = useMemo(
    () => apps.filter(a => platformFilter === "all" || a.platform === platformFilter).length,
    [apps, platformFilter],
  );
  const filteredApps = useMemo(() => {
    return apps
      .filter(a => {
        if (platformFilter !== "all" && a.platform !== platformFilter) return false;
        if (riskFilter !== "all" && a.riskLevel !== riskFilter) return false;
        if (statusFilter !== "all" && a.status !== statusFilter) return false;
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          return a.name.toLowerCase().includes(q) || (a.description || "").toLowerCase().includes(q);
        }
        return true;
      })
      .sort((a, b) => {
        const r = (RISK_ORDER[a.riskLevel] ?? 2) - (RISK_ORDER[b.riskLevel] ?? 2);
        return r !== 0 ? r : a.name.localeCompare(b.name);
      });
  }, [apps, platformFilter, riskFilter, statusFilter, searchQuery]);

  const platformCounts = useMemo(() => {
    const c: Record<string, number> = { all: apps.length };
    for (const a of apps) c[a.platform] = (c[a.platform] || 0) + 1;
    return c;
  }, [apps]);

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

  const stats = useMemo(() => ({
    total: apps.length,
    active: apps.filter(a => a.status === "active").length,
    high: apps.filter(a => a.riskLevel === "high").length,
    revoked: apps.filter(a => a.status === "revoked").length,
  }), [apps]);

  // ── Sync (all platforms or current filter) ───────────────────────────────
  const SYNC_PLATFORMS = ["chrome", "google", "github", "linkedin", "facebook", "microsoft", "x", "discord"];
  const platformFilterLabel = platformFilter === "all" ? null : PLATFORMS[platformFilter]?.label;
  const syncButtonLabel = platformFilterLabel ? `Sync ${platformFilterLabel}` : "Sync All";

  const runSyncPlatforms = async (platforms: string[]) => {
    setSyncing(true);
    setSyncResults(platforms.map(p => ({ platform: p, synced: 0, pending: true })));
    setShowSyncOverlay(true);
    for (const platform of platforms) {
      const result = await msg<SyncResult>("SYNC_PLATFORM", { platform });
      setSyncResults(prev => prev.map(r => r.platform === platform ? { ...result, pending: false } : r));
    }
    await load();
    setSyncing(false);
  };

  const syncFromUi = () =>
    runSyncPlatforms(platformFilter === "all" ? SYNC_PLATFORMS : [platformFilter]);

  // ── Revoke ───────────────────────────────────────────────────────────────
  // Drive the live RevokeOverlay for one or many apps. Each revoke opens the
  // platform's settings page and can take a moment, so the overlay shows
  // per-app progress (used for both single-app and bulk revokes).
  const runRevoke = async (list: AppEntry[]) => {
    const toRevoke = list.filter(canRevokeApp);
    if (toRevoke.length === 0) return;
    setRevoking(prev => new Set([...prev, ...toRevoke.map(a => a.id)]));
    let jobs: RevokeJob[] = toRevoke.map(a => ({ app: a, status: "pending" }));
    setRevokeJobs(jobs);
    for (let i = 0; i < jobs.length; i++) {
      jobs = jobs.map((j, idx) => (idx === i ? { ...j, status: "revoking" } : j));
      setRevokeJobs([...jobs]);
      let result: RevokeOutcome;
      try {
        result = jobs[i].app.platform === "chrome"
          ? await uninstallChromeExtension(jobs[i].app)
          : await msg<RevokeOutcome>("REVOKE_APP", { app: jobs[i].app });
      } catch (e: any) {
        result = { ok: false, error: e?.message || "revoke failed" };
      }
      jobs = jobs.map((j, idx) => (idx === i ? { ...j, status: result.ok ? "done" : "failed", error: result.error } : j));
      setRevokeJobs([...jobs]);
      if (result.ok) {
        const app = jobs[i].app;
        setApps(prev => prev.map(a => {
          if (a.id !== app.id) return a;
          if (app.platform === "chrome" && result.detail?.includes("disabled")) {
            return { ...a, status: "disabled" as const };
          }
          return { ...a, status: "revoked" as const };
        }));
        showToast(result.detail || (app.platform === "chrome" ? `Uninstalled ${app.name}` : `Revoked ${app.name}`));
      } else if (result.error) {
        showToast(result.error, "err");
      }
    }
    setRevoking(prev => { const n = new Set(prev); toRevoke.forEach(a => n.delete(a.id)); return n; });
    await load();
  };

  // Every revoke goes through an explicit confirmation listing exactly what
  // will be removed. Chrome extensions are the exception: Chrome shows its own
  // uninstall dialog for each one, so a second prompt would be redundant.
  const requestRevoke = (list: AppEntry[]) => {
    const toRevoke = list.filter(canRevokeApp);
    if (toRevoke.length === 0) return;
    if (toRevoke.every(a => a.platform === "chrome")) { void runRevoke(toRevoke); return; }
    setConfirmRevoke(toRevoke);
  };

  const revokeApp = (app: AppEntry) => requestRevoke([app]);

  const bulkRevoke = () => requestRevoke(apps.filter(a => selectedIds.has(a.id)));

  const enrichApp = async (app: AppEntry) => {
    const res = await msg<{ scopes: string[]; riskLevel: string; authorizedDate: string | null; enriched: boolean; error?: string }>("ENRICH_APP", { app });
    if (res.enriched) {
      setApps(prev => prev.map(a => a.id === app.id
        ? {
            ...a,
            scopes: res.scopes?.length ? res.scopes : a.scopes,
            riskLevel: (a.riskOverride ? a.riskLevel : (res.scopes?.length ? res.riskLevel : a.riskLevel)) as any,
            authorizedDate: res.authorizedDate || a.authorizedDate,
          }
        : a));
    }
    return res;
  };

  const updateNotes = async (id: string, notes: string) => {
    const app = apps.find(a => a.id === id);
    if (!app) return;
    await msg("UPDATE_APP", { app: { id, notes } }); // patch: the background merges it into the stored record
    setApps(prev => prev.map(a => a.id === id ? { ...a, notes } : a));
    if (detailApp?.id === id) setDetailApp(prev => prev ? { ...prev, notes } : null);
  };

  const updateRisk = async (id: string, riskLevel: string) => {
    const app = apps.find(a => a.id === id);
    if (!app) return;
    if (riskLevel === "auto") {
      // Drop the manual level; the background re-rates from the app's permissions.
      const stored = await msg<AppEntry>("UPDATE_APP", { app: { id, riskOverride: false } });
      const level = stored?.riskLevel ?? app.riskLevel;
      setApps(prev => prev.map(a => a.id === id ? { ...a, riskLevel: level, riskOverride: false } : a));
      if (detailApp?.id === id) setDetailApp(prev => prev ? { ...prev, riskLevel: level, riskOverride: false } : null);
      return;
    }
    await msg("UPDATE_APP", { app: { id, riskLevel, riskOverride: true } });
    setApps(prev => prev.map(a => a.id === id ? { ...a, riskLevel: riskLevel as any, riskOverride: true } : a));
    if (detailApp?.id === id) setDetailApp(prev => prev ? { ...prev, riskLevel: riskLevel as any, riskOverride: true } : null);
  };

  const allSelected = filteredApps.length > 0 && filteredApps.every(a => selectedIds.has(a.id));

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <div data-testid="app-root" style={{ display: "flex", flexDirection: "column", height: "100vh", position: "relative", overflow: "hidden" }}>

      {/* Side panel overlay views */}
      {confirmRevoke && (
        <RevokeConfirm
          apps={confirmRevoke}
          onCancel={() => setConfirmRevoke(null)}
          onConfirm={() => { const list = confirmRevoke; setConfirmRevoke(null); setSelectedIds(new Set()); void runRevoke(list); }}
        />
      )}
      {revokeJobs && <RevokeOverlay jobs={revokeJobs} onClose={() => setRevokeJobs(null)} />}
      {showBugReport && (
        <BugReportModal
          recipientEmail={bugReportEmail}
          onClose={() => setShowBugReport(false)}
          onToast={showToast}
        />
      )}
      {detailApp && <DetailDrawer app={detailApp} onClose={() => setDetailApp(null)} onRevoke={revokeApp} onUpdateNotes={updateNotes} onUpdateRisk={updateRisk} onEnrich={enrichApp} />}
      {showSyncOverlay && <SyncOverlay
        results={syncResults}
        navStatus={navStatus}
        onDone={() => { setShowSyncOverlay(false); setSyncResults([]); }}
        onRetry={async (platform) => {
          setSyncResults(prev => prev.map(r => r.platform === platform ? { platform, synced: 0, pending: true } : r));
          const result = await msg<SyncResult>("SYNC_PLATFORM", { platform });
          setSyncResults(prev => prev.map(r => r.platform === platform ? { ...result, pending: false } : r));
          await load();
        }}
      />}

      {/* Toast */}
      {toast && (
        <div style={{ position: "fixed", bottom: 12, left: "50%", transform: "translateX(-50%)", background: toast.type === "ok" ? "#0d9488" : "#dc2626", color: toast.type === "ok" ? "#ffffff" : "#fff", borderRadius: 8, padding: "7px 14px", fontSize: 12, fontWeight: 600, zIndex: 300, whiteSpace: "nowrap", boxShadow: "0 6px 20px rgba(15,23,42,0.16)" }}>
          {toast.msg}
        </div>
      )}

      {/* Header */}
      <div style={{ padding: "12px 14px 0", borderBottom: "1px solid #eaedf1" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ width: 28, height: 28, borderRadius: 7, background: "rgba(20,184,166,0.15)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Shield size={15} color="#0d9488" />
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13 }}>Revoke</div>
              <div data-testid="apps-tracked" style={{ fontSize: 10, color: "#6b7280" }}>{apps.length} apps tracked</div>
            </div>
          </div>
          <button
            data-testid={platformFilter === "all" ? "sync-all" : `sync-platform-${platformFilter}`}
            onClick={syncFromUi}
            disabled={syncing}
            style={{ display: "flex", alignItems: "center", gap: 6, background: "#0d9488", border: "1px solid #0d9488", borderRadius: 7, padding: "6px 12px", color: "#fff", fontSize: 12, fontWeight: 600, cursor: "pointer", boxShadow: "0 1px 2px rgba(13,148,136,0.3)" }}>
            <RefreshCw size={12} style={syncing ? { animation: "spin 1s linear infinite" } : {}} />
            {syncButtonLabel}
          </button>
        </div>

        {/* Stats bar */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8, marginBottom: 12 }}>
          {[
            { label: "Total", value: stats.total, color: "#1f2937" },
            { label: "Active", value: stats.active, color: "#0d9488" },
            { label: "High Risk", value: stats.high, color: "#dc2626" },
            { label: "Revoked", value: stats.revoked, color: "#6b7280" },
          ].map(s => (
            <div key={s.label} style={{ background: "#fff", border: "1px solid #eaedf1", borderRadius: 10, padding: "9px 6px", textAlign: "center", boxShadow: "0 1px 2px rgba(15,23,42,0.04)" }}>
              <div data-testid={`stat-${s.label.toLowerCase().replace(/\s+/g, "-")}`} style={{ fontSize: 19, fontWeight: 700, color: s.color, fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>{s.value}</div>
              <div style={{ fontSize: 9, color: "#6b7280", textTransform: "uppercase", letterSpacing: "0.05em", marginTop: 3, fontWeight: 500 }}>{s.label}</div>
            </div>
          ))}
        </div>

        {/* Nav tabs */}
        <div style={{ display: "flex", gap: 0 }}>
          {(["apps", "audit", "settings", "debug"] as const).map(v => (
            <button key={v} data-testid={`tab-${v}`} onClick={() => {
              setActiveView(v as any);
              if (v === "debug") msg("GET_DEBUG_LOGS").then((logs: any) => setDebugLogs(logs || []));
            }}
              style={{ flex: 1, background: "none", border: "none", borderBottom: `2px solid ${activeView === v ? (v === "debug" ? "#7c3aed" : "#0d9488") : "transparent"}`, color: activeView === v ? (v === "debug" ? "#7c3aed" : "#0d9488") : "#6b7280", padding: "6px 0", fontSize: 11, cursor: "pointer", fontWeight: activeView === v ? 600 : 400, display: "flex", alignItems: "center", justifyContent: "center", gap: 3 }}>
              {v === "settings" && <Settings size={10} />}
              {v === "apps" ? "Apps" : v === "audit" ? "Audit" : v === "settings" ? "Settings" : "Debug"}
            </button>
          ))}
        </div>
      </div>

      {/* ── APPS VIEW ─────────────────────────────────────────────────── */}
      {activeView === "apps" && (
        <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column" }}>
          {/* Platform pills */}
          <div style={{ display: "flex", gap: 5, padding: "8px 14px", overflowX: "auto", borderBottom: "1px solid #f1f3f5", flexShrink: 0 }}>
            {Object.entries(PLATFORMS).map(([key, meta]) => (
              <button key={key} onClick={() => setPlatformFilter(key)}
                style={{ display: "flex", alignItems: "center", gap: 4, background: platformFilter === key ? "rgba(20,184,166,0.12)" : "#f1f3f5", border: `1px solid ${platformFilter === key ? "rgba(20,184,166,0.3)" : "#d8dde3"}`, borderRadius: 20, padding: "4px 10px", cursor: "pointer", whiteSpace: "nowrap", fontSize: 11, color: platformFilter === key ? "#0d9488" : "#64748b", fontWeight: platformFilter === key ? 600 : 400 }}>
                <PlatformIcon platform={key} size={11} />
                {meta.label}
                {key !== "all" && platformCounts[key] ? <span style={{ color: platformFilter === key ? "#0d9488" : "#6b7280", fontSize: 10, fontVariantNumeric: "tabular-nums" }}>{platformCounts[key]}</span> : null}
              </button>
            ))}
          </div>

          {/* Permission-collection progress (background enrichment) */}
          {enrichProgress && enrichProgress.total > 0 && enrichProgress.done < enrichProgress.total && (
            <div style={{ padding: "8px 14px 4px", flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 5 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#0d9488", fontWeight: 600 }}>
                  <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} />
                  Collecting permissions…
                </span>
                <span style={{ fontSize: 10, color: "#6b7280", fontVariantNumeric: "tabular-nums" }}>{enrichProgress.done}/{enrichProgress.total}</span>
              </div>
              <div style={{ height: 4, background: "#eaedf1", borderRadius: 999, overflow: "hidden" }}>
                <div style={{ height: "100%", width: `${Math.round((enrichProgress.done / enrichProgress.total) * 100)}%`, background: "#0d9488", borderRadius: 999, transition: "width 0.3s ease" }} />
              </div>
            </div>
          )}

          {/* Search + filters */}
          <div style={{ padding: "8px 14px", display: "flex", gap: 6, flexShrink: 0 }}>
            <div style={{ position: "relative", flex: 1 }}>
              <Search size={12} color="#6b7280" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)" }} />
              <input data-testid="search-input" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="Search apps..."
                style={{ width: "100%", background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 6, padding: "6px 8px 6px 26px", color: "#1f2937", fontSize: 12, outline: "none" }} />
            </div>
            <select data-testid="risk-filter" value={riskFilter} onChange={e => setRiskFilter(e.target.value)}
              style={{ background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 6, padding: "6px 8px", color: "#64748b", fontSize: 11, cursor: "pointer" }}>
              <option value="all">All Risk</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
              <option value="unknown">Unknown</option>
            </select>
            <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
              style={{ background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 6, padding: "6px 8px", color: "#64748b", fontSize: 11, cursor: "pointer" }}>
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="revoked">Revoked</option>
            </select>
          </div>

          {/* Bulk action bar */}
          {selectedIds.size > 0 && (
            <div style={{ margin: "0 14px 8px", padding: "7px 10px", background: "rgba(20,184,166,0.08)", border: "1px solid rgba(20,184,166,0.2)", borderRadius: 6, display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 12, color: "#0d9488", fontWeight: 600 }}>{selectedIds.size} selected</span>
              <div style={{ flex: 1 }} />
              <button data-testid="bulk-revoke" onClick={bulkRevoke} style={{ display: "flex", alignItems: "center", gap: 4, background: "#dc2626", color: "#fff", border: "none", borderRadius: 5, padding: "4px 10px", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>
                <Ban size={11} /> Revoke All
              </button>
              <button onClick={() => setSelectedIds(new Set())} style={{ background: "none", border: "none", color: "#6b7280", cursor: "pointer", padding: 2 }}>
                <X size={13} />
              </button>
            </div>
          )}

          {/* App list */}
          {loading ? (
            <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "#6b7280", fontSize: 13 }}>
              <Loader2 size={18} style={{ animation: "spin 1s linear infinite", marginRight: 8 }} /> Loading...
            </div>
          ) : filteredApps.length === 0 ? (
            <div data-testid="empty-state" data-reason={hiddenByFilters ? "filtered" : "none"}
              style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: "#6b7280", gap: 8, padding: 20 }}>
              <Shield size={32} color="#d8dde3" />
              <div style={{ fontSize: 13, fontWeight: 600 }}>{hiddenByFilters ? "No apps match your filters" : "No apps found"}</div>
              <div data-testid="empty-state-text" style={{ fontSize: 11, textAlign: "center" }}>
                {hiddenByFilters
                  ? `${hiddenByFilters} ${hiddenByFilters === 1 ? "app is" : "apps are"} hidden by your search or filters. Clear them to see ${hiddenByFilters === 1 ? "it" : "them"}.`
                  : platformFilterLabel
                    ? `Sync ${platformFilterLabel} to scan connected apps on that platform.`
                    : 'Click "Sync All" to scan your accounts.'}
              </div>
              <button
                data-testid={platformFilter === "all" ? "sync-all-empty" : `sync-platform-empty-${platformFilter}`}
                onClick={syncFromUi}
                disabled={syncing}
                style={{ marginTop: 8, background: "#0d9488", color: "#ffffff", border: "none", borderRadius: 6, padding: "8px 16px", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                {platformFilterLabel ? `Sync ${platformFilterLabel}` : "Sync All Platforms"}
              </button>
            </div>
          ) : (
            <div style={{ flex: 1, overflowY: "auto" }}>
              {/* Select all row */}
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 14px", borderBottom: "1px solid #f1f3f5", background: "#ffffff" }}>
                <input type="checkbox" checked={allSelected}
                  onChange={() => allSelected ? setSelectedIds(new Set()) : setSelectedIds(new Set(filteredApps.map(a => a.id)))}
                  style={{ cursor: "pointer", accentColor: "#0d9488" }} />
                <span data-testid="app-results" style={{ fontSize: 10, color: "#6b7280", textTransform: "uppercase", letterSpacing: "0.05em" }}>App · {filteredApps.length} results</span>
              </div>

              {filteredApps.map(app => (
                <div key={app.id} data-testid="app-row" data-app-id={app.id} data-app-name={app.name} data-platform={app.platform}
                  data-status={app.status} data-risk={app.riskLevel} data-account={accountKey(app)} data-kind={app.kind || ""}
                  style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px", borderBottom: "1px solid #f1f3f5", cursor: "pointer", background: selectedIds.has(app.id) ? "rgba(20,184,166,0.05)" : "transparent", borderLeft: selectedIds.has(app.id) ? "2px solid #0d9488" : "2px solid transparent", opacity: app.status === "revoked" ? 0.5 : 1, transition: "background 0.1s" }}
                  onClick={() => setDetailApp(app)}>
                  <div onClick={e => e.stopPropagation()}>
                    <input type="checkbox" data-testid="app-select" aria-label={`Select ${app.name}`} checked={selectedIds.has(app.id)}
                      onChange={() => setSelectedIds(prev => { const n = new Set(prev); n.has(app.id) ? n.delete(app.id) : n.add(app.id); return n; })}
                      style={{ cursor: "pointer", accentColor: "#0d9488" }} />
                  </div>
                  <AppIconEl iconUrl={app.iconUrl} name={app.name} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{app.name}</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 2 }}>
                      <PlatformIcon platform={app.platform} size={10} />
                      <span style={{ fontSize: 10, color: "#6b7280" }}>{PLATFORMS[app.platform]?.label}</span>
                      {app.kind && app.kind !== "oauth" && <span style={{ fontSize: 10, color: "#6b7280" }}>· {app.kind === "github-app-installation" ? "installed app" : "authorized app"}</span>}
                      {multiAccountPlatforms.has(app.platform) && <span data-testid="app-account" style={{ fontSize: 10, color: "#6b7280", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>· {accountLabel(app)}</span>}
                      {app.scopes.length > 0 && <span style={{ fontSize: 10, color: "#6b7280" }}>· {app.scopes.length} perm{app.scopes.length !== 1 ? "s" : ""}</span>}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                    <RiskPill level={app.riskLevel} />
                    <div onClick={e => e.stopPropagation()}>
                      <button
                        data-testid="app-revoke" aria-label={`${revokeActionLabel(app)}: ${app.name}`}
                        onClick={() => revokeApp(app)}
                        disabled={!canRevokeApp(app) || revoking.has(app.id)}
                        title={canRevokeApp(app) ? revokeActionLabel(app) : "Cannot remove"}
                        style={{ background: "none", border: "none", padding: 4, cursor: canRevokeApp(app) ? "pointer" : "not-allowed", color: canRevokeApp(app) ? "#6b7280" : "#d8dde3" }}>
                        {revoking.has(app.id) ? <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> : <Ban size={14} />}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── AUDIT VIEW ────────────────────────────────────────────────── */}
      {activeView === "audit" && (
        <div style={{ flex: 1, overflowY: "auto" }}>
          {auditLog.length === 0 ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", color: "#6b7280", gap: 8 }}>
              <History size={28} color="#d8dde3" />
              <div style={{ fontSize: 12 }}>No activity yet. Sync a platform to get started.</div>
            </div>
          ) : auditLog.map(entry => {
            const actionColors: Record<string, string> = { revoke: "#dc2626", restore: "#059669", sync: "#818cf8", import: "#0284c7", delete: "#dc2626", add_note: "#d97706" };
            return (
              <div key={entry.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "9px 14px", borderBottom: "1px solid #f1f3f5" }}>
                <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#d8dde3", marginTop: 5, flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ fontFamily: "monospace", fontSize: 10, fontWeight: 700, textTransform: "uppercase", color: actionColors[entry.action] || "#1f2937" }}>{entry.action}</span>
                    <span style={{ fontSize: 12 }}>{entry.appName}</span>
                    <span style={{ fontSize: 10, color: "#6b7280" }}>· {entry.platform}</span>
                  </div>
                  {entry.detail && <div style={{ fontSize: 11, color: "#6b7280", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.detail}</div>}
                </div>
                <span style={{ fontSize: 10, color: "#6b7280", flexShrink: 0, fontFamily: "monospace" }}>{new Date(entry.timestamp).toLocaleDateString()}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Settings view */}
      {activeView === "settings" && (
        <div style={{ flex: 1, overflowY: "auto" }}>
          <SettingsPanel
            bugReportEmail={bugReportEmail}
            setBugReportEmail={setBugReportEmail}
            onReportBug={openBugReport}
            onResetData={resetData}
          />
        </div>
      )}

      {/* Debug view */}
      {activeView === "debug" && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>

          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 14px", borderBottom: "1px solid #eaedf1", flexShrink: 0 }}>
            <button
              type="button"
              data-testid="debug-report-bug"
              onClick={openBugReport}
              style={{
                flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 6,
                padding: "7px 0", fontSize: 11, fontWeight: 600, color: "#374151", cursor: "pointer",
              }}
            >
              <Bug size={13} /> Report a bug
            </button>
          </div>

          {/* Sub-tabs */}
          <div style={{ display: "flex", borderBottom: "1px solid #eaedf1", flexShrink: 0 }}>
            {(["navlog", "synclog"] as const).map(t => (
              <button key={t} onClick={() => {
                setDebugSubTab(t);
                if (t === "synclog") msg("GET_DEBUG_LOGS").then((logs: any) => setDebugLogs(logs || []));
              }}
                style={{ flex: 1, background: "none", border: "none", borderBottom: `2px solid ${debugSubTab === t ? "#7c3aed" : "transparent"}`, color: debugSubTab === t ? "#7c3aed" : "#6b7280", padding: "7px 0", fontSize: 11, cursor: "pointer", fontWeight: debugSubTab === t ? 600 : 400 }}>
                {t === "navlog" ? "🔴 Nav Log" : "📋 Sync Log"}
              </button>
            ))}
          </div>

          {/* NAV LOG — live stream of every AI action */}
          {debugSubTab === "navlog" && (
            <div style={{ flex: 1, overflowY: "auto", padding: "8px 14px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <span style={{ fontSize: 10, color: "#6b7280" }}>Live · {navLog.length} entries · build v{chrome.runtime.getManifest().version}</span>
                <div style={{ display: "flex", gap: 5 }}>
                  <button
                    onClick={async () => {
                      const sl = await msg<any[]>("GET_DEBUG_LOGS");
                      const summary = buildDebugSummary(sl || []);
                      try { await navigator.clipboard.writeText(summary); showToast("Debug summary copied"); }
                      catch { showToast("Copy failed — see console", "err"); console.log(summary); }
                    }}
                    style={{ fontSize: 10, background: "#0d9488", border: "none", borderRadius: 4, padding: "2px 8px", color: "#ffffff", cursor: "pointer", fontWeight: 700 }}
                  >📋 Copy summary</button>
                  <button
                    onClick={async () => {
                      const [nl, sl] = await Promise.all([msg<any[]>("GET_NAV_LOG"), msg<any[]>("GET_DEBUG_LOGS")]);
                      // Strip base64 screenshots so the export stays small & shareable.
                      const slim = (nl || []).map((e: any) => { const { screenshot, ...rest } = e; return rest; });
                      const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), summary: buildDebugSummary(sl || []), syncLog: sl, navLog: slim }, null, 2)], { type: "application/json" });
                      const a = document.createElement("a");
                      a.href = URL.createObjectURL(blob);
                      a.download = `revoke-debug-${new Date().toISOString().slice(0,19).replace(/:/g,"-")}.json`;
                      a.click();
                    }}
                    style={{ fontSize: 10, background: "#7c3aed", border: "none", borderRadius: 4, padding: "2px 8px", color: "#ffffff", cursor: "pointer", fontWeight: 700 }}
                  >⬇ Export</button>
                  <button onClick={() => msg("CLEAR_NAV_LOG").then(() => setNavLog([]))}
                    style={{ fontSize: 10, background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 4, padding: "2px 7px", color: "#6b7280", cursor: "pointer" }}>Clear</button>
                </div>
              </div>

              {navLog.length === 0 && (
                <div style={{ color: "#6b7280", fontSize: 11, textAlign: "center", padding: "20px 0" }}>
                  No activity yet. Run a sync to see live AI navigation steps.
                </div>
              )}

              {navLog.map((entry: any, i: number) => {
                const isNav = entry.phase === "navigate";
                const isExtract = entry.phase === "extract";
                const isExtractPass = entry.phase === "extract_pass";
                const isDone = entry.type === "done";
                const isFailed = entry.type === "failed";
                const isError = !!entry.error;

                const color = isDone ? "#059669" : isFailed || isError ? "#dc2626" : isExtract ? "#0d9488" : isExtractPass ? "#0284c7" : "#1f2937";
                const bg = isDone ? "rgba(52,211,153,0.05)" : isFailed || isError ? "rgba(248,113,113,0.05)" : "transparent";

                return (
                  <div key={i} style={{ padding: "6px 8px", marginBottom: 3, background: bg, borderRadius: 5, borderLeft: `2px solid ${color}`, fontFamily: "monospace", fontSize: 11 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2 }}>
                      <span style={{ color: "#4b5563", fontSize: 9, flexShrink: 0 }}>{new Date(entry.ts).toLocaleTimeString()}</span>
                      {entry.platform && <PlatformIcon platform={entry.platform} size={10} />}
                      {isNav && <span style={{ color: "#6b7280", fontSize: 9 }}>step {entry.step}</span>}
                      <span style={{ fontWeight: 700, fontSize: 10, color, textTransform: "uppercase" }}>
                        {isNav ? entry.type : isExtract ? `extract done` : isExtractPass ? `pass ${entry.pass}` : entry.phase}
                      </span>
                      {isExtractPass && <span style={{ color: "#0284c7", fontSize: 10 }}>{entry.appsThisPass} apps · hasMore={String(entry.hasMore)}</span>}
                      {isExtract && <span style={{ color: "#0d9488", fontSize: 10 }}>{entry.appsFound} total · {entry.passes} passes</span>}
                    </div>

                    {/* Thinking */}
                    {entry.thinking && (
                      <div style={{ color: "#1f2937", marginBottom: 2, lineHeight: 1.4 }}>{entry.thinking}</div>
                    )}

                    {/* Action details */}
                    {entry.selector && <div style={{ color: "#d97706" }}>selector: <span style={{ color: "#1f2937" }}>{entry.selector}</span></div>}
                    {entry.url && <div style={{ color: "#d97706" }}>url: <span style={{ color: "#1f2937", wordBreak: "break-all" }}>{entry.url}</span></div>}
                    {entry.text && <div style={{ color: "#d97706" }}>type: <span style={{ color: "#1f2937" }}>"{entry.text}"</span></div>}
                    {entry.scrollY && <div style={{ color: "#d97706" }}>scroll: <span style={{ color: "#1f2937" }}>{entry.scrollY}px</span></div>}
                    {entry.reason && <div style={{ color: "#dc2626" }}>reason: {entry.reason}</div>}
                    {entry.pageDescription && <div style={{ color: "#059669" }}>confirmed: {entry.pageDescription}</div>}

                    {/* Screenshot thumbnail — what Gemini actually saw */}
                    {entry.screenshot && (
                      <div style={{ marginTop: 5 }}>
                        <details>
                          <summary style={{ color: "#6b7280", fontSize: 10, cursor: "pointer", userSelect: "none" }}>
                            📷 screenshot {entry.pageUrl ? `· ${entry.pageUrl.slice(0, 50)}` : ""}
                          </summary>
                          <img
                            src={entry.screenshot}
                            alt={`step ${entry.step} screenshot`}
                            style={{ width: "100%", borderRadius: 4, marginTop: 4, border: "1px solid #d8dde3" }}
                          />
                        </details>
                      </div>
                    )}

                    {/* Extract pass app names */}
                    {isExtractPass && entry.newApps?.length > 0 && (
                      <div style={{ color: "#6b7280", fontSize: 10, marginTop: 2 }}>
                        {entry.newApps.slice(0, 5).join(", ")}{entry.newApps.length > 5 ? ` +${entry.newApps.length - 5} more` : ""}
                      </div>
                    )}
                    {isExtract && entry.appNames?.length > 0 && (
                      <div style={{ color: "#6b7280", fontSize: 10, marginTop: 2 }}>
                        {entry.appNames.slice(0, 8).join(", ")}{entry.appNames.length > 8 ? ` +${entry.appNames.length - 8} more` : ""}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* SYNC LOG — post-run summary per platform */}
          {debugSubTab === "synclog" && (
            <div style={{ flex: 1, overflowY: "auto", padding: "8px 14px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <span style={{ fontSize: 10, color: "#6b7280" }}>Post-run sync summaries</span>
                <button onClick={() => msg("CLEAR_DEBUG_LOGS").then(() => setDebugLogs([]))}
                  style={{ fontSize: 10, background: "#f1f3f5", border: "1px solid #d8dde3", borderRadius: 4, padding: "2px 7px", color: "#6b7280", cursor: "pointer" }}>Clear</button>
              </div>

              {debugLogs.length === 0 && (
                <div style={{ color: "#6b7280", fontSize: 11, textAlign: "center", padding: "20px 0" }}>No sync logs yet. Run a sync first.</div>
              )}

              {debugLogs.map((log: any, idx: number) => (
                <div key={idx} style={{ marginBottom: 8, border: "1px solid #eaedf1", borderRadius: 6, overflow: "hidden" }}>
                  <div onClick={() => setDebugExpanded(p => ({ ...p, [idx]: !p[idx] }))}
                    style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", background: "#f1f3f5", cursor: "pointer" }}>
                    <span style={{ fontSize: 10, fontWeight: 700, color: log.buildResult > 0 ? "#059669" : log.finalError ? "#dc2626" : "#d97706" }}>
                      {log.buildResult > 0 ? `✓ ${log.buildResult}` : log.finalError ? "✗" : "○ 0"}
                    </span>
                    <PlatformIcon platform={log.platform} size={12} />
                    <span style={{ flex: 1, fontSize: 11, fontWeight: 600 }}>{PLATFORMS[log.platform]?.label}</span>
                    {log.needsLogin && <span style={{ fontSize: 8, color: "#d97706", border: "1px solid rgba(251,191,36,0.3)", borderRadius: 3, padding: "0 4px" }}>login</span>}
                    <span style={{ fontSize: 9, color: "#7c3aed", fontWeight: 600 }}>{log.tier || log.mode}</span>
                    {log.durationMs != null && <span style={{ fontSize: 9, color: "#4b5563" }}>{(log.durationMs / 1000).toFixed(1)}s</span>}
                    <span style={{ fontSize: 9, color: "#4b5563" }}>{new Date(log.timestamp).toLocaleTimeString()}</span>
                    <ChevronRight size={11} color="#6b7280" style={{ transform: debugExpanded[idx] ? "rotate(90deg)" : "none" }} />
                  </div>
                  {debugExpanded[idx] && (
                    <div style={{ padding: "7px 10px", fontSize: 10, fontFamily: "monospace" }}>
                      {(log.settingsUrl || log.pageTotal != null || log.appsFound != null) && (
                        <div style={{ marginBottom: 5, color: "#64748b" }}>
                          {log.settingsUrl && <div><span style={{ color: "#d97706" }}>target: </span><span style={{ wordBreak: "break-all" }}>{log.settingsUrl}</span></div>}
                          <div>found <span style={{ color: "#1f2937" }}>{log.appsFound ?? log.buildResult}</span>{log.pageTotal ? ` of ${log.pageTotal} advertised` : ""} apps</div>
                        </div>
                      )}
                      {log.fallbackReason && <div style={{ color: "#d97706", marginBottom: 4 }}>fallback: {log.fallbackReason}</div>}
                      {log.scraperInput && <div style={{ marginBottom: 5 }}><span style={{ color: "#d97706" }}>page: </span><span style={{ color: "#1f2937" }}>{log.scraperInput.url}</span><br/><span style={{ color: "#6b7280" }}>{log.scraperInput.title} · {log.scraperInput.readyState}</span></div>}
                      {log.scraperRaw && <pre style={{ margin: 0, color: "#1f2937", whiteSpace: "pre-wrap", wordBreak: "break-all", maxHeight: 180, overflowY: "auto", background: "#ffffff", padding: 6, borderRadius: 4, marginBottom: 5 }}>{JSON.stringify(log.scraperRaw, null, 2)}</pre>}
                      {log.scraperError && <div style={{ color: "#dc2626", marginBottom: 3 }}>error: {log.scraperError}</div>}
                      {log.finalError && <div style={{ color: "#dc2626" }}>final: {log.finalError}</div>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes pgFade { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }
        * { -webkit-font-smoothing: antialiased; }

        /* Smooth, consistent interactions */
        button, [data-testid="app-row"], input, select, a { transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, color 0.12s ease, opacity 0.12s ease; }
        button { opacity: 1; }
        button:not(:disabled):hover { filter: brightness(0.97); }
        button:disabled { opacity: 0.5; cursor: not-allowed !important; }

        /* Inputs: accent focus ring */
        input:focus, select:focus, textarea:focus {
          outline: none;
          border-color: #0d9488 !important;
          box-shadow: 0 0 0 3px rgba(13,148,136,0.15);
        }
        select option { background: #ffffff; color: #1f2937; }
        input[type="checkbox"] { width: 14px; height: 14px; accent-color: #0d9488; cursor: pointer; }

        /* App rows: subtle hover */
        [data-testid="app-row"]:hover { background: #f8fafc !important; }

        ::selection { background: rgba(13,148,136,0.18); }
      `}</style>
    </div>
  );
}

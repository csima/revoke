import { useState, type CSSProperties } from "react";
import { Globe } from "lucide-react";
import type { AppEntry, Settings as StoredSettings } from "../lib/types";
import { accountKey } from "../lib/merge";

export function msg<T = any>(type: string, extra: object = {}): Promise<T> {
  return chrome.runtime.sendMessage({ type, ...extra });
}

/** Chrome extensions use uninstall (active or disabled); OAuth apps use revoke when active. */
export function canRevokeApp(app: AppEntry): boolean {
  if (app.status === "revoked") return false;
  if (app.platform === "chrome") return app.status === "active" || app.status === "disabled";
  return app.status === "active";
}

export type RevokeOutcome = { ok: boolean; error?: string; detail?: string };

/**
 * Uninstall a Chrome extension from the side panel, where the user's click
 * happened: Chrome may refuse to let a background worker uninstall another
 * extension without a user gesture. Chrome shows its own confirmation dialog.
 * The background records the result once Chrome agrees the extension is gone.
 */
export async function uninstallChromeExtension(app: AppEntry): Promise<RevokeOutcome> {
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

export function revokeActionLabel(app: AppEntry): string {
  return app.platform === "chrome" ? "Uninstall extension" : "Revoke access";
}

/** Save a partial settings object. The background merges it over what is stored,
 *  so one section saving can never erase another section's fields. */
export async function saveSettingsPatch(patch: Partial<StoredSettings>): Promise<void> {
  try {
    const res = await msg<{ ok?: boolean; error?: string }>("SAVE_SETTINGS", { settings: patch });
    if (res?.ok) return;
  } catch { /* service worker unavailable — fall through to a direct merge */ }
  const { settings = {} } = await chrome.storage.local.get({ settings: {} });
  await chrome.storage.local.set({ settings: { ...settings, ...patch } });
}

/** Short label for the account an app belongs to (only shown when a platform has several). */
export function accountLabel(app: AppEntry): string {
  return app.accountEmail || (accountKey(app) ? `account ${app.accountIndex! + 1}` : "default account");
}

export const KIND_LABELS: Record<string, string> = {
  "oauth": "OAuth app",
  "github-app-authorization": "GitHub App (authorized)",
  "github-app-installation": "GitHub App (installed)",
};

export const SYNC_PLATFORMS = ["chrome", "google", "github", "linkedin", "facebook", "microsoft", "x", "discord"];

export const PLATFORMS: Record<string, { label: string }> = {
  google: { label: "Google" },
  github: { label: "GitHub" },
  chrome: { label: "Chrome" },
  linkedin: { label: "LinkedIn" },
  facebook: { label: "Facebook" },
  microsoft: { label: "Microsoft" },
  x: { label: "X" },
  discord: { label: "Discord" },
};

export function platformLabel(platform: string): string {
  return PLATFORMS[platform]?.label ?? platform;
}

/** Platforms whose per-app permissions can be fetched on demand (detail pages). */
export const ENRICHABLE = new Set(["google", "microsoft", "x"]);

/** Display order: what needs attention first; "unknown" is unrated, so it sits above "low". */
export const RISK_LEVELS = ["high", "medium", "unknown", "low"] as const;
export type RiskKey = (typeof RISK_LEVELS)[number];

export const RISK_META: Record<RiskKey, { label: string; group: string; dot: CSSProperties }> = {
  high: { label: "High", group: "High risk", dot: { background: "var(--danger)" } },
  medium: { label: "Medium", group: "Medium risk", dot: { background: "var(--warn)" } },
  unknown: { label: "Unrated", group: "Not rated", dot: { background: "var(--surface)", boxShadow: "inset 0 0 0 2px var(--quiet)" } },
  low: { label: "Low", group: "Low risk", dot: { background: "var(--quiet)" } },
};

export function riskKey(level: string): RiskKey {
  return level === "high" || level === "medium" || level === "low" ? level : "unknown";
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function PlatformIcon({ platform, size = 14 }: { platform: string; size?: number }) {
  const s = size;
  const p = { width: s, height: s, viewBox: "0 0 24 24", "aria-hidden": true, style: { flex: "none" } } as const;
  switch (platform) {
    case "google": return (<svg {...p}><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>);
    case "github": return (<svg {...p} fill="#101418"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844a9.59 9.59 0 012.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"/></svg>);
    case "chrome": return (<svg {...p}><circle cx="12" cy="12" r="4" fill="#fff"/><circle cx="12" cy="12" r="3" fill="#4285F4"/><path d="M12 8h8.66A10 10 0 003.55 6.5L7.5 13.5A4 4 0 0112 8z" fill="#EA4335"/><path d="M20.66 8H12a4 4 0 013.46 6L19.45 21A10 10 0 0020.66 8z" fill="#FBBC05"/><path d="M15.46 14L11.5 21a10 10 0 01-7.95-14.5L7.5 13.5A4 4 0 0015.46 14z" fill="#34A853"/></svg>);
    case "linkedin": return (<svg {...p} fill="#0A66C2"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>);
    case "facebook": return (<svg {...p} fill="#1877f2"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>);
    case "microsoft": return (<svg {...p}><path fill="#f25022" d="M1 1h10v10H1z"/><path fill="#00a4ef" d="M13 1h10v10H13z"/><path fill="#7fba00" d="M1 13h10v10H1z"/><path fill="#ffb900" d="M13 13h10v10H13z"/></svg>);
    case "x": return (<svg {...p} fill="#101418"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>);
    case "discord": return (<svg {...p} fill="#5865F2"><path d="M20.317 4.37a19.791 19.791 0 00-4.885-1.515.074.074 0 00-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 00-5.487 0 12.64 12.64 0 00-.617-1.25.077.077 0 00-.079-.037A19.736 19.736 0 003.677 4.37a.07.07 0 00-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 00.031.057 19.9 19.9 0 005.993 3.03.078.078 0 00.084-.028 14.09 14.09 0 001.226-1.994.076.076 0 00-.041-.106 13.107 13.107 0 01-1.872-.892.077.077 0 01-.008-.128 10.2 10.2 0 00.372-.292.074.074 0 01.077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 01.078.01c.12.098.246.198.373.292a.077.077 0 01-.006.127 12.299 12.299 0 01-1.873.892.077.077 0 00-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 00.084.028 19.839 19.839 0 006.002-3.03.077.077 0 00.032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 00-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>);
    default: return <Globe size={s} color="#6B7580" aria-hidden />;
  }
}

/** "unknown" means the platform shows no permission data for this app. It is not "low". */
export function RiskPill({ level }: { level: string }) {
  const key = riskKey(level);
  return (
    <span data-testid="risk-pill" data-level={key} className={`pill pill-${key}`}
      title={key === "unknown" ? "Not rated — this platform doesn't list the app's permissions" : `${key} risk`}>
      {key === "unknown" ? "Not rated" : `${RISK_META[key].label} risk`}
    </span>
  );
}

export function AppIcon({ iconUrl, name, size = 36 }: { iconUrl: string | null; name: string; size?: number }) {
  const [err, setErr] = useState(false);
  const box = { width: size, height: size, fontSize: Math.round(size * 0.36), borderRadius: Math.round(size / 4) };
  if (iconUrl && !err) return <img className="app-icon" src={iconUrl} alt="" style={box} onError={() => setErr(true)} />;
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
  return <span className="app-icon" aria-hidden style={box}>{initials}</span>;
}

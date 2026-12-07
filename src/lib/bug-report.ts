/** Default inbox for bug reports. Override in Settings or edit here before release. */
export const DEFAULT_BUG_REPORT_EMAIL = "";

/** Many mail clients truncate mailto bodies around this size. */
export const MAILTO_BODY_WARN_CHARS = 6000;

/** What we always scan for when building a bug report. */
export const PRIVACY_CHECKS = [
  "Gemini API key and other secret settings fields",
  "AI navigation screenshots (base64 image data)",
  "Configured account emails, logins, and notes",
  "Names of your connected apps and extensions (replaced with [app])",
  "Email addresses in log messages and errors",
  "OAuth tokens, API keys, and JWTs in free text",
  "Session/auth tokens in URL query parameters",
  "Typed text from AI “type” actions in older logs",
  "Long base64 blobs",
] as const;

export interface PrivacyRemoval {
  label: string;
  detail: string;
}

export interface PrivacySanitizationReport {
  checked: string[];
  removed: PrivacyRemoval[];
}

export interface BugReportPayload {
  privacy: PrivacySanitizationReport;
  exportedAt: string;
  extensionVersion: string;
  userAgent: string;
  environment: {
    aiEnabled: boolean;
    geminiModel: string | null;
    hasGeminiKey: boolean;
    configuredAccountCount: number;
  };
  appsSummary: { total: number; active: number; byPlatform: Record<string, number> };
  summary: string;
  syncLog: unknown[];
  navLog: unknown[];
  recentAudit: unknown[];
}

/** AI navigation narration ("thinking", page descriptions) is free text written
 *  by the model about what was on screen. Known app names, emails and tokens are
 *  scrubbed from it, but review it before sending. */
export const PRIVACY_CAVEAT =
  "AI navigation notes describe what was on screen in the model's own words — skim them before sending.";

type RemovalCounter = Map<string, number>;

interface SanitizeContext {
  counts: RemovalCounter;
  /** Matches any known app name as a whole token, or null when none are known. */
  appNameRe: RegExp | null;
}

/** Keys whose value is one app name. */
const APP_NAME_KEYS = new Set(["appName", "revoke"]);
/** Keys whose value is a list of app names / app records. */
const APP_LIST_KEYS = new Set(["appNames", "newApps", "missing", "extra"]);
/** Free-text keys where a quoted string is an app name (`"Foo" not found`). */
const QUOTED_NAME_KEYS = new Set(["detail", "error", "finalError", "scraperError", "finalerror", "scrapererror"]);
const QUOTED_RE = /"[^"\n]{1,80}"/g;

function buildAppNameRe(names: string[] | undefined): RegExp | null {
  const uniq = Array.from(new Set((names || []).map(n => (n || "").trim()).filter(n => n.length >= 3)))
    .sort((a, b) => b.length - a.length)
    .slice(0, 2000);
  if (!uniq.length) return null;
  const esc = uniq.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![A-Za-z0-9])(?:${esc.join("|")})(?![A-Za-z0-9])`, "g");
}

const OMIT_KEYS = new Set([
  "geminiApiKey", "apiKey", "api_key", "password", "passwd", "secret",
  "access_token", "refresh_token", "authorization", "cookie", "cookies",
  "screenshot", "screenshotDataUrl",
  "accounts", // replaced by configuredAccountCount in environment
]);

const REDACT_KEY_NAMES = new Set([
  "email", "accountEmail", "login", "note", "notes", "text",
]);

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const GEMINI_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const OPENAI_KEY_RE = /\bsk-[a-zA-Z0-9]{20,}\b/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi;
const LONG_B64_RE = /[A-Za-z0-9+/]{120,}={0,2}/g;

const SENSITIVE_URL_PARAMS = [
  "token", "access_token", "refresh_token", "code", "session", "auth",
  "key", "api_key", "password", "oauth", "credential", "sig",
];

function bump(counts: RemovalCounter, label: string, n = 1) {
  counts.set(label, (counts.get(label) || 0) + n);
}

function redactFreeText(value: string, ctx: SanitizeContext): string {
  const counts = ctx.counts;
  let s = value;
  const apply = (re: RegExp, label: string) => {
    const matches = s.match(re);
    if (matches?.length) {
      bump(counts, label, matches.length);
      s = s.replace(re, `[${label}]`);
    }
  };
  apply(EMAIL_RE, "email address");
  apply(GEMINI_KEY_RE, "API key");
  apply(OPENAI_KEY_RE, "API key");
  apply(JWT_RE, "token");
  apply(BEARER_RE, "Bearer token");
  apply(LONG_B64_RE, "base64 data");
  if (ctx.appNameRe) {
    ctx.appNameRe.lastIndex = 0;
    apply(ctx.appNameRe, "app");
  }
  return s;
}

function sanitizeUrl(url: string, ctx: SanitizeContext): string {
  const counts = ctx.counts;
  try {
    const u = new URL(url);
    let n = 0;
    for (const key of [...u.searchParams.keys()]) {
      const low = key.toLowerCase();
      if (SENSITIVE_URL_PARAMS.some(p => low.includes(p))) {
        u.searchParams.set(key, "[redacted]");
        n++;
      }
    }
    if (n) bump(counts, "URL query parameter", n);
    return u.toString();
  } catch {
    return redactFreeText(url, ctx);
  }
}

function sanitizeValue(key: string, value: unknown, ctx: SanitizeContext, parent?: Record<string, unknown>): unknown {
  const counts = ctx.counts;
  const low = key.toLowerCase();

  if (OMIT_KEYS.has(key) || OMIT_KEYS.has(low)) {
    bump(counts, key === "screenshot" || key === "screenshotDataUrl" ? "screenshot" : "secret field");
    return undefined;
  }

  // App names: a single name, or a list of names / extracted app records.
  if (APP_NAME_KEYS.has(key) && typeof value === "string") {
    if (key === "appName" && value === "Sync") return value; // the sync audit row, not an app
    if (value.trim()) bump(counts, "app");
    return value.trim() ? "[app]" : value;
  }
  if ((APP_LIST_KEYS.has(key) || (key === "apps" && parent && "passes" in parent)) && Array.isArray(value)) {
    if (value.length) bump(counts, "app", value.length);
    return `[${value.length} app name${value.length === 1 ? "" : "s"} redacted]`;
  }

  if (typeof value === "string") {
    if (REDACT_KEY_NAMES.has(key) || REDACT_KEY_NAMES.has(low)) {
      if (value.trim()) bump(counts, key === "text" && parent?.type === "type" ? "typed input" : key);
      return value.trim() ? "[redacted]" : value;
    }
    if (key === "url" || low === "url" || low === "settingsurl" || low === "pageurl") {
      return sanitizeUrl(value, ctx);
    }
    if (key === "text" && parent?.type === "type") {
      if (value.trim()) bump(counts, "typed input");
      return "[redacted]";
    }
    let text = value;
    if (QUOTED_NAME_KEYS.has(key)) {
      const quoted = text.match(QUOTED_RE);
      if (quoted?.length) {
        bump(counts, "app", quoted.length);
        text = text.replace(QUOTED_RE, '"[app]"');
      }
    }
    return redactFreeText(text, ctx);
  }

  if (Array.isArray(value)) {
    return value
      .map((item, i) => sanitizeValue(String(i), item, ctx))
      .filter(item => item !== undefined);
  }

  if (value && typeof value === "object") {
    return sanitizeObject(value as Record<string, unknown>, ctx);
  }

  return value;
}

function sanitizeObject(obj: Record<string, unknown>, ctx: SanitizeContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    const cleaned = sanitizeValue(key, value, ctx, obj);
    if (cleaned !== undefined) out[key] = cleaned;
  }
  return out;
}

function countsToRemovals(counts: RemovalCounter): PrivacyRemoval[] {
  const labels: Record<string, string> = {
    "secret field": "Secret settings fields",
    "screenshot": "Navigation screenshots",
    "email address": "Email addresses in text",
    "API key": "API key patterns in text",
    "token": "Token/JWT patterns in text",
    "Bearer token": "Bearer tokens in text",
    "base64 data": "Long base64 blobs",
    "URL query parameter": "Sensitive URL query parameters",
    "typed input": "AI typed input (e.g. login fields)",
    "app": "App and extension names",
    "email": "Email fields",
    "accountEmail": "Account email fields",
    "login": "Login/username fields",
    "notes": "User notes",
    "note": "User notes",
    "text": "Sensitive text fields",
    "typed text redacted": "Typed text fields",
  };

  return [...counts.entries()]
    .filter(([, n]) => n > 0)
    .map(([key, n]) => ({
      label: labels[key] || key,
      detail: n === 1 ? "1 occurrence" : `${n} occurrences`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function sanitizeBugReportPayload(
  raw: Omit<BugReportPayload, "privacy"> & { privacy?: PrivacySanitizationReport },
  opts: { appNames?: string[] } = {},
): { payload: BugReportPayload; privacy: PrivacySanitizationReport } {
  const counts: RemovalCounter = new Map();
  const ctx: SanitizeContext = { counts, appNameRe: buildAppNameRe(opts.appNames) };
  const { privacy: _drop, ...rest } = raw;
  const clone = JSON.parse(JSON.stringify(rest)) as Omit<BugReportPayload, "privacy">;
  const sanitized = sanitizeObject(clone as unknown as Record<string, unknown>, ctx) as unknown as Omit<
    BugReportPayload,
    "privacy"
  >;

  const removed = countsToRemovals(counts);
  const privacy: PrivacySanitizationReport = {
    checked: [...PRIVACY_CHECKS],
    removed: removed.length
      ? removed
      : [{ label: "Nothing sensitive detected", detail: "No matching fields in this export" }],
  };

  return { payload: { ...sanitized, privacy }, privacy };
}

/** One-line-per-run sync summary (no screenshots). */
export function buildDebugSummary(syncLog: any[]): string {
  if (!syncLog.length) return "No sync logs yet — run a Sync first.";
  const lines = syncLog.map((l) => {
    const t = l.timestamp ? new Date(l.timestamp).toLocaleTimeString() : "";
    const tier = l.tier || l.mode || "?";
    const count = l.appsFound != null ? l.appsFound : l.buildResult;
    const total = l.pageTotal ? `/${l.pageTotal}` : "";
    const dur = l.durationMs != null ? ` ${(l.durationMs / 1000).toFixed(1)}s` : "";
    const flags = [
      l.needsLogin ? "needsLogin" : "",
      l.fallbackReason ? `fallback="${l.fallbackReason}"` : "",
      l.scraperError ? `scraperErr="${l.scraperError}"` : "",
      l.finalError ? `ERROR="${l.finalError}"` : "",
    ].filter(Boolean).join(" ");
    return `${t}  ${String(l.platform).padEnd(10)} [${tier}] ${count}${total} apps${dur}${flags ? "  " + flags : ""}`;
  });
  return `Revoke debug summary (${new Date().toLocaleString()})\n` + lines.join("\n");
}

export function slimNavLog(entries: unknown[]): unknown[] {
  return (entries || []).map((e: any) => {
    const { screenshot, screenshotDataUrl, ...rest } = e;
    return rest;
  });
}

function augmentPrivacyReport(
  privacy: PrivacySanitizationReport,
  extras: PrivacyRemoval[],
): PrivacySanitizationReport {
  const removed = [
    ...extras,
    ...privacy.removed.filter(r => r.label !== "Nothing sensitive detected"),
  ];
  return {
    checked: privacy.checked,
    removed: removed.length ? removed : privacy.removed,
  };
}

export function buildBugReportPayload(input: {
  syncLog: unknown[];
  navLog: unknown[];
  apps: { platform: string; status: string; notes?: string | null; name?: string }[];
  settings: Record<string, unknown>;
  auditLog: unknown[];
  summary: string;
}): BugReportPayload {
  const byPlatform: Record<string, number> = {};
  for (const a of input.apps) {
    byPlatform[a.platform] = (byPlatform[a.platform] || 0) + 1;
  }

  const accounts = (input.settings.accounts || {}) as Record<string, unknown[]>;
  const accountCount = Object.values(accounts).reduce((n, arr) => n + (Array.isArray(arr) ? arr.length : 0), 0);
  const notesCount = input.apps.filter(a => a.notes?.trim()).length;

  const raw = {
    exportedAt: new Date().toISOString(),
    extensionVersion: chrome.runtime.getManifest().version,
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
    environment: {
      aiEnabled: input.settings.aiEnabled !== false,
      geminiModel: (input.settings.geminiModel as string) || null,
      hasGeminiKey: !!(input.settings.geminiApiKey as string),
      configuredAccountCount: accountCount,
    },
    appsSummary: {
      total: input.apps.length,
      active: input.apps.filter(a => a.status === "active").length,
      byPlatform,
      appsWithUserNotes: notesCount,
    },
    summary: input.summary,
    syncLog: input.syncLog,
    navLog: slimNavLog(input.navLog),
    recentAudit: (input.auditLog || []).slice(0, 15),
  };

  const extras: PrivacyRemoval[] = [];
  if (input.settings.geminiApiKey) {
    extras.push({ label: "Gemini API key", detail: "Omitted from export (only hasGeminiKey: true is included)" });
  }
  if (accountCount > 0) {
    extras.push({
      label: "Configured accounts",
      detail: `Omitted ${accountCount} saved account(s) (emails and logins not exported)`,
    });
  }
  if (notesCount > 0) {
    extras.push({
      label: "Per-app user notes",
      detail: `Not exported (${notesCount} app(s) have notes; only a count is included)`,
    });
  }

  const appNames = input.apps.map(a => a.name || "").filter(Boolean);
  const { payload, privacy } = sanitizeBugReportPayload(raw, { appNames });
  const mergedPrivacy = augmentPrivacyReport(privacy, extras);
  return { ...payload, privacy: mergedPrivacy };
}

export function formatPrivacySummary(privacy: PrivacySanitizationReport): string {
  const lines = [
    "Privacy scan (automatic)",
    "",
    "Checked for:",
    ...privacy.checked.map(c => `  • ${c}`),
    "",
    "Removed or redacted:",
    ...privacy.removed.map(r => `  • ${r.label}: ${r.detail}`),
    "",
    `Note: ${PRIVACY_CAVEAT}`,
  ];
  return lines.join("\n");
}

export function formatReportEmailBody(
  description: string,
  debugText: string,
  privacySummary?: string,
): string {
  const desc = description.trim() || "(no description provided)";
  const parts = [desc, ""];
  if (privacySummary) {
    parts.push("---", privacySummary, "");
  }
  parts.push(
    "---",
    "Debug data (review before sending):",
    "---",
    "",
    debugText.trim(),
  );
  return parts.join("\n");
}

export function buildMailtoUrl(to: string, subject: string, body: string): string {
  const params = new URLSearchParams();
  params.set("subject", subject);
  params.set("body", body);
  return `mailto:${encodeURIComponent(to)}?${params.toString()}`;
}

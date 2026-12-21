export type Platform = "google" | "github" | "chrome" | "linkedin" | "facebook" | "microsoft" | "x" | "discord" | "other";
/** "unknown" = the platform's list page exposes no permission data for the app
 *  (not the same as "low", which means we saw its permissions and they are benign). */
export type RiskLevel = "high" | "medium" | "low" | "unknown";
export type AppStatus = "active" | "revoked" | "disabled" | "unknown";

export interface AppEntry {
  id: string;              // platform_externalId
  platform: Platform;
  name: string;
  description: string | null;
  iconUrl: string | null;
  status: AppStatus;
  scopes: string[];
  riskLevel: RiskLevel;
  accountEmail: string | null;
  authorizedDate: string | null;
  lastUsed: string | null;
  notes: string | null;
  tags: string[];
  riskOverride: boolean;
  revokeUrl: string | null;
  externalId: string;
  /** When Revoke first recorded this app (sync), ISO timestamp. */
  firstSeen?: string | null;
  /** Chrome only: management.installType */
  installType?: string;
  /** Chrome only: extension version */
  version?: string;
  /** When detail-page permission enrichment last completed; skips re-enrichment on sync. */
  enrichedAt?: string | null;
  /** Google only: the /u/<N>/ account index this app was synced from (absent = default account). */
  accountIndex?: number | null;
  /** GitHub only: which settings list the app came from. */
  kind?: "oauth" | "github-app-authorization" | "github-app-installation";
  /** Free-form "last used" text as shown by the platform (e.g. "Last used within the last week"). */
  lastUsedRaw?: string | null;
}

export interface SyncResult {
  platform: string;
  synced: number;
  error?: string;
  needsLogin?: boolean;
  loginUrl?: string;
  /** The sync succeeded but something was left unread (shown beside the count). */
  notice?: string;
  noticeUrl?: string;
  wrongPage?: boolean;
  pageTitle?: string;
  confirmedPage?: boolean;
  debug?: DebugLog;       // full debug trace for this sync run
}

export interface DebugLog {
  platform: string;
  timestamp: string;
  mode: "ai" | "dumb" | "chrome" | "dom" | "revoke";
  // ── Diagnostics (why a run did what it did) ──────────────────────────────────
  tier?: "data-first" | "ai" | "dumb" | "chrome" | "revoke" | null; // which path produced the result
  settingsUrl?: string | null;     // URL the data-first extractor targeted
  appsFound?: number | null;       // apps the data-first DOM read returned
  pageTotal?: number | null;       // total the page advertised, if any
  needsLogin?: boolean;            // data-first hit a login wall
  fallbackReason?: string | null;  // why AI/dumb ran instead of data-first
  durationMs?: number;             // wall-clock time for the run
  result?: { synced?: number; needsLogin?: boolean; error?: string | null; ok?: boolean } | null;
  steps: DebugStep[];
  scraperInput: { url: string; title: string; readyState: string } | null;
  scraperRaw: any;        // raw object returned by scraper before buildApps
  scraperError: string | null;
  buildResult: number;    // how many AppEntry objects buildApps returned
  finalError: string | null;
}

export interface DebugStep {
  n: number;
  type: string;
  thinking: string;
  url: string;
  screenshotDataUrl?: string; // only captured on done/failed steps
}

export interface AuditEntry {
  id: number;
  platform: string;
  action: string;
  appName: string;
  detail?: string;
  timestamp: string;
}

export interface AccountConfig {
  email: string;          // display label / email
  accountIndex?: number;  // Google: /u/0/, /u/1/ etc. Absent = whichever account is the default
  login?: string;         // legacy (unused)
  note?: string;          // user note e.g. "work", "personal"
}

export interface Settings {
  geminiApiKey?: string;
  geminiModel?: string;
  aiEnabled?: boolean;
  bugReportEmail?: string;
  /** Only Google supports several signed-in accounts (via /u/<N>/ URLs). */
  accounts?: Record<string, AccountConfig[]>;
}

/** What an injected list-page extractor returns for one app row. */
export interface PageApp {
  externalId?: string;
  name: string;
  iconUrl: string | null;
  href?: string | null;
  kind?: AppEntry["kind"];
  lastUsedRaw?: string | null;
  /** Permissions, when the extractor could read them (GitHub reads each app's page). */
  scopes?: string[];
  authorizedDate?: string | null;
}

export interface PageListResult {
  ready?: boolean;
  error?: string;
  /** Lists of these kinds could not be read; apps stored from them are kept. */
  unreadKinds?: string[];
  notice?: string;
  noticeUrl?: string;
  apps: PageApp[];
  accountEmail: string | null;
  pageTotal: number | null;
  needsLogin: boolean;
}

export interface RevokeResult {
  ok: boolean;
  error?: string;
  detail?: string;
}

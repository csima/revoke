import type { RiskLevel } from "./types";

// A permission is rated on its own text:
//   high    it can change, delete, send or administer things, or controls
//           private repositories
//   low     it is one of a short list of basic sign-in permissions (who you
//           are, your email address) — the baseline every "Sign in with …" has
//   medium  everything else. An unrecognised permission is NOT assumed to be
//           harmless: "low" has to be earned by matching the benign list.
// The app's level is the highest of its permissions.
const HIGH: RegExp[] = [
  /\bsend (e-?)?mail/, /\bdelet/, /\bwrit/, /\badmin/, /\bfull (access|control)/,
  /\bmanag/, /\bpush\b/, /\brepo\b/, /\bworkflows?\b/, /\bgpg_key/,
  /\bread all text you type/, /read\/write all site data/, /\baccess browsing history/,
  /\bintercept network/, /\bclipboardread\b/, /\bread clipboard/,
  /\bprivate repositor/,
  /\bedit\b/, /\bupdate\b/, /\bmodify\b/,
];

const BENIGN: RegExp[] = [
  /^no permissions?$/,
  /^show notifications$/,
  /\bverify your (\w+ )?identity/,
  /\bknow what resources you can access/,
  /\bopenid\b/,
  /\bpersonal info\b/,
  /\bname and (profile )?picture/,
  /\bselected repositories\b/,
  /^no repository access$/,
];
// Seeing the account's own email address is part of basic sign-in; reading
// other people's addresses (contacts) is not, and neither is a permission that
// bundles the address with something else ("email address and calendar").
const OWN_EMAIL = /\bemail address(es)?\b/;
const OTHER_PEOPLE = /\bcontacts?\b|\bpeople\b|\bothers?\b|\bfriends?\b/;
const BUNDLED = /,|&|\band\b|\bplus\b/;

export function rateScope(scope: string): RiskLevel {
  const t = (scope || "").toLowerCase().trim();
  if (!t) return "low";
  if (HIGH.some(r => r.test(t))) return "high";
  if (BENIGN.some(r => r.test(t))) return "low";
  if (OWN_EMAIL.test(t) && !OTHER_PEOPLE.test(t) && !BUNDLED.test(t)) return "low";
  return "medium";
}

// "All repositories" says how far the other permissions reach rather than what
// they are: it raises a medium app to high, and leaves an app with nothing but
// benign permissions alone.
const WIDE_REACH = /\ball repositories\b/i;

export function inferRisk(scopes: string[]): RiskLevel {
  let level: RiskLevel = "low";
  let wide = false;
  for (const s of scopes) {
    if (WIDE_REACH.test(s || "")) { wide = true; continue; }
    const r = rateScope(s);
    if (r === "high") return "high";
    if (r === "medium") level = "medium";
  }
  return wide && level === "medium" ? "high" : level;
}

const LEVEL_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/** Each permission with its own rating, most sensitive first (page order within a level). */
export function rankScopes(scopes: string[] | null | undefined): { scope: string; level: RiskLevel }[] {
  return (scopes || [])
    .filter(s => (s || "").trim())
    .map((scope, i) => ({ scope, level: rateScope(scope), i }))
    .sort((a, b) => (LEVEL_RANK[a.level] - LEVEL_RANK[b.level]) || (a.i - b.i))
    .map(({ scope, level }) => ({ scope, level }));
}

/**
 * One line for a list row: the app's most sensitive permission in the
 * platform's own words, and how many others it has. Null when the platform
 * shows no permissions for the app.
 */
export function summarizeScopes(scopes: string[] | null | undefined): string | null {
  const ranked = rankScopes(scopes);
  if (!ranked.length) return null;
  const rest = ranked.length - 1;
  return rest ? `${ranked[0].scope} +${rest} more` : ranked[0].scope;
}

/**
 * Risk for an app whose permissions come from a platform list/detail page.
 * No permission data at all is "unknown" — not "low": most platforms' list
 * pages simply don't show scopes, and calling that low risk is misleading.
 */
export function riskFromScopes(scopes: string[] | null | undefined): RiskLevel {
  return scopes && scopes.length ? inferRisk(scopes) : "unknown";
}

export function normalizeScopes(permissions: string[], hostPermissions: string[] = []): string[] {
  const labels: string[] = [];

  for (const p of permissions) {
    switch (p) {
      case "tabs": labels.push("Access browser tabs"); break;
      case "history": labels.push("Access browsing history"); break;
      case "bookmarks": labels.push("Access bookmarks"); break;
      case "downloads": labels.push("Manage downloads"); break;
      case "storage": labels.push("Local storage"); break;
      case "cookies": labels.push("Access cookies"); break;
      case "webRequest":
      case "webRequestBlocking": labels.push("Intercept network requests"); break;
      case "clipboardRead": labels.push("Read clipboard"); break;
      case "clipboardWrite": labels.push("Write clipboard"); break;
      case "management": labels.push("Manage other extensions"); break;
      case "notifications": labels.push("Show notifications"); break;
      case "identity": labels.push("Access Google identity"); break;
      case "geolocation": labels.push("Access location"); break;
      case "camera": labels.push("Access camera"); break;
      case "microphone": labels.push("Access microphone"); break;
      case "scripting": labels.push("Inject scripts into pages"); break;
      case "activeTab": labels.push("Access active tab"); break;
      default:
        if (p && !["alarms", "contextMenus", "idle", "unlimitedStorage", "offscreen"].includes(p)) {
          labels.push(p);
        }
    }
  }

  // Host permissions
  const allHosts = hostPermissions.some(h => h.includes("*://*/*") || h === "<all_urls>");
  const manyHosts = hostPermissions.length > 3;
  if (allHosts) {
    labels.push("Read/write all site data");
  } else if (manyHosts) {
    labels.push(`Access ${hostPermissions.length} specific sites`);
  } else {
    for (const h of hostPermissions) {
      try {
        const domain = new URL(h.replace("*://", "https://")).hostname.replace(/^\*\./, "");
        if (domain) labels.push(`Access ${domain}`);
      } catch {}
    }
  }

  return [...new Set(labels)];
}

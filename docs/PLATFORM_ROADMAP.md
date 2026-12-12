# Platform roadmap

Prioritized work for Revoke: **existing platform depth** first, then **new
OAuth providers**. Estimates assume the data-first + optional enrichment pattern
already used for Google/Microsoft.

## Current coverage

| Platform | List sync | Revoke | Permission enrichment | List metadata |
| --- | --- | --- | --- | --- |
| Google | ✅ | ✅ DOM | ✅ background + on-demand | ✅ Linked on (detail) |
| Microsoft (personal) | ✅ | ✅ DOM | ✅ background + on-demand | — |
| GitHub | ✅ OAuth apps, App authorizations, installations | ✅ DOM | ✅ during list sync (each app's page) | ✅ last used; install date for installations |
| LinkedIn | ✅ | ✅ DOM | ❌ | — |
| Facebook | ✅ | ✅ CDP | ❌ | ⚠️ Added on in row, not stored |
| X | ✅ | ✅ DOM | ❌ | List page only |
| Discord | ✅ | ✅ DOM | ❌ | List page only |
| Chrome extensions | ✅ | ✅ API | N/A (scopes from API) | install type only |

---

## Tier A — Existing platforms (highest ROI)

These improve the product without new login flows or legal surface area.

| # | Item | Effort | Impact |
| --- | --- | --- | --- |
| A1 | **Skip re-enrichment** (`enrichedAt`) | Done | Re-sync no longer re-visits every Google/Microsoft detail page |
| A2 | **GitHub `lastUsed`** and permissions | Done | Drawer shows “last used” and each app's permissions; GitHub Apps are listed separately from OAuth apps |
| A3 | **Facebook `authorizedDate`** — parse “Added on &lt;date&gt;” from row text in `src/page/facebook.ts` | Small | Drawer shows when app was connected |
| A4 | **Parallel Google enrichment** (2–3 tabs) | Medium | Cuts ~15–20 min first pass to ~5–8 min |
| A5 | **Microsoft work/school** — `myapps.microsoft.com` / Entra consent UI | Large | Many users only have work accounts |
| A6 | **LinkedIn detail enrichment** — visit per-app settings for scopes | Medium | List page has no scopes |
| A7 | **Settings: “Deep permission scan”** toggle | Small | Users who want fast list-only sync |

---

## Tier B — New platforms (consumer OAuth)

Candidates with a **single “connected apps”** settings page similar to Google.
Ordered by typical audit demand and feasibility.

| Priority | Platform | Settings URL (starting point) | Notes |
| --- | --- | --- | --- |
| B1 | **Apple ID** | `appleid.apple.com` → Sign-In & Security → Apps | High user demand; WebKit-heavy UI, may need CDP clicks |
| B2 | **Amazon** | Amazon account → Login & security → Apps with account access | Similar to Google third-party list |
| B3 | ~~Discord~~ — **done** | User Settings → Authorized Apps | Shipped: list sync + Deauthorize |
| B4 | **Dropbox** | `dropbox.com/account/connected_apps` | Classic OAuth app list |
| B5 | **Adobe** | Adobe account → Privacy → Connected apps | Enterprise + consumer mix |
| B6 | **Spotify** | Account → Apps | Smaller list, simple DOM |
| B7 | **Twitch** | Settings → Connections | Connections ≠ full OAuth audit but useful |
| B8 | **Reddit** | `reddit.com/prefs/apps` | Developer apps + authorized apps differ |
| B9 | ~~**X (Twitter)**~~ | `x.com/settings/connected_apps` | **Done** — data-first list + DOM revoke |
| B10 | **Atlassian** | `id.atlassian.com` manage apps | Jira/Confluence users |
| B11 | **Notion** | My connections | Growing OAuth surface |
| B12 | **Zoom** | Profile → Connected apps | |

**Suggested next new platform:** **Apple ID** — the highest “audit my account”
ask. (Discord, the other early candidate, has shipped.)

---

## Tier C — Defer or out of scope

| Item | Why defer |
| --- | --- |
| Chrome install date from `Preferences` JSON | Not readable inside MV3; needs external tool or native host |
| Okta / Auth0 admin | Org admin product, not personal OAuth |
| AWS IAM | Not consumer “app access”; different mental model |
| Slack workspace admin | Distinct from “Sign in with Google” style connections |
| Password-manager vaults | No standard “connected apps” page |

---

## Implementation checklist (new platform)

1. Probe list page in Playwright (`e2e/_*probe.mjs`) — screenshot + DOM dump.
2. Add `src/page/<platform>.ts` with a `list` op returning `PageListResult`.
3. Register it in `PLATFORMS` (list URL, login URL) and `SYNC_ORDER` in
   `src/background.ts`.
4. Add its hosts to `src/lib/nav-allow.ts` and `public/manifest.json`.
5. Add a fixture to `e2e/mock/platforms.ts` and cover it in `e2e/mock/*.spec.ts`.
6. Oracle in `e2e/oracles.ts` + `validate.spec.ts` gate.
7. If list has no scopes: add `collectDetailHrefs` + `scrapeDetailMeta` branches
   and add the platform to `ENRICHABLE`.
8. If revoke is feasible: add the revoke ops (including `state`) to the page
   module and a `DOM_REVOKERS` entry (CDP if React ignores synthetic clicks).
9. Add it to the "What it covers" table in the README and to this roadmap.

---

## Related docs

- [ARCHITECTURE.md](ARCHITECTURE.md) — how sync, enrich, and revoke work today
- [README.md](../README.md) — what Revoke does, for people using it
- [DEVELOPMENT.md](DEVELOPMENT.md) — building, commands, tests

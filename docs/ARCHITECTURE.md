# Revoke Architecture

Revoke is a Manifest V3 Chrome extension with no backend. All logic runs in a
service worker (`background.ts`) and a React side panel (`App.tsx`). Platform
settings pages are opened in background tabs, scraped or automated via injected
scripts, and optionally assisted by Gemini vision when deterministic paths fail.

## Goals

- **Audit** third-party access across Google, GitHub, LinkedIn, Facebook,
  Microsoft, X, Discord, and installed Chrome extensions from one UI.
- **Prefer deterministic extraction** (DOM/API) over AI for accuracy, cost, and
  speed.
- **Revoke** access with platform-specific automation where possible.
- **Enrich** list-only sync results with per-app permissions and metadata from
  detail pages (Google, Microsoft).
- **Stay local** — credentials and findings live in `chrome.storage.local`; only
  optional Gemini calls leave the machine.

## System context

```mermaid
flowchart TB
  subgraph user["User"]
    SP[Side panel UI]
    TB[Toolbar action]
  end

  subgraph ext["Revoke extension"]
    BG[Service worker<br/>background.ts]
    ST[(chrome.storage.local)]
    SP -->|chrome.runtime.sendMessage| BG
    BG --> ST
    ST -->|onChanged| SP
  end

  subgraph chrome["Chrome platform APIs"]
    MGMT[chrome.management]
    TABS[chrome.tabs / windows]
    SCRIPT[chrome.scripting]
    DBG[chrome.debugger CDP]
  end

  subgraph external["External (optional)"]
    GEMINI[Gemini API]
    PAGES[Platform settings pages]
  end

  BG --> MGMT
  BG --> TABS
  BG --> SCRIPT
  BG --> DBG
  TABS --> PAGES
  SCRIPT --> PAGES
  DBG --> PAGES
  BG -.->|AI nav / extract| GEMINI
```

## Component responsibilities

| Component | Role |
| --- | --- |
| `src/background.ts` | Orchestration only: message routing, sync, enrichment, revoke, debug logging |
| `src/page/*.ts` | One dispatcher per platform, injected into the page: list extraction and each revoke step |
| `src/lib/merge.ts` | Stable ids and the sync merge rules (pure, unit-tested) |
| `src/lib/store.ts` | `mutate()` — serialized read-modify-write for every `chrome.storage.local` key |
| `src/lib/nav-allow.ts` | Hosts the AI navigator is allowed to navigate to |
| `src/components/App.tsx` | Side panel shell: risk-grouped app list, filters, and the sync and revoke runs |
| `src/components/*.tsx` | One file per screen: app detail, sync progress, confirm sheet and revoke progress, activity, settings, debug log, bug report |
| `src/sidepanel.css` | Design tokens and shared styles; the two fonts are bundled, so the panel loads nothing from the network |
| `src/lib/ai-navigator.ts` | Gemini-driven navigation and screenshot-based extraction |
| `src/lib/risk.ts` | Scope normalization and `inferRisk()` |
| `src/lib/types.ts` | Shared types (`AppEntry`, `DebugLog`, `SyncResult`, …) |
| `public/manifest.json` | MV3 permissions and entry points |
| `vite.config.ts` | Dual entry build, HTML flatten, manifest version stamp |

## Message API (UI → background)

The side panel communicates exclusively via `chrome.runtime.sendMessage`:

| Message | Purpose |
| --- | --- |
| `SYNC_PLATFORM` | Sync one platform — for Google, every configured account |
| `SYNC_ALL` | Sync Chrome + every platform |
| `REVOKE_APP` | Revoke one `AppEntry` |
| `ENRICH_APP` | On-demand permission/date enrichment for one app |
| `GET_APPS` / `UPDATE_APP` / `DELETE_APP` | CRUD for stored apps. `UPDATE_APP` takes a patch (`{ id, ...fields }`) merged into the stored record |
| `CLEAR_PLATFORM` | Drop one platform's stored apps |
| `RESET_DATA` | Wipe apps, audit log and debug logs; keep settings |
| `GET_AUDIT_LOG` | Audit history |
| `GET_SETTINGS` / `SAVE_SETTINGS` | Gemini key, model, AI toggle, Google accounts. `SAVE_SETTINGS` takes a patch merged over the stored settings |
| `GET_NAV_STATUS` / `GET_NAV_LOG` / `CLEAR_NAV_LOG` | Live AI navigation status and log |
| `GET_DEBUG_LOGS` / `CLEAR_DEBUG_LOGS` | Per-platform sync debug traces |
| `GET_BUG_REPORT_CONTEXT` | Sanitized debug export for the bug-report dialog |

All handlers are async; responses use `sendResponse` with `return true` for
long-running work.

## Storage model

| Key | Content |
| --- | --- |
| `apps` | `AppEntry[]` — canonical findings |
| `settings` | API key, model, `aiEnabled`, `accounts.google` |
| `auditLog` | Timestamped sync, revoke and manual risk-change events |
| `debugLogs` | Last ~20 `DebugLog` records per sync/revoke |
| `navLog` / `navStatus` | AI navigation steps (screenshots trimmed on older entries) |
| `enrichProgress` | `{ [platform]: { done, total } }` during background enrichment |

The UI subscribes to `chrome.storage.onChanged` for `apps` and `enrichProgress`
so list rows and the **Reading … permissions** bar update without polling.

### Writes are serialized

`chrome.storage` has no transactions, and sync, background enrichment, revoke
and UI edits all read-modify-write the same keys. Every writer in the service
worker therefore goes through `mutate(key, fallback, fn)` (`src/lib/store.ts`),
which queues per key and re-reads the current value inside the lock. The UI
never writes `apps` or `settings` directly; it sends patches.

### `AppEntry` merge rules (`src/lib/merge.ts`)

A sync result is applied with `mergeSync(current, incoming, platform, accountKey)`
against the list as it is *when the scrape finishes*, not a snapshot from before:

- Incoming apps are merged over their stored versions. Kept from the stored
  version: `notes`, `tags`, `riskOverride`, `firstSeen`, `enrichedAt`;
  **`scopes`** and **`riskLevel`** when the list page supplied none but
  enrichment had; **`authorizedDate`** / **`lastUsed`** if already set.
- Stored apps of the same platform + account that the page no longer lists are
  dropped — except entries marked `revoked` (kept as history), and except when
  the page returned suspiciously few apps (more than 10 stored, fewer than half
  returned), in which case nothing is dropped.
- Other platforms and other accounts are untouched.

Stable `id` format: `{platform}[_u{N}][_{kind}]_{slugified_name}`.

- `_u{N}` — additional Google account at `/u/N/` (N ≥ 1). Index 0 is the default
  account and has no prefix, so configuring accounts later does not change ids.
- `_{kind}` — GitHub only: `app` for an installed GitHub App, `ghauth` for a
  GitHub App authorization; OAuth apps have none. The same name in two lists is
  two entries.

### Risk levels

`high` / `medium` / `low` come from `inferRisk(scopes)`. An app whose
permissions were never seen is **`unknown`** (`riskFromScopes`) — most list
pages show no permissions, and that is not the same as low risk. Chrome
extensions always have known permissions.

## Sync pipeline

```mermaid
flowchart TD
  START[SYNC_PLATFORM / SYNC_ALL] --> CHROME{platform === chrome?}
  CHROME -->|yes| MGMT[chrome.management.getAll]
  MGMT --> SAVE[mergeSync + audit + optional enrich]

  CHROME -->|no| DF[tryDataFirst]
  DF --> LOGIN{needsLogin?}
  LOGIN -->|yes| PROMPT[Return needsLogin — no AI]
  LOGIN -->|no| OK{apps.length OK?}
  OK -->|yes| SAVE
  OK -->|no / null| AI{AI enabled + API key?}
  AI -->|yes| NAV[aiNavigate → aiExtract]
  AI -->|no| ERR[Return error — Retry in UI]
  NAV --> SAVE

  SAVE --> ENRICH{canEnrichScopes?}
  ENRICH -->|google / microsoft| BG[enrichPlatformInBackground — fire-and-forget]
  ENRICH -->|other| DONE[Done]
  BG --> DONE
```

### Tier 1: Chrome (`chrome.management`)

- No tab navigation.
- Reads extension metadata, permissions, host permissions, `installType`.
- Uninstall via `chrome.management.uninstall`, called from the side panel (where the click
  happens); the background marks the record revoked after checking the extension is gone.
- **No install timestamp** from the extension API (only Revoke `firstSeen`).

### Tier 2: Data-first (`tryDataFirst`)

Each platform has one dispatcher in `src/page/<platform>.ts`, called as
`page("list")` and run in the page's **MAIN** world via `openTabAndRun`. The
functions are serialized with `Function#toString`, so each must be fully
self-contained (no imports, no module-level references).

| Platform | List URL | Extractor output |
| --- | --- | --- |
| Google | `myaccount.google.com[/u/N]/connections` | names, icons, absolute detail hrefs |
| GitHub | same-origin fetch of `/settings/applications`, `/settings/apps/authorizations`, `/settings/installations` (+ each app's own page) | names per kind, permissions, last used, install date, account login |
| LinkedIn | Permitted services DOM | names + icons |
| Facebook | Apps & Websites (rows with "Added on") | names + icons |
| Microsoft | `account.live.com/consent/Manage` | names + Edit hrefs |
| X | `x.com/settings/connected_apps` | names + detail links |
| Discord | `discord.com/channels/@me/settings/authorized-apps` | names + icons |

`openTabAndRun` creates a **background tab**, waits for `http(s)` (guards against
new-tab override extensions loading `chrome-extension://`), injects the
extractor, and always closes the tab — including on timeout.

**Login wall:** If `needsLogin: true`, sync returns immediately — AI is **not**
used (it cannot authenticate).

**Incomplete list:** A reader that reports `ready: false` or an `error`, or a
count that differs from the page's advertised `pageTotal`, is never merged. For
Google, GitHub, LinkedIn, Facebook and X the sync then fails with "Could not
read the … page" (no AI fallback); nothing stored is changed.

**A list behind "Confirm access" (GitHub):** GitHub can answer one of its three
lists with its sudo-mode page while the others load (seen December 2026 for
`/settings/apps/authorizations`). Each list is complete by itself, so the
reader returns the lists that loaded plus `unreadKinds`, `notice` and
`noticeUrl`. `mergeSync` keeps stored apps of an unread kind (`keep`), and the
sync screen shows the notice with a button that opens the list. If all three
ask, the sync fails and nothing is changed.

**Multiple Google accounts:** `syncPlatform("google")` runs `syncOne` once per
account in `settings.accounts.google`, each against its `/u/N/` URL and merged
under its own account key. When every account synced cleanly, apps stored under
accounts that are no longer configured are pruned.

### Tier 3: AI fallback (`ai-navigator.ts`)

When data-first returns `null`, AI fallback is enabled and an API key is saved:

1. **`aiNavigate`** — Up to N steps: screenshot tab via CDP → Gemini JSON action
   (`click`, `scroll`, `wait`, `navigate`) → execute in page → repeat until
   `done` or `failed`.
2. **`aiExtract`** — Overlapping window scroll + screenshot passes until no new
   apps at bottom.

Guard rails:

- The navigator cannot type and holds no credentials. Any sign-in form is
  reported as `failed: requires_human`, which the UI shows as **Sign In**.
- `navigate` URLs come from a model reading attacker-influenced page content,
  so they are checked against `isAllowedNavUrl(platform, url)`: https only, and
  only the platform's own settings/sign-in hosts.
- The API key is sent in the `x-goog-api-key` header, not the URL.

Without AI there is no further fallback: the sync returns an error and the UI
offers **Retry**.

## Permission enrichment

Google's and Microsoft's list pages omit per-app permissions, so enrichment is
a **second phase** for those two (`ENRICHABLE`). (GitHub's extractor reads
permissions during the list sync, with plain same-origin GETs.) Each account's
apps are enriched from that account's own list and detail pages.

```mermaid
sequenceDiagram
  participant UI as Side panel
  participant BG as Service worker
  participant Tab as Background tab
  participant Page as Platform detail page

  UI->>BG: SYNC_PLATFORM (google)
  BG->>BG: tryDataFirst → save apps[]
  BG-->>UI: synced N apps
  BG->>BG: enrichPlatformInBackground (async)

  loop Each app missing scopes/date
    BG->>Tab: collectDetailHrefs once per platform
    BG->>Tab: scrapeDetailMeta per app
    Tab->>Page: Load detail URL
    Page-->>Tab: body.innerText
    opt Google
      Tab->>Page: CDP click "See details"
      Page-->>Tab: Full scopes + Linked on date
    end
    BG->>BG: saveApps (incremental)
    BG->>UI: enrichProgress via storage.onChanged
  end
```

### Scraping primitives

- **`scrapeScopes`** (`src/page/detail.ts`) — Split `document.body.innerText` by lines; keep
  verb-prefixed permission sentences; exclude UI chrome (`See details`, `Delete
  all`, filter chips, etc.).
- **`scrapeAuthDate`** — Match a *labelled* date only (`Linked on:` / `Signed
  up with Google on:` …); an unlabelled date elsewhere on the page is ignored.
- **`googleSeeDetails`** — CDP `Input.dispatchMouseEvent` on the obfuscated
  **See details** control (synthetic `.click()` does not work); navigates to
  `/connections/details/.../gal/...` for full scopes + date.

### Triggers

| Trigger | Behavior |
| --- | --- |
| After `syncPlatform` saves apps | `void enrichPlatformInBackground(platform)` |
| User opens an app | `ENRICH_APP` if scopes empty or Google date missing |
| Progress UI | `enrichProgress[platform] = { done, total }` |

**Concurrency:** `enrichInFlight` Set prevents duplicate passes per platform.
A running pass loops until no un-enriched app is left, so apps added while it
runs (another account, a re-sync) are picked up.

**Skip re-enrichment:** Apps with `enrichedAt` set are omitted from background
passes after the first detail scrape (including failed/empty scrapes and missing
list links, so we do not retry forever). Re-sync preserves `enrichedAt` via
`mergeSync`. On-demand `ENRICH_APP` from the app detail screen still runs when
scopes or (for Google) `authorizedDate` are missing.

**Timing:** ~10–15 s per Google app (detail + See details). Large accounts run
many minutes on first sync only; subsequent syncs skip enriched apps.

## Revocation pipeline

```mermaid
flowchart LR
  UI[Revoke button] --> CONF[RevokeConfirm — exact list of apps]
  CONF -->|Cancel| STOP[Nothing happens]
  CONF -->|Confirm| RUN[runRevoke in App.tsx]
  RUN --> OVL[RevokeOverlay]
  RUN --> MSG[REVOKE_APP]
  MSG --> REV[revokeApp in background]
  REV --> DOM{DOM_REVOKERS[platform]?}
  DOM -->|yes| AUTO[Platform DOM/CDP flow]
  DOM -->|no| UNSUP[Error: not supported]
  AUTO --> VERIFY[Re-read list / confirm removal]
  VERIFY --> MARK[markRevoked + audit + debug log]
```

Chrome extensions skip `RevokeConfirm`: Chrome shows its own uninstall dialog
whenever one extension uninstalls another.

Rules every DOM revoker follows:

1. The row is matched by the **exact** app name, derived the same way the
   extractor derived it — never by substring (`Git` must not hit
   `GitHub Desktop`).
2. Confirm buttons are only clicked **inside a confirmation dialog**; a button
   that belongs to another app's row is never a confirm button.
3. A login wall is an error ("Sign in to … first"), never "already absent".
   An empty list is ambiguous (it may not have rendered) and is also an error;
   only "other apps are listed and this one is not" counts as already removed.
4. Success is reported only after re-loading the list from the platform and
   seeing the app gone **from a list that still shows other apps**
   (`verifyGone`). A list that comes back empty proves nothing by itself, so
   that is "could not verify". The only exception: the app was the only one
   listed before (`rowsBefore === 1`), **and** the re-read page is positively
   the rendered list page, **and** a second read agrees.
   - "Positively rendered" is each page function's `ready` signal (document
     complete, a heading present, no login form, no visible
     `role="progressbar"` / `aria-busy` indicator, no "something went wrong"
     text) plus, in the service worker, the tab being on the list URL
     (`onListPage`). For GitHub, the fetched document must be the list path,
     have headings and carry no error text.
   - The second read reloads the list and polls it for `PATIENT_POLLS`
     (about half a minute), so rows that arrive late turn the result into
     "still present".
   - Polling always keeps the latest read: a page that stops answering
     (script injection failed, connection lost) is `UNREAD`, never an earlier
     good-looking answer, and never a success.
   - The success detail reads "it was the only app; … now shows an empty
     list", not "verified gone".
   This is evidence, not proof: a platform that serves its complete, quiet,
   empty list page for longer than the second read while still holding the
   grant cannot be told apart from a real removal by reading the page.

There is no AI revoke path.

| Platform | Mechanism |
| --- | --- |
| Chrome | `chrome.management.uninstall` |
| Google | List (`/u/N/` for the app's account) → detail → Delete all → Confirm |
| GitHub | Find by kind → own page → **Revoke access** + dialog (OAuth app / App authorization) or **Uninstall** (installation; native `confirm()` answered for that one click) |
| LinkedIn | Row Remove (immediate) |
| Facebook | CDP clicks: list Remove → detail Remove → modal Remove (rightmost) |
| Microsoft | Consent Edit → Remove these permissions |
| X | Detail page → Revoke app permissions → confirmation sheet |
| Discord | Row Deauthorize → confirm modal |

Facebook and Google enrichment share **`cdpClick`** / `dbgSend` (Chrome DevTools
Protocol) because React ignores synthetic DOM events.

The side panel shows the same **Revoke overlay** for one or many apps: progress
bar, current app, per-row status, completion summary.

## Risk scoring

`inferRisk(scopes)` in `src/lib/risk.ts` rates each permission on its own text
and takes the highest:

- **high** — it can change, delete, send or administer things, or controls
  private repositories (whole-word matches, so `repo` does not match
  "repositories").
- **low** — only a short list of basic sign-in permissions: who you are, your
  own email address, "no permissions".
- **medium** — everything else. An unrecognised permission is not assumed to be
  harmless (a GitHub App that can "Act on your behalf" is medium, not low).

For GitHub App installations the repository reach is recorded as a permission
("Access to all repositories" / "Access to selected repositories only"); "all
repositories" raises a medium app to high.

With no permission data the level is `unknown`. Enrichment sets the real level
when scopes arrive. Users can **`riskOverride`** in the drawer; merge keeps the
override on re-sync.

## AI configuration

Stored in `settings`:

- `geminiApiKey`, `geminiModel` (e.g. `gemini-3.5-flash`)
- `aiEnabled` (default on when key present)
- `accounts.google` — `AccountConfig[]` (`email` label + `accountIndex`) for
  multi-account Google sync. Other platforms have one session per browser.

`genConfig()` in `ai-navigator.ts` adapts API parameters (temperature,
`thinkingLevel`) per model family.

## Build and load

Vite produces two bundles:

- `dist/background.js` — service worker (ES module)
- `dist/sidepanel.js` + `dist/sidepanel.html` — React UI

Plugins:

1. **`flattenSidepanelHtml`** — `dist/src/sidepanel.html` → `dist/sidepanel.html`
2. **`stampBuildVersion`** — unique `manifest.version` each build to force SW reload

Developers load `dist/` as unpacked extension. Persistent Playwright profiles
cache the old service worker; `e2e/reset-cache.mjs` and fixtures clear extension
state directories without deleting cookies.

## End-to-end validation architecture

```mermaid
flowchart LR
  EXT[Extension sync path<br/>background.ts] --> STORE[(apps in storage)]
  ORACLE[e2e/oracles.ts<br/>independent Playwright page] --> TRUTH[Ground truth names]
  STORE --> COMPARE[validate.spec.ts diffFindings]
  TRUTH --> COMPARE
```

- **Extension path** — Real MV3 extension + side panel messages (or direct
  `SYNC_PLATFORM` in page.evaluate).
- **Oracle path** — Separate browser context, no extension code, DOM-only readers
  for the same settings URLs.
- **`diffFindings`** — Reports missing/extra app names vs oracle; optional
  `pageTotal` sanity check.

Revoke validation (`revoke.spec.ts`) picks one disposable app via
`REVOKE_TARGET_APP`, revokes through the extension, re-reads oracle.

### Hermetic full-pipeline tests (`e2e/mock/`)

`e2e/mock/platforms.ts` is an in-memory stand-in for all seven platforms'
settings pages, served by a local HTTPS server. The browser is launched with
`--host-resolver-rules` so every hostname resolves to it; the real extension
then runs complete sync, enrichment and revoke flows. Fixture pages report
their own revokes back to the mock, so the tests assert on what was actually
removed "on the platform" — including the look-alike-name cases — with no
network and no real account. (Playwright's request interception is not used:
it does not see the first navigation of a tab the extension opens.)

Pure logic in `src/lib` has unit tests under `tests/unit` (vitest).

## Security and privacy

- **Local-first:** App list, notes, audit log, debug logs stay in the profile.
- **Network:** Only Gemini API (if enabled) and normal HTTPS to platform sites
  during sync/revoke/enrich.
- **Screenshots:** Nav/extract debug entries may retain recent screenshots in
  `navLog`; export strips them in UI copy.
- **Bug reports:** the export removes secrets, screenshots, emails, tokens and
  the names of connected apps. AI narration is free text and is flagged for
  review.
- **No credentials:** nothing in the extension types into sign-in forms.
- **Debugger permission:** Required for screenshots and CDP clicks; Chrome shows
  the "started debugging" banner when attached (detached after each operation).

## Design decisions

| Decision | Rationale |
| --- | --- |
| Data-first before AI | List pages are structured; AI missed apps and hallucinated names in production |
| Separate enrichment phase | Detail pages are N× slower; blocking sync would freeze UI for minutes |
| Login wall → user prompt, not AI | Navigator cannot complete OAuth; failing in AI wasted quota |
| MAIN world injection | Scrapers see the real DOM, not an isolated extension world |
| `about:blank` bounce before Google detail | Soft SPA navigation left lazy cards empty |
| CDP for Facebook revoke + Google See details | React and Google Material ignore synthetic clicks |
| Preserve enriched fields on re-sync | List extractors always return empty scopes |
| Exact-name matching + dialog-scoped confirms | Substring matching revoked the wrong app when one name contained another |
| Confirmation dialog before any revoke | Revokes are irreversible from the extension |
| No scraper fallback behind data-first | A second, weaker scraper produced wrong results silently; an error with Retry is honest |
| Oracle tests separate from extension DOM | Catches extension regressions without sharing scraper code |

## Extension points

- **New platform (sync):** Add `src/page/<platform>.ts` with a `list` op
  returning `PageListResult`, register it in `PLATFORMS` and `SYNC_ORDER`
  (`src/background.ts`), add its hosts to `nav-allow.ts` and the manifest, and
  add a fixture to `e2e/mock/platforms.ts`.
- **New platform (revoke):** Add the revoke ops to the page module (including a
  `state` op) and a `DOM_REVOKERS` entry following the four rules above.
- **New platform (enrich):** Add `collectDetailHrefs` + `scrapeDetailMeta`
  branches and add the platform to `ENRICHABLE`.
- **Chrome install dates:** Not available inside MV3; would require external
  tooling reading profile `Preferences` JSON (out of extension sandbox).

## Related docs

- [README.md](../README.md) — what Revoke does, for people using it
- [DEVELOPMENT.md](DEVELOPMENT.md) — building, commands, project layout, tests
- [PLATFORM_ROADMAP.md](PLATFORM_ROADMAP.md) — prioritized platform expansion
- [e2e/oracles.ts](../e2e/oracles.ts) — ground-truth scraper implementations

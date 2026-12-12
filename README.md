# Revoke

Revoke is a Chrome MV3 extension for auditing and revoking third-party app
access across Google, GitHub, LinkedIn, Facebook, Microsoft, X, Discord, and
installed Chrome extensions from one side panel.

<p align="center">
  <img src="store-assets/panel/01-dashboard-unified.png" width="300" alt="The Revoke side panel listing connected apps from every platform with their risk levels">
  <img src="store-assets/panel/03-app-detail-permissions.png" width="300" alt="An app's detail view with its permissions, risk level and the Revoke Access button">
</p>

There is no app server. Settings, findings, audit history, and debug logs are
stored in `chrome.storage.local`. Sync and revoke use deterministic DOM
extractors. If you add a Gemini API key, a page that the extractors cannot read
can instead be read from screenshots, which are sent to Google's Gemini API.
Revoke never signs in for you and never handles your passwords.

## Features

- **One list, worst first** — Connected apps across every supported platform
  are grouped by risk, so what needs attention is at the top; each row says in
  plain words what the app can do. A summary line counts the high-risk apps,
  and you can filter by risk, search by name, or focus on one platform (the
  Sync button then syncs just that one, e.g. **Sync Discord**).
- **Data-first sync** — Direct platform pages are opened in background tabs and
  scraped with deterministic DOM/API extractors before falling back to AI.
- **Progressive permission enrichment** — After sync, Google and Microsoft apps
  are enriched in the background: each app's detail page is visited to fetch
  real permission scopes, recompute risk, and (for Google) the authorized date.
  A live **Reading Google permissions** progress bar shows status while you
  keep using the app list.
- **Optional Gemini fallback** — When a settings page cannot be read
  deterministically, Gemini vision can click through account pickers and
  consent banners and read the app list from screenshots. It cannot type, has
  no credentials, and can only navigate within the platform's own hosts; a
  sign-in form always becomes a **Sign In** prompt for you.
- **Deterministic revocation** — Platform-specific DOM automation revokes access
  for Google, GitHub, LinkedIn, Facebook, Microsoft, X, and Discord (Facebook uses CDP
  real clicks for React UIs). The app is matched by its exact name, confirm
  buttons are only clicked inside a confirmation dialog, and success is only
  reported after the app is seen to be gone. Chrome extensions are uninstalled
  via `chrome.management`.
- **Confirmation before revoking** — Revoking one app, or reviewing a whole
  risk group with **Review all**, first shows the exact list of apps that will
  be removed; in a group you can untick any you want to keep. Nothing is sent
  to a platform until you confirm. (Chrome shows its own dialog for extension
  uninstalls.)
- **Revoke progress** — Every revoke shows a full-screen progress view with
  per-app status. An app that could not be revoked says why and offers **Try
  again** (and **Sign in** when that is the cause). The run can be left going
  in the background while you keep using the list.
  Chrome extensions can be uninstalled when active or disabled (policy-blocked
  installs open `chrome://extensions` when uninstall is not allowed).
- **Risk scoring and overrides** — Infer high/medium/low risk from permission
  scopes, then manually override risk levels per app. Only basic sign-in
  permissions rate low; anything unrecognised is medium. Apps whose permissions
  the platform does not show are **not rated** rather than low. Each app's
  page lists its permissions with the sensitive ones first and says why it is
  rated high.
- **Notes and activity** — Add notes to app records. The **Activity** tab keeps
  a day-by-day log of every sync, revoke and manual risk change, kept in this
  browser only.
- **Multiple Google accounts** — Google keeps several accounts signed in side
  by side (`/u/0`, `/u/1`, …). Add them under **Settings → Google accounts**
  and each one is synced, enriched and revoked against its own pages. Every
  other platform has a single signed-in account per browser profile.
- **Debug tools** — **Settings → Debug log** shows live AI navigation/extraction
  steps, sync summaries, tier/fallback diagnostics, and exports debug JSON.
- **Report a bug** — From Settings or the debug log: auto-collected logs are scanned for
  secrets (API keys, screenshots, account emails, app names, tokens in
  URLs/text, etc.); the UI lists what was checked and removed before you edit and
  email the export (mailto; no server). Set the recipient in **Settings → Help**
  or `DEFAULT_BUG_REPORT_EMAIL` in `src/lib/bug-report.ts`.

## Supported platforms

| Platform | Sync | Revoke | List sync | Permissions & metadata |
| --- | --- | --- | --- | --- |
| Chrome extensions | Yes | Yes (uninstall) | `chrome.management` — name, version, enabled, install type, scopes | No install date via extension API; `firstSeen` when Revoke first scans |
| Google | Yes | Yes (DOM) | DOM at `myaccount.google.com/connections` | Background enrichment: scopes from detail pages; **Linked on** date from **See details** sub-page |
| GitHub | Yes | Yes (DOM) | Same-origin HTML for three lists: authorized OAuth apps, authorized GitHub Apps, installed GitHub Apps (kept as separate entries) | Permissions read from each app's own page during sync; last-used text; install date for installations |
| LinkedIn | Yes | Yes (DOM) | DOM on permitted services | List page only (name + icon); no inline scopes |
| Facebook | Yes | Yes (CDP) | DOM on Apps and Websites (**Added on** in row text) | List page only; revoke uses CDP mouse events |
| Microsoft | Yes | Yes (DOM) | DOM at `account.live.com/consent/Manage` (personal accounts) | Background enrichment: scopes from consent Edit pages |
| X | Yes | Yes (DOM) | DOM at `x.com/settings/connected_apps` | List page only (name + icon); sign in to X in the browser first |
| Discord | Yes | Yes (DOM) | DOM at `discord.com/channels/@me/settings/authorized-apps` | List page only (name + icon); sign in to Discord in the browser first |

AI fallback (navigation + extraction, for sync only) is available when enabled
and a Gemini API key is configured. Revocation is always deterministic.

## How sync works

1. The background service worker receives `SYNC_PLATFORM` or `SYNC_ALL` from the
   side panel.
2. Chrome extensions are read directly with `chrome.management.getAll()`.
3. Other platforms first use a direct settings URL and inject a self-contained
   extractor with `chrome.scripting.executeScript`.
4. If the direct extractor returns a login wall, the side panel shows a sign-in
   action. If it returns too little data or cannot read the page, Revoke
   falls back to Gemini when AI fallback is enabled and an API key is saved;
   otherwise the platform row shows an error with **Retry**.
5. Gemini navigation opens the target page, captures screenshots with the
   `debugger` permission, asks the model for one JSON action at a time (click,
   scroll, wait, or navigate within the platform's own hosts), executes the
   action, and repeats until the target settings page is confirmed.
6. Gemini extraction scrolls through the confirmed page and extracts visible app
   records from screenshots.
7. Results are normalized to `AppEntry` records with stable ids, risk-scored,
   and merged into the stored list *as it is at that moment* (inside a storage
   lock): notes, risk overrides, tags and enriched permissions are kept, apps
   the platform no longer lists are dropped, and revoked entries stay as
   history. The sync is recorded in the audit log.
8. For **Google** and **Microsoft**, a non-blocking background pass then visits
   each app's detail page (one reused tab) to fill in permissions and risk.
   Progress is written to `chrome.storage.local` (`enrichProgress`) and the UI
   updates live via `chrome.storage.onChanged`.

List pages only expose app name and icon for most platforms; permissions and
Google's authorized date live on per-app detail pages, so they appear
progressively after sync rather than blocking the initial listing.

Account pickers, "Stay signed in?" prompts, and cookie banners are treated as
navigation steps. Sign-in forms, CAPTCHA, SMS codes, hardware keys, and
phone-call verification need a human: the platform row shows **Sign In**.

## Permission enrichment (Google & Microsoft)

After sync saves the app list:

- **`enrichPlatformInBackground`** collects detail-page URLs once, then for each
  app still missing scopes (or, for Google, missing `authorizedDate`):
  - Opens the detail page in a background tab.
  - Scrapes verb-prefixed permission lines from visible page text.
  - For **Google**, real-clicks **See details** via CDP (synthetic clicks are
    ignored) to reach the full scope list and **Linked on: &lt;date&gt;** on the
    sub-page.
  - Saves incrementally so the side panel and the open app screen update without refresh.
- **`ENRICH_APP`** runs the same logic on demand when you open an app whose
  permissions or date are still empty.

Re-sync preserves previously enriched scopes, risk, and authorized dates via
the merge rules in `src/lib/merge.ts`.

**Timing:** Google enrichment visits one detail page per app (~10–15 s each when
including **See details**). A full account with ~80 apps can take 15–20 minutes
in the background on first run; the progress bar shows `done/total` while the
list stays interactive.

## Revocation

- **Chrome** — the side panel calls `chrome.management.uninstall()` for active or
  disabled extensions (Chrome shows its own confirmation), and the background records
  the uninstall only once Chrome no longer lists the extension. A policy-installed
  extension is disabled instead; any other failure opens `chrome://extensions`.
- **Google / GitHub / LinkedIn / Microsoft / X / Discord** — Multi-step DOM flows
  on each platform's settings pages, with self-verification that the app disappeared.
  GitHub uses the control that fits the entry: **Revoke access** for OAuth apps
  and GitHub App authorizations, **Uninstall** for installed GitHub Apps.
- **Facebook** — CDP `Input.dispatchMouseEvent` for real clicks through list →
  detail → confirm modal flows.

If you are signed out of the platform, or its list does not load (before or
after the revoke), the revoke fails with a message. Success normally means the
app is gone from a list that still shows your other apps.

The one exception is an app that was the only one on the platform: there the
list is expected to be empty afterwards. An empty list is accepted only when
the list page is at the right address, shows its own headings, and shows no
sign-in form, no error message and no loading indicator — and still shows no
apps when the page is loaded a second time and watched for about half a
minute. The result then says "it was the only app; … now shows an empty list"
rather than "verified gone". A page that cannot be read at all (no connection,
blank page, a different page) is always "could not verify", and an empty page
is never recorded as "already removed".

What this cannot rule out: a platform that, while the app is still connected,
serves a complete, quiet, empty list page for longer than that half minute.
Reading the page cannot tell that apart from a real removal; a later sync
would show the app again and mark it active.

All revokes (one app or a reviewed group) use the same progress screen: a
progress bar, what is happening to the current app, and a row per app that
reads Queued, Revoking…, Verified gone, or Not revoked with the reason.

## Install for development

```bash
npm install
npm run build
```

Then load the extension in Chrome:

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the generated `dist/` folder.

## Extension setup

1. Click the Revoke toolbar icon to open the side panel.
2. Click **Sync** (or pick a platform from the platform menu, e.g. Discord, then
   **Sync Discord**) to scan with deterministic extractors.
3. Wait for **Reading … permissions** to finish for Google/Microsoft (or open
   an app to enrich it immediately).
4. If a platform says you are signed out, click **Sign in to …**, authenticate
   in the opened tab, then **Retry** that platform.
5. To enable AI fallback, open **Settings**, paste a
   [Gemini API key](https://aistudio.google.com/app/apikey), choose a model, and
   keep **Use Gemini when a page can't be read** on.
6. Optional: if you are signed in to several Google accounts, add them under
   **Settings → Google accounts** so each one is synced.

## Development

```bash
npm run dev          # Vite watch build
npm run build        # dev build in dist/ (stamped version for worker reload)
npm run build:release  # store build (stable version, minified)
npm run package      # build:release + releases/revoke-<version>.zip
npm run capture:store  # store-assets/*.png (1280×800) for Web Store listing
npm run typecheck    # tsc for src/, then for tests/ and e2e/
npm test             # unit tests (vitest)
npm run e2e          # deterministic Playwright suite
npm run e2e:mock     # only the mock-platform suite (e2e/mock)
npm run e2e:headed   # deterministic suite with a visible browser
npm run e2e:ui       # Playwright UI
npm run e2e:fast     # skip rebuild; use with npm run dev
npm run e2e:report   # open the last Playwright HTML report
npm run e2e:reset    # clear stale extension cache in a persistent profile
npm run e2e:repair   # fix stuck profile locks / zombie Chrome for Testing
npm run e2e:profile  # headed browser for manual platform login (.pw-profile)
```

The Vite build emits:

- `dist/background.js` from `src/background.ts`
- `dist/sidepanel.html` and side panel assets from `src/sidepanel.html`
- `dist/manifest.json` and icons copied from `public/`

The dev build (`npm run build`) stamps a fourth version segment into
`dist/manifest.json` so Chrome reloads the MV3 service worker during development.
Store releases use `npm run package` (stable semver, minified). The e2e suite
builds and tests the release build, so the committed `dist/` is what is tested.

`dist/` is committed and must equal the release build of the source. `npm run
build` and `npm run dev` overwrite it with a dev build, so run `npm run
build:release` before committing; CI fails if `dist/` differs from a fresh
release build.

## Publishing to the Chrome Web Store

```bash
npm run package
```

Produces `releases/revoke-<version>.zip` for upload in the
[Developer Dashboard](https://chrome.google.com/webstore/devconsole). See
[Publishing](docs/PUBLISHING.md) and [Privacy policy](docs/PRIVACY.md).

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — components, sync/enrich/revoke pipelines,
  storage, platform capabilities, CDP usage, and design decisions.
- [Publishing](docs/PUBLISHING.md) — store checklist and permission justifications.
- [Privacy policy](docs/PRIVACY.md) — required for the store listing.
- [Platform roadmap](docs/PLATFORM_ROADMAP.md) — prioritized existing-platform
  work and new OAuth providers to add.
- [Security policy](SECURITY.md) — how to report a vulnerability.
- [Contributing](CONTRIBUTING.md) — setup, the checks to run, and the rules for revoke code.

## Project structure

```text
.github/workflows/ci.yml Typecheck, unit tests, release build, dist/ check, e2e
docs/
  ARCHITECTURE.md        System design and data flows
  PUBLISHING.md          Chrome Web Store checklist
  PRIVACY.md             Privacy policy (listing URL)
  PLATFORM_ROADMAP.md    Platform coverage and planned work
privacy-site/
  index.html             Static HTML copy of docs/PRIVACY.md for hosting
scripts/
  package-release.mjs    Zip dist/ for store upload
  make-store-icon.mjs    Store listing icon (uses macOS `sips`)
  make-promo-tiles.mjs   Store promo tiles (uses macOS `sips`)
store-assets/            Store screenshots, promo tiles and captions
dist/                    Committed release build (load unpacked from here)
releases/                Store zips from npm run package (gitignored)
src/
  background.ts          Service worker: sync, enrichment, revoke, storage
  sidepanel.html         Extension side panel HTML shell
  sidepanel.tsx          React entry point
  sidepanel.css          Design tokens, bundled fonts and shared styles
  components/
    App.tsx              Side panel shell: app list, filters, sync and revoke runs
    Detail.tsx           One app: permissions, risk level, note, revoke
    SyncScreen.tsx       Sync progress, per platform
    RevokeFlow.tsx       Confirmation sheet and revoke progress
    ActivityView.tsx     Day-by-day log of syncs, revokes and changes
    SettingsView.tsx     Google accounts, AI fallback, help, data
    DebugView.tsx        Live step log and sync run summaries
    BugReportModal.tsx   Bug report flow with privacy sanitization
    shared.tsx           Platform icons, labels and helpers shared by the screens
  page/                  Functions injected into platform pages (one per platform):
                         list extraction and the revoke steps
  lib/
    ai-navigator.ts      Gemini navigation and screenshot extraction loops
    nav-allow.ts         Hosts the AI navigator may navigate to
    bug-report.ts        Debug export + privacy redaction
    merge.ts             Stable ids and sync merge rules (pure)
    store.ts             Serialized chrome.storage read-modify-write
    risk.ts              Scope normalization and risk inference
    activity.ts          Grouping and wording for the activity log
    types.ts             Shared TypeScript types
tests/unit/              vitest unit tests for src/lib
public/
  manifest.json          MV3 manifest (version + host permissions)
  licenses/              Licence texts for the bundled fonts
  icons/                 Extension icons
e2e/
  fixtures.ts            Real Chromium extension harness + profile cache reset
  global-setup.ts        Builds the release build before the suite
  fixtures/dummy-extension/  Throwaway extension for the chrome.management test
  oracles.ts             Independent DOM scrapers for validation
  smoke.spec.ts          Side panel smoke test
  chrome-sync.spec.ts    Offline chrome.management sync test
  settings.spec.ts       Settings persistence test
  reset-data.spec.ts     Clear-all-data test
  mock/                  Full sync/revoke flows against a local fake of every
                         platform's settings pages (no network, no accounts)
  live.spec.ts           Opt-in real platform sync
  validate.spec.ts       Opt-in source-of-truth comparison
  revoke.spec.ts         Opt-in destructive revoke validation
  open-profile.mjs       Headed browser for manual login
  repair-profile.mjs     Release stuck profile locks before e2e:profile
  reset-cache.mjs        Surgical extension cache clear (keeps cookies)
  capture-store.mjs      Store screenshots from seeded demo data
  capture.mjs, show-apps.mjs, _*probe.mjs, _discordverify.mjs
                         Manual helpers for inspecting a live profile or a
                         platform's page while developing an extractor
```

## End-to-end testing

The default suite launches real Chromium with the unpacked extension and a
throwaway fixture extension. It drives the actual side panel UI, background
service worker, `chrome.storage`, and `chrome.management` APIs. It does not need
network access or a Gemini API key.

```bash
npx playwright install chromium   # once: the browser Playwright drives
npm run e2e
```

Default deterministic tests:

- `smoke.spec.ts` — side panel loads and tabs switch.
- `chrome-sync.spec.ts` — **Sync** discovers the bundled fixture extension
  via `chrome.management`.
- `settings.spec.ts` — saving the Gemini key and model persists to
  `chrome.storage.local`.
- `reset-data.spec.ts` — **Clear all data** wipes findings but keeps settings.
- `mock/*.spec.ts` — the real extension is pointed at a local HTTPS server that
  stands in for all seven platforms (`e2e/mock/platforms.ts`), so complete sync,
  enrichment and revoke flows run for real with no network and no account:
  exact-name revokes on look-alike app names, signed-out and unreadable pages,
  re-sync keeping notes and enrichment, multiple Google accounts, the three
  GitHub lists, and the revoke confirmation dialog. Needs `openssl` on the PATH
  (for a throwaway self-signed certificate) and takes several minutes.

Unit tests for the pure logic (`src/lib`) run with `npm test`.

### Live platform testing

Live tests are opt-in and use a persistent browser profile so you can log in by
hand once, then reuse that session:

```bash
# 1) Open a headed browser and sign in manually (Chrome for Testing, not daily Chrome).
npm run e2e:repair   # if you see "Something went wrong when opening your profile"
REVOKE_LIVE_PLATFORM=discord npm run e2e:profile

# 2) Clear stale extension service-worker cache after rebuilding (optional).
REVOKE_PROFILE=.pw-profile npm run e2e:reset

# 3) Reuse the saved profile for live sync.
REVOKE_PROFILE=.pw-profile GEMINI_API_KEY=AIza... \
  REVOKE_LIVE_PLATFORM=google npm run e2e:live
```

Additional opt-in checks:

```bash
# Compare extension findings with an independent DOM oracle.
REVOKE_PROFILE=.pw-profile GEMINI_API_KEY=AIza... \
  REVOKE_LIVE_PLATFORM=google npm run e2e:validate

# Destructive: revoke exactly one named app and verify it disappeared.
REVOKE_PROFILE=.pw-profile GEMINI_API_KEY=AIza... \
  REVOKE_LIVE_PLATFORM=google REVOKE_TARGET_APP="Some Throwaway App" \
  npm run e2e:revoke
```

Notes:

- Tests use Chrome for Testing (`channel: chromium`) because recent Chrome
  stable builds no longer honor `--load-extension` in this setup.
- `REVOKE_PROFILE` contains real login cookies and is gitignored. Treat it as
  secret material.
- `npm run e2e:live`, `npm run e2e:validate`, and `npm run e2e:revoke` set
  `REVOKE_LIVE=1`; default test runs skip those specs.
- Playwright fixtures call `resetExtensionCache` when `REVOKE_PROFILE` is set
  so rebuilt extension code loads without wiping login cookies.
- `e2e:profile` runs `e2e:repair` first to avoid profile lock errors from
  force-killed test browsers.

## Permissions

Declared in `public/manifest.json`:

- `debugger` — capture tab screenshots for Gemini; CDP real clicks for Facebook
  revoke and Google **See details** enrichment.
- `management` — list and uninstall Chrome extensions.
- `scripting` — inject deterministic extractors and automation into settings
  pages.
- `sidePanel` — render the dashboard in the Chrome side panel.
- `storage` — persist apps, settings, audit logs, debug logs, and enrichment
  progress locally.
- `tabs` — open and manage background settings tabs.
- **Host permissions** — scoped to supported platform domains (Google, GitHub,
  LinkedIn, Facebook, Microsoft login/consent URLs, X, Discord) and
  `generativelanguage.googleapis.com` for optional Gemini API calls. No
  `<all_urls>`.

See [Publishing](docs/PUBLISHING.md) for Chrome Web Store justification text.

## Requirements

- Node.js 22.12 or newer (required by the test runner).
- Chrome/Chromium with extension side panel support (Chrome for Testing for
  Playwright e2e with `--load-extension`).
- Optional Gemini API key for the AI sync fallback (navigation and screenshot
  extraction) when a page cannot be read deterministically.

## Version

Extension version is set in `public/manifest.json` (currently **1.2.2**);
`package.json` carries the same number. `npm run package` builds that semver
into `releases/revoke-1.2.2.zip` for the Chrome Web Store.

## License

[MIT](LICENSE).

The side panel bundles two typefaces, [Inter](https://github.com/rsms/inter) and
[Space Grotesk](https://github.com/floriankarsten/space-grotesk), both under the
SIL Open Font License 1.1. Their licence texts ship with the extension in
`licenses/`.

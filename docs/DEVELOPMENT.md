# Developing Revoke

How to build Revoke from source, the commands, where things live, and how the
tests work. For the design, see [Architecture](ARCHITECTURE.md); for the rules a
change has to meet, see [Contributing](../CONTRIBUTING.md).

## Requirements

- Node.js 22.12 or newer (required by the test runner).
- Chrome/Chromium with extension side panel support (Chrome for Testing for
  Playwright e2e with `--load-extension`).
- Optional Gemini API key for the AI sync fallback (navigation and screenshot
  extraction) when a page cannot be read deterministically.

## Build and load the extension

```bash
npm install
npm run build
```

Then load the extension in Chrome:

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the generated `dist/` folder.

## Commands

```bash
npm run dev          # Vite watch build
npm run build        # dev build in dist/ (stamped version for worker reload)
npm run build:release  # release build (stable version, minified)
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
The e2e suite builds and tests the release build, so the committed `dist/` is
what is tested.

`dist/` is committed and must equal the release build of the source. `npm run
build` and `npm run dev` overwrite it with a dev build, so run `npm run
build:release` before committing; CI fails if `dist/` differs from a fresh
release build.

## Version

The extension version is set in `public/manifest.json`; `package.json` carries
the same number.

## Project structure

```text
.github/workflows/ci.yml Typecheck, unit tests, release build, dist/ check, e2e
docs/
  ARCHITECTURE.md        System design and data flows
  DEVELOPMENT.md         Building, commands, project layout and testing
  PUBLISHING.md          Release checklist for maintainers
  PRIVACY.md             Privacy policy (listing URL)
  PLATFORM_ROADMAP.md    Platform coverage and planned work
privacy-site/
  index.html             Static HTML copy of docs/PRIVACY.md for hosting
scripts/
  package-release.mjs    Zip dist/ for a release
  make-store-icon.mjs    Store listing icon (uses macOS `sips`)
  make-promo-tiles.mjs   Store promo tiles (uses macOS `sips`)
store-assets/            Store screenshots, promo tiles and captions
dist/                    Committed release build (load unpacked from here)
releases/                Release zips (gitignored)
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

# 3) Reuse the saved profile for live sync. Without a Gemini key this runs the
#    page reader only (no AI fallback), as Revoke does out of the box; what the
#    reader saw is written to e2e/.shots/live-<platform>-debug.json.
REVOKE_PROFILE=.pw-profile REVOKE_LIVE_PLATFORM=google npm run e2e:live

#    Add a key to allow the AI fallback as well.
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

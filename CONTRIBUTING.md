# Contributing to Revoke

Thanks for helping. Revoke clicks "revoke" on people's real accounts, so the bar
for changes to sync and revoke code is correctness first.

## Setup

```bash
npm ci
npx playwright install chromium   # once, for the browser tests
```

Node.js 22.12 or newer. The [development guide](docs/DEVELOPMENT.md) covers
loading the extension, every command, the project layout and the test suites.

## Before you open a pull request

```bash
npm run typecheck
npm test                 # unit tests (vitest)
npm run build:release    # dist/ is committed and must be this build
npm run e2e:mock         # hermetic browser suite: about 45 minutes, or about 20 with `-- --workers=3`
```

- **`dist/` is committed.** It is the exact bundle that ships to the Chrome Web
  Store. After changing anything under `src/` or `public/`, run
  `npm run build:release` and commit the result. CI rebuilds and fails if
  `dist/` differs.
- **Tests run against mock platforms** (`e2e/mock/platforms.ts`), never real
  accounts. A change to how a platform page is read or clicked needs a mock case
  that fails without the change. If you are changing a revoke path, include the
  cases where it must refuse: signed out, page unreadable, platform ignores the
  click, list empty afterwards.
- **Revoke must never report success it has not verified.** Read
  "Revocation pipeline" in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
  rule 4 in particular, before touching that code.
- **No new permissions or hosts** in `public/manifest.json` without discussing
  it in an issue first; they change what the store review and every user sees.
- Keep real data out of the repository: no real app lists, account names,
  emails, cookies, API keys, HAR files or screenshots of real accounts, in code,
  fixtures, tests or commit messages.

## Reporting bugs

Open an issue. If a debug export helps, use the extension's **Report a bug**
dialog: it strips keys, emails, tokens and app names. Read the export before you
attach it, because issues are public.

Security problems go through the [security policy](SECURITY.md), not public
issues.

## Adding a platform

See the checklist in [docs/PLATFORM_ROADMAP.md](docs/PLATFORM_ROADMAP.md).

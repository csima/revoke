# Security policy

Revoke opens your account settings pages and clicks "revoke" on your behalf, so
bugs that make it act on the wrong app, the wrong account, or a page it should
not trust are security bugs. Reports are welcome.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Report it privately through GitHub: open the repository's **Security** tab and
choose **Report a vulnerability**
(<https://github.com/csima/revoke/security/advisories/new>). Only the
maintainers can see the report.

Include, as far as you can:

- the extension version (shown on `chrome://extensions`) and Chrome version;
- the platform involved (Google, GitHub, LinkedIn, Facebook, Microsoft, X,
  Discord, or Chrome extensions);
- what you did, what happened, and what you expected;
- a minimal reproduction, ideally against the mock platforms in `e2e/mock/`.

Do not send real credentials, API keys, cookies, or screenshots of your real
accounts. If a debug export helps, use the extension's **Report a bug** dialog,
which removes keys, emails, tokens and app names, and read it before sending.

## Supported versions

Only the latest version published in the Chrome Web Store, and the current
default branch of this repository, receive fixes.

## In scope

- Revoking or uninstalling something other than what the user confirmed.
- Acting on, or reading from, a page outside the hosts listed in
  `public/manifest.json` and `src/lib/nav-allow.ts`.
- Page content (for example a crafted app name) steering the extension or the
  optional AI fallback into an unintended action.
- Data leaving the browser other than as described in
  [docs/PRIVACY.md](docs/PRIVACY.md), including secrets surviving the bug-report
  sanitizer (`src/lib/bug-report.ts`).

## Out of scope

- Vulnerabilities in the platforms themselves (report those to the platform).
- Problems that require an already-compromised browser profile or machine.
- A platform changing its settings page so that sync or revoke stops working;
  that is an ordinary bug, so please open a normal issue.

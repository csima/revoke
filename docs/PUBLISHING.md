# Publishing Revoke to the Chrome Web Store

## Prerequisites

- Google [Chrome Web Store Developer](https://chrome.google.com/webstore/devconsole) account ($5 one-time).
- Privacy policy URL (use [PRIVACY.md](./PRIVACY.md) on GitHub Pages or your site).
- Screenshots of the side panel (1280×800 recommended).

## Store screenshots

```bash
npm run capture:store
```

Writes **1280×800** PNGs to `store-assets/` (and `store-assets/panel/` crops) with realistic demo data.
Suggested listing captions are in `store-assets/CAPTIONS.md`.

## Build the upload zip

```bash
npm ci
npm run package
```

This runs `build:release` (stable semver from `public/manifest.json`, minified bundles) and writes:

`releases/revoke-<version>.zip`

Upload **that zip** in the Developer Dashboard. The archive must contain `manifest.json` at the root (not inside a `dist/` folder).

## Load locally before uploading

```bash
npm run build:release
```

Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → select the `dist/` folder.

## Version bumps

1. Edit `version` in `public/manifest.json` (semver, e.g. `1.2.2`). The store rejects a version it has already published.
2. Run `npm run package`.
3. Upload the new zip; dashboard version must match `manifest.json`.

Dev builds (`npm run build`) stamp a fourth version segment so Chrome reloads the service worker during development. Release builds skip that stamp.

## Store listing checklist

- [ ] Short description + detailed description (platforms, optional Gemini, local-only storage).
- [ ] Privacy policy URL → [PRIVACY.md](./PRIVACY.md).
- [ ] Screenshots: dashboard, sync overlay, revoke flow, settings.
- [ ] Permission justifications (see below).
- [ ] Single purpose: audit/revoke third-party app and extension access.

## Permission justifications (for the review form)

**`debugger`** — Used only during sync, permission enrichment, or revoke. Attached to open a settings tab for screenshots (optional Gemini navigation) or CDP clicks where sites ignore synthetic events (e.g. Google “See details”, Facebook revoke). Detached immediately after each operation. Chrome shows a short “debugging this tab” notice.

**`management`** — List installed Chrome extensions and uninstall extensions the user chooses to revoke.

**`scripting` / `tabs`** — Open official platform “connected apps” settings URLs and read or interact with the page DOM to list and revoke access.

**Host permissions** — Limited to supported platforms (Google, GitHub, LinkedIn, Facebook, Microsoft, X, Discord) and `generativelanguage.googleapis.com` for optional user-provided Gemini API calls. No `<all_urls>`.

**`storage`** — Persist app inventory, user notes, audit log, and settings locally; no Revoke cloud.

## Optional Gemini

The extension works without an API key using deterministic DOM extraction. Gemini is opt-in; users supply their own key stored in `chrome.storage.local`.

## After publication

- Tag the release in git matching `public/manifest.json` version.
- Keep [README.md](../README.md) and [PRIVACY.md](./PRIVACY.md) in sync with store copy.

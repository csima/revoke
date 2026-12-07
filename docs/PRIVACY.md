# Revoke Privacy Policy

**Last updated:** December 2026

Revoke (“the extension”) helps you review and revoke third-party access to your accounts. This policy describes what data the extension handles and where it goes.

## Summary

- Revoke has **no backend servers** and **no Revoke user accounts**.
- Your app list, notes, audit log, and settings are stored **only in your browser** via `chrome.storage.local`.
- **Optional** AI features send data to **Google Gemini** only when you add your own API key and enable AI.
- Sync and revoke open platform settings pages in **background tabs** in your browser. Revoke never signs in for you: it does not ask for, store, type, or receive your passwords. If you are signed out of a platform it shows a **Sign In** button and you sign in yourself.

## Data stored locally

On your device, Revoke may store:

- Names and metadata of connected apps and Chrome extensions (platform, risk level, scopes when available, notes you add).
- Sync and revoke history (audit log).
- Extension settings (e.g. Gemini API key, model name, the Google account labels you add for multi-account sync, bug-report email).
- Debug logs you generate from the side panel (for troubleshooting).

This data stays in your Chrome profile unless you uninstall the extension or clear extension storage.

## Network activity

### Platform websites

To sync or revoke, Revoke navigates to official settings URLs (Google Account connections, GitHub applications, LinkedIn permitted services, Facebook Apps and Websites, Microsoft consent manager, X connected apps, Discord Authorized Apps, etc.) and runs scripts **on those pages in your browser** to read or click UI elements. Traffic is between **your browser and those sites**, not through a Revoke server.

### Google Gemini (optional)

If you enable AI and provide a **Gemini API key**:

- Screenshots of the **platform settings tab Revoke opened** (not your other tabs) and prompts may be sent to **Google’s Generative Language API** (`generativelanguage.googleapis.com`) to navigate or extract app lists when deterministic scraping is insufficient. Those screenshots show whatever that settings page shows, such as the names of your connected apps and your account name.
- The AI can only click, scroll and move between pages of that platform’s own site. It cannot type and is never given credentials.
- Your API key is stored locally and sent only to Google as part of those API requests.
- Revoke does not operate a proxy; Google’s terms and privacy policy apply to that processing.

You can use Revoke without AI by leaving the API key empty; data-first sync does not call Gemini.

### Bug reports

The “Report a bug” flow builds an email on your device (`mailto:`). Debug text is **sanitized**: API keys, screenshots, account emails, tokens and the names of your connected apps and extensions are removed or replaced, and the dialog lists what was checked and removed. If you used the optional AI, its notes about what it saw on screen are free text — skim them before sending. Nothing is uploaded automatically to Revoke.

## Permissions

| Permission | Purpose |
| --- | --- |
| `storage` | Save app list, settings, audit log locally |
| `sidePanel` | Show the Revoke UI |
| `tabs` | Open platform settings pages for sync/revoke |
| `scripting` | Run page scripts to read app lists and revoke access |
| `management` | List and uninstall Chrome extensions you choose to revoke |
| `debugger` | Attach briefly for screenshots (optional AI) and reliable clicks on some sites; detached when done |
| Host permissions | Only the domains needed for supported platforms and the Gemini API (see `manifest.json`) |

Chrome may show a notice while the debugger is attached during sync, enrichment, or revoke.

## Data sharing

Revoke does **not** sell or rent your data. We do not operate analytics or advertising SDKs in the extension.

Data leaves your device only when:

1. You use optional Gemini (to Google, under your key), or  
2. You use normal HTTPS to sign in or manage apps on each platform’s website, or  
3. You send a bug-report email yourself.

## Children

Revoke is not directed at children under 13.

## Changes

We may update this policy as the extension changes. The “Last updated” date will be revised accordingly.

## Contact

For privacy questions, open an issue or contact address listed on the Chrome Web Store listing or project repository.

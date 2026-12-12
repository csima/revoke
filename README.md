# Revoke

**See every app that can reach your accounts, and remove the ones you no longer
want, from one side panel in Chrome.**

<p align="center">
  <img src="store-assets/panel/01-dashboard-unified.png" width="260" alt="The Revoke side panel listing connected apps from every platform, riskiest first">
  <img src="store-assets/panel/03-app-detail-permissions.png" width="260" alt="One app's page: why it is high risk, what it can do, and the Revoke access button">
  <img src="store-assets/panel/09-confirm-before-revoke.png" width="260" alt="The confirmation sheet that lists exactly what will be removed before anything happens">
</p>

Every time you click "Sign in with Google" or "Connect your GitHub", an app gets
access to your account. Most of them keep that access for years after you stop
using them. Each one is a way into your email, files or code that you have
forgotten about.

Revoke finds those apps on Google, GitHub, LinkedIn, Facebook, Microsoft, X and
Discord, along with the extensions installed in Chrome. It puts the riskiest
ones at the top, tells you in plain words what each one can do, and removes the
ones you choose.

## What it does

- **Finds everything in one place.** One list instead of eight different
  settings pages.
- **Shows the risky ones first.** Apps that can send, change or delete things
  in your account are marked high risk and listed first, with the reason.
- **Removes access for you.** Pick an app, confirm, and Revoke does the clicks
  on the platform's own settings page.
- **Keeps a record.** The Activity tab lists every scan and every removal, so
  you can see what was done and when.

## Private by design

Revoke is built so that your information has nowhere to go.

- **No account and no servers.** There is nothing to sign up for. Revoke has no
  server of its own, so it has nowhere to send your data.
- **Everything stays in your browser.** Your app list, notes, activity log and
  settings are stored on your device, inside Chrome. **Settings → Clear all
  data** wipes the app list and history, and uninstalling Revoke removes
  everything.
- **It never sees your passwords.** Revoke works with the accounts you are
  already signed in to. If you are signed out somewhere, it asks you to sign in
  yourself on that site's own page. It does not ask for, store or type
  passwords.
- **No tracking.** No analytics, no advertising, nothing sold or shared.
- **It asks for the sites it supports, not the whole web.** Revoke requests
  access to the platforms listed below and nothing else. It works only in
  background tabs that it opens itself, on those platforms' settings pages.
- **AI is off unless you turn it on.** See [Optional AI help](#optional-ai-help).
- **Open source.** All of the code is in this repository, under the MIT
  licence, for anyone to read.

Information leaves your browser in only three cases:

1. Your browser talks to each platform's own website, as it does whenever you
   visit your account settings.
2. You turn on the optional AI help, which sends screenshots of a settings page
   to Google under your own key.
3. You choose to email a bug report. Revoke writes it on your device and strips
   out keys, email addresses, tokens and the names of your apps first, and you
   see it before you send it.

The full detail is in the [privacy policy](docs/PRIVACY.md).

## Careful about what it removes

Removing access is the one thing Revoke does that changes your accounts, so it
is the part built most cautiously.

- **Nothing happens until you confirm.** Revoke first shows the exact list of
  apps it is about to remove. When you review a whole group, you can untick any
  you want to keep.
- **It removes only the app you picked.** Apps are matched by their exact name,
  so "Git" is never mistaken for "GitHub Desktop".
- **It checks its own work.** Revoke reports an app as removed only after it
  reloads the platform's list and sees that the app is gone. If it cannot
  confirm that, it says so and tells you why.
- **No AI is involved in removing anything.** Removal always follows fixed,
  tested steps on the platform's own settings page.
- **Every change is tested** against practice copies of each platform's
  settings pages, including look-alike app names and pages that fail to load.

Two things to know:

- Removing an app's access cannot be undone from Revoke. To use that app again,
  connect it again from the app itself.
- Platforms change their settings pages from time to time. When Revoke cannot
  read a page, it tells you instead of guessing.

## Install

1. Open [Revoke in the Chrome Web Store](https://chromewebstore.google.com/detail/kfkjpbcofdefhigknkbegclopdgnmgci)
   and click **Add to Chrome**.
2. Click the Revoke icon in Chrome's toolbar to open the side panel. If you
   don't see the icon, click the puzzle-piece button and pin Revoke.

To build it from source instead, see the [development guide](docs/DEVELOPMENT.md).

## How to use it

1. **Sign in as usual.** In Chrome, be signed in to the accounts you want to
   check. Revoke uses those sign-ins; it never asks for a password.
2. **Click Sync.** Revoke opens each platform's settings page in a background
   tab and reads the list of connected apps. If you are signed out of a
   platform, it shows a **Sign in** button for that one.
3. **Look at the high-risk group first.** Click any app to see what it can do
   and why it is rated the way it is.
4. **Click Revoke access** on anything you don't recognise or no longer use,
   then confirm.

Good to know:

- For Google and Microsoft, the list appears straight away and the permissions
  fill in afterwards, one app at a time. With a lot of apps this can take 15
  minutes or more. You can keep using the list while it runs.
- If you use more than one Google account in the same browser, add them under
  **Settings → Google accounts** so each one is checked.
- While Revoke is working, Chrome may show a bar saying that Revoke "started
  debugging this browser". That is expected; see
  [What Chrome asks you to allow](#what-chrome-asks-you-to-allow).

## What it covers

| Where | Finds apps | Removes access | Shows what each app can do |
| --- | --- | --- | --- |
| Chrome extensions | Yes | Yes (uninstalls) | Yes |
| Google | Yes | Yes | Yes, filled in after the scan |
| GitHub | Yes | Yes | Yes |
| Microsoft (personal accounts) | Yes | Yes | Yes, filled in after the scan |
| LinkedIn | Yes | Yes | No, LinkedIn does not show it |
| Facebook | Yes | Yes | No, Facebook does not show it |
| X | Yes | Yes | No, X does not show it |
| Discord | Yes | Yes | No, Discord does not show it |

When a platform does not show what an app can do, Revoke marks the app **Not
rated** instead of calling it low risk. You can set the risk level yourself on
the app's page.

## Optional AI help

Revoke works without any AI. Occasionally a platform's page cannot be read the
normal way, for example after a redesign. If you want, Revoke can then use
Google's Gemini to read that page from screenshots.

- It is used only if you add your own
  [Gemini API key](https://aistudio.google.com/app/apikey) in **Settings**.
- Screenshots of the settings page Revoke opened, not your other tabs, are sent
  to Google. They show what that page shows, such as the names of your
  connected apps and your account name.
- The AI can click and scroll within that platform's own site. It cannot type,
  it is never given a password, and it is never used to remove access.
- Your key is stored in your browser and sent only to Google.

## What Chrome asks you to allow

When you install Revoke, Chrome lists what it is allowed to do. Here is what
each item is for.

| Chrome permission | Why Revoke needs it |
| --- | --- |
| Access to the supported sites | To open the connected-apps settings pages of Google, GitHub, LinkedIn, Facebook, Microsoft, X and Discord, read the list, and click remove. Revoke does not ask for access to all websites. |
| Debugger | Some pages ignore ordinary automated clicks, so Revoke uses Chrome's debugging feature to click the way a person would (Facebook removal, Google permission details). It also takes the screenshots for the optional AI help. It is used only on the settings tabs Revoke opens itself and is detached when the work is done, which is why Chrome shows a "started debugging" bar while it runs. |
| Manage extensions | To list your installed extensions and uninstall the ones you choose. |
| Tabs and scripting | To open the settings pages in background tabs and read them. |
| Storage | To keep your app list, notes and settings in your browser. |
| Side panel | To show Revoke beside the page you are on. |

The one address outside those platforms is Google's Gemini service, which is
contacted only if you turn on the optional AI help.

## Problems and security reports

- Something not working? Use **Settings → Report a bug**, or open an issue
  here. The bug report removes keys, email addresses, tokens and app names
  before you send it.
- Found a security problem? Please report it privately, as described in the
  [security policy](SECURITY.md).

## For developers

- [Development guide](docs/DEVELOPMENT.md): building from source, commands,
  project layout and tests.
- [Architecture](docs/ARCHITECTURE.md): how scanning, permission lookup and
  removal work, step by step.
- [Contributing](CONTRIBUTING.md): the checks to run and the rules for code
  that removes access.
- [Platform roadmap](docs/PLATFORM_ROADMAP.md): what is covered and what is
  planned.

## License

[MIT](LICENSE).

The side panel bundles two typefaces, [Inter](https://github.com/rsms/inter) and
[Space Grotesk](https://github.com/floriankarsten/space-grotesk), both under the
SIL Open Font License 1.1. Their licence texts ship with the extension in
`licenses/`.

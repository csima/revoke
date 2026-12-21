// A hermetic stand-in for the seven platforms' "connected apps" pages.
//
// Every request to a platform host is answered from in-memory state, so the
// real extension (service worker, page functions, side panel) can be driven
// through full sync and revoke flows with no network and no real account.
// The browser is pointed at a local HTTPS server with --host-resolver-rules
// (Playwright's request interception does not see the first navigation of a
// tab the extension itself opens, so routing alone is not enough).
// Revoking in a fixture page calls /__mock/revoke, which removes the app from
// the state, so the extension's own "verify it is gone" step sees real effects.
//
// The markup follows the shapes the extension's extractors are written against
// (see src/page/*). It is deliberately seeded with names that are substrings
// of one another ("Git" / "GitHub Desktop"), because revoking the wrong one of
// those was a real bug.
import { createServer, type Server } from "https";
import { execFileSync } from "child_process";
import { existsSync, mkdirSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

export type PlatformKey = "google" | "github" | "linkedin" | "facebook" | "microsoft" | "x" | "discord";

export interface MockApp {
  /** GitHub installations: which repositories the app is installed on. */
  repos?: "all" | "selected";
  /** X: the list row carries its own "Revoke access" button instead of linking to a detail page. */
  inline?: boolean;
  id: string;
  name: string;
  scopes?: string[];
  linkedOn?: string;
  lastUsed?: string;
}

export interface MockState {
  /** Platforms that answer with their login page instead of the app list. */
  loggedOut: Set<PlatformKey>;
  /**
   * Platforms whose list page fails to render: an empty shell with none of the
   * page's own headings (unlike a genuinely empty list, which is the normal
   * page with no rows).
   */
  blank: Set<PlatformKey>;
  /**
   * Platforms whose list page renders completely — headings and all — but
   * with no rows: what a real empty list looks like, and also what a list
   * whose rows never arrive looks like.
   */
  rowless: Set<PlatformKey>;
  /** Platforms that become `rowless` once any revoke has been attempted. */
  rowlessAfterRevoke: Set<PlatformKey>;
  /**
   * Platforms whose list rows arrive late (not GitHub, whose lists are read
   * from server-rendered HTML): the page chrome renders at once and the rows
   * are inserted by script after `slowRows.ms`.
   */
  slow: Set<PlatformKey>;
  /** Platforms that become `slow` once any revoke has been attempted. */
  slowAfterRevoke: Set<PlatformKey>;
  slowRows: {
    ms: number;
    /** Show a visible role="progressbar" until the rows arrive. */
    indicator: boolean;
    /** Instead of rows, an error message appears after `ms`. */
    thenError?: boolean;
  };
  /** With `rowless`: after this many ms the page navigates itself to a host the extension cannot read. */
  vanishMs: number;
  /** With `blank`: render the page chrome plus a "Something went wrong" message instead of a bare shell. */
  blankShowsError: boolean;
  /** Platforms whose hosts drop every connection (network down). */
  down: Set<PlatformKey>;
  /** Platforms that go `down` right after a revoke was performed. */
  downAfterRevoke: Set<PlatformKey>;
  /** Platforms that send every page to their home page (which has headings but no apps). */
  bounce: Set<PlatformKey>;
  /** Platforms that start to `bounce` right after a revoke was attempted. */
  bounceAfterRevoke: Set<PlatformKey>;
  /** GitHub: every app's own page shows a different app (stale link / redirect). */
  githubWrongDetail: boolean;
  /** GitHub: "Authorized GitHub Apps" answers with the "Confirm access" (sudo) page; the other lists load. */
  githubSudo: boolean;
  /** X: clicking a row's "Revoke access" opens nothing, while a stale, hidden confirmation sheet for another app is in the page. */
  xStaleSheet: boolean;
  /** Platforms that accept the revoke click but do nothing (the app stays connected). */
  noop: Set<PlatformKey>;
  /** Platforms whose list renders blank once any revoke has been attempted. */
  blankAfterRevoke: Set<PlatformKey>;
  /** Revoke attempts a `noop` platform ignored. */
  ignored: Array<{ platform: string; id: string }>;
  google: Record<number, { email: string; apps: MockApp[] }>;
  /** Which Google list page is served: the older <ul><li> list, or the
   *  "Linked apps" page as captured from a real account on 2026-12-20. */
  googleMarkup: "list" | "linkedapps";
  github: { oauth: MockApp[]; authorizations: MockApp[]; installations: MockApp[] };
  linkedin: MockApp[];
  facebook: MockApp[];
  microsoft: MockApp[];
  x: MockApp[];
  discord: MockApp[];
  /** Every revoke the fixture pages performed, in order. */
  revoked: Array<{ platform: string; name: string; list?: string; account?: number }>;
  /** Every document URL that was requested. */
  visited: string[];
}

export function defaultState(): MockState {
  return {
    loggedOut: new Set(),
    blank: new Set(),
    blankShowsError: false,
    rowless: new Set(),
    rowlessAfterRevoke: new Set(),
    slow: new Set(),
    slowAfterRevoke: new Set(),
    slowRows: { ms: 20000, indicator: false },
    vanishMs: 0,
    down: new Set(),
    downAfterRevoke: new Set(),
    bounce: new Set(),
    bounceAfterRevoke: new Set(),
    githubWrongDetail: false,
    githubSudo: false,
    xStaleSheet: false,
    noop: new Set(),
    blankAfterRevoke: new Set(),
    ignored: [],
    googleMarkup: "list",
    google: {
      0: {
        email: "first@example.test",
        apps: [
          // The longer look-alike is listed first, so substring matching would hit it.
          { id: "g2", name: "Slack Importer", scopes: ["See your personal info, including any personal info you've made publicly available"], linkedOn: "March 3, 2024" },
          { id: "g1", name: "Slack", scopes: ["See your primary Google Account email address", "See and download all your Google Drive files"], linkedOn: "October 24, 2025" },
        ],
      },
      1: {
        email: "second@example.test",
        apps: [
          { id: "g3", name: "Slack", scopes: ["Send email on your behalf"], linkedOn: "January 5, 2023" },
          { id: "g4", name: "Notion", scopes: ["See your primary Google Account email address"], linkedOn: "June 9, 2022" },
        ],
      },
    },
    github: {
      oauth: [
        { id: "0a1b2c3d4e5f6a7b8c9d", name: "Git Tower", lastUsed: "Last used within the last week", scopes: ["Full control of private repositories", "Access user email addresses (read-only)"] },
        { id: "Ov23liAAAAAAAAAAAAAA", name: "Git", lastUsed: "Never used", scopes: ["Read all user profile data"] },
        { id: "1a1b2c3d4e5f6a7b8c9d", name: "Vercel", lastUsed: "Last used within the last 2 months", scopes: ["Create gists"] },
      ],
      authorizations: [{ id: "Iv1.fffb0123456789ab", name: "Vercel", lastUsed: "Last used within the last week", scopes: ["Verify your GitHub identity", "Act on your behalf"] }],
      installations: [
        { id: "501", name: "Vercel", repos: "selected", scopes: ["<strong>Read</strong> and <strong>write</strong> access to code and workflows"] },
        { id: "502", name: "Renovate", repos: "all", scopes: ["<strong>Read</strong> access to metadata"] },
      ],
    },
    linkedin: [{ id: "l1", name: "ZoomInfo" }, { id: "l2", name: "Zoom" }],
    facebook: [{ id: "f1", name: "Spotify for Artists" }, { id: "f2", name: "Spotify" }],
    microsoft: [
      { id: "m1", name: "Outlook Mobile Sync", scopes: ["Read your profile", "Access your email addresses"] },
      { id: "m2", name: "Outlook", scopes: ["Read your profile"] },
    ],
    x: [{ id: "9001", name: "GitHub Desktop" }, { id: "9002", name: "Git" }, { id: "9003", name: "Buffer" }],
    discord: [{ id: "d1", name: "Midjourney Bot" }, { id: "d2", name: "Midjourney" }, { id: "d3", name: "Spotify" }],
    revoked: [],
    visited: [],
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const ICON = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const html = (title: string, body: string, head = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>${head}</head><body>${body}</body></html>`;

// A list page that failed to render (see MockState.blank).
function blankPage(state: MockState, title: string, heading: string, head = ""): string {
  return state.blankShowsError
    ? html(title, `<h1>${esc(heading)}</h1><p>Something went wrong. Try reloading.</p>`, head)
    : html(title, `<div id="root"></div>`, head);
}

// The rows of a list page, as the current mode delivers them into `container`
// (a selector for the element the rows sit in): at once, never (`rowless`), or
// late (`slow`).
function listRows(state: MockState, platform: PlatformKey, rows: string, container: string): string {
  if (state.rowless.has(platform)) {
    return state.vanishMs
      ? `<script>setTimeout(() => { location.href = "https://unreadable.invalid/"; }, ${state.vanishMs});</script>`
      : "";
  }
  if (!state.slow.has(platform) || platform === "github") return rows;
  const { ms, indicator, thenError } = state.slowRows;
  const arrive = thenError
    ? `document.body.insertAdjacentHTML("beforeend", "<p>Something went wrong. Try reloading.</p>");
       const spin = document.getElementById("late-spin"); if (spin) spin.remove();`
    : `document.querySelector(${JSON.stringify(container)}).innerHTML = ${JSON.stringify(rows)};`;
  return `${indicator ? `<div id="late-spin" role="progressbar" aria-label="Loading" style="width:24px;height:24px">Loading</div>` : ""}
    <script>setTimeout(() => { ${arrive} }, ${ms});</script>`;
}

// Shared by every fixture page: tell the mock a revoke happened, then run `then`.
const REVOKE_JS = `
  async function mockRevoke(params, then) {
    await fetch("/__mock/revoke?" + new URLSearchParams(params).toString());
    if (then) then();
  }
`;

// ── Google ────────────────────────────────────────────────────────────────────
// What the list page says when the account has no apps at all. The reader
// only accepts "no apps" from a page that says so (src/page/google.ts). This
// wording has not been captured from a real empty account.
const GOOGLE_EMPTY = `<p>You have no connections to third-party apps or services.</p>`;
function googleAccount(state: MockState, path: string): { index: number; base: string } {
  const m = path.match(/^\/u\/(\d+)\//);
  return m ? { index: Number(m[1]), base: `/u/${m[1]}` } : { index: 0, base: "" };
}
function googleLogin(): string {
  return html("Sign in - Google Accounts", `<h1>Sign in</h1><input type="email" name="identifier">`);
}
function googleList(state: MockState, index: number, base = ""): string {
  const acct = state.google[index];
  if (!acct) return googleLogin();
  if (state.blank.has("google")) return blankPage(state, "Google Account", "Third-party apps & services");
  if (state.googleMarkup === "linkedapps") return googleLinkedApps(state, index, base);
  const rows = acct.apps.map(a =>
    `<li><a href="connections/link?id=${a.id}"><img src="${ICON}" alt=""><div>${esc(a.name)}</div></a></li>`).join("");
  return html("Third-party apps & services",
    `<header>Google Account</header><h1>Third-party apps &amp; services</h1>
     <p>Keep track of your connections</p>${acct.apps.length ? "" : GOOGLE_EMPTY}<ul>${listRows(state, "google", rows, "ul")}</ul>`);
}
// The "Linked apps" page as a real account showed it on 2026-12-20 (structure
// from e2e/_googleprobe.mjs): no <li> per app. Each app is a
// <div jsname><a href="/linkedapps/overview/<id>"> holding an
// <img role="presentation"> and the name; the page's only icon-bearing <li> is
// the "View by" bar, with a help popup and the filter chips; and a Google
// service row links to /linkedapps itself, with a status under its name.
function googleLinkedApps(state: MockState, index: number, base: string): string {
  const acct = state.google[index];
  const rows = acct.apps.map((a, i) =>
    `<div jsname="r${i}"><a href="${base}/linkedapps/overview/${a.id}" jsaction="click:open" data-provider-index="${i}"><span jsname="ink"></span><div><div><div><img role="presentation" src="${ICON}" data-iml="1"></div><div><div><div>${esc(a.name)}</div></div></div></div></div></a></div>`).join("");
  const service =
    `<div jsname="svc" jsaction="click:open" data-service-id="1"><a href="${base}/linkedapps" jsaction="click:open"><span jsname="ink"></span><div><div><div><img role="presentation" src="${ICON}" data-iml="1"></div><div><div><div>Search</div></div></div><div><div aria-label="Linked">Linked</div></div></div></div></a></div>`;
  const chip = (label: string) => `<button jsaction="click:filter" aria-pressed="false"><span>${label}</span></button>`;
  return html("Linked apps",
    `<header role="banner"><a href="/?tab=kk" aria-label="Google Account"><span>Account</span></a></header>
     <main><h1>Linked apps</h1>
     <ul><li><div><div><div><div>View by:<span></span><span><button jsaction="click:help" aria-label="Help"><svg width="20" height="20"></svg></button>
       <div role="dialog" jsaction="x" hidden><ul><li><b>Sign in with Google</b> lets you use your Google Account to sign in to an app.</li>
       <li><b>Linked account</b> shares information between a Google service and an app.</li></ul>
       <a href="https://support.google.com/accounts/answer/16670080?hl=en">Learn more about your connections to third-party apps and services</a></div></span></div>
       <div role="toolbar">${chip(`Sign in with Google (${acct.apps.length})`)}${chip("Linked account (1)")}${chip("Access to (1)")}</div></div></div></div></li></ul>
     ${acct.apps.length ? "" : GOOGLE_EMPTY}<div jsaction="x"><div id="apps">${listRows(state, "google", rows, "#apps")}</div>${service}</div>
     <a href="${base}/linkedapps/settings">Settings</a></main>`);
}
function googleDetail(state: MockState, index: number, base: string, id: string): string {
  const app = state.google[index]?.apps.find(a => a.id === id);
  if (!app) return html("Third-party apps & services", `<p>This connection no longer exists.</p>`);
  return html(`${app.name} - Google Account`,
    `<h1>${esc(app.name)}</h1>
     <section><h2>${esc(app.name)} has some access to your Google Account</h2>
       ${(app.scopes || []).map(s => `<div>${esc(s)}</div>`).join("")}
       <div>Linked on: ${esc(app.linkedOn || "January 1, 2020")}</div>
     </section>
     <div role="button" id="del" tabindex="0"><span>Delete all</span></div>
     <div id="dlg" role="dialog" hidden>
       <p>Delete all connections with ${esc(app.name)}?</p>
       <button id="cancel">Cancel</button><button id="ok">Confirm</button>
     </div>
     <script>${REVOKE_JS}
       document.getElementById("del").onclick = () => { document.getElementById("dlg").hidden = false; };
       document.getElementById("cancel").onclick = () => { document.getElementById("dlg").hidden = true; };
       document.getElementById("ok").onclick = () =>
         mockRevoke({ platform: "google", account: "${index}", id: "${app.id}" }, () => { location.href = "${base}/connections"; });
     </script>`);
}

// ── GitHub ────────────────────────────────────────────────────────────────────
function githubLogin(): string {
  return html("Sign in to GitHub · GitHub", `<div class="auth-form"><input name="login"><input name="password" type="password"></div>`);
}
// Markup mirrors github.com as captured in December 2026 (see src/page/github.ts).
const GH_HEAD = `<meta name="user-login" content="octo-test">`;
const ghFrame = (title: string, inner: string) =>
  html(title, `<main><turbo-frame id="settings-frame">${inner}</turbo-frame></main>`, GH_HEAD);
const GH_REVOKE_ALL = `
  <details><summary class="btn btn-sm btn-danger" role="button">Revoke all</summary>
    <details-dialog role="dialog"><form action="/settings/connections/applications/revoke_all" method="post">
      <button type="submit" class="btn btn-block btn-danger">I understand, revoke access for everything</button></form></details-dialog></details>`;
function ghGrantRow(a: MockApp, authz: boolean): string {
  const href = `/settings/connections/applications/${a.id}`;
  const control = authz
    ? `<details class="details-reset details-overlay"><summary class="btn btn-sm btn-danger" role="button">Revoke</summary>
         <details-dialog role="dialog"><form class="js-revoke-access-form" action="${href}" method="post">
           <button type="submit" class="btn-danger btn btn-block">I understand, revoke access</button></form></details-dialog></details>`
    : `<details class="details-reset details-overlay js-dropdown-details">
         <summary aria-haspopup="true" aria-label="Show more options" class="btn-link">…</summary>
         <div class="dropdown-menu">
           <details><summary class="dropdown-item btn-link" role="button">Report abuse</summary>
             <details-dialog aria-label="Report Abuse"><form action="${href}/report" method="post">
               <input type="checkbox" name="revoke"> Revoke ${esc(a.name)}
               <button type="submit" class="btn btn-block btn-danger">Report ${esc(a.name)}</button></form></details-dialog></details>
           <details><summary class="dropdown-item btn-link menu-item-danger" role="button">Revoke</summary>
             <details-dialog role="dialog"><h3 class="Box-title">Are you sure you want to revoke authorization?</h3>
               <form action="${href}" method="post">
                 <button type="submit" class="btn btn-block btn-danger">I understand, revoke access</button></form></details-dialog></details>
         </div></details>`;
  return `
    <div id="oauth-authorization-${a.id.replace(".", "-")}" class="${authz ? "oauth-border " : ""}js-revoke-item" data-id="${a.id}" data-type="application">
      <div class="border-top"><div class="TableObject">
        <div class="TableObject-item"><a class="CircleBadge CircleBadge--small" href="${href}">
          <img class="CircleBadge-icon" alt="${esc(a.name)}" src="${ICON}" height="30" width="30"></a></div>
        <div class="TableObject-item TableObject-item--primary">
          <span${authz ? "" : ` class="text-bold color-fg-default"`}><a class="developer-app-name" href="${href}">${esc(a.name)}</a></span>
          <p class="text-small color-fg-muted">${esc(a.lastUsed || "Never used")} · Owned by <a class="Link--inTextBlock" href="/someone">someone</a></p>
        </div>
        ${control}
      </div></div>
    </div>`;
}
// GitHub's "Confirm access" page, as /settings/apps/authorizations answered on
// 2026-12-20 for a signed-in account: status 200 at the same URL, no password
// field for a passkey account, the settings frame replaced by div#sudo.
function githubSudoPage(): string {
  return html("Confirm access", `<main><div id="sudo">
    <h1>Confirm access</h1>
    <div id="header-passkey"><h2>Passkey</h2></div>
    <form action="/sessions/sudo" method="post"><button type="submit" class="btn btn-primary">Use passkey</button></form>
    <div hidden><div id="header-mobile"><h2>GitHub Mobile</h2></div>
      <form action="/sessions/sudo" method="post"><button type="submit">Send</button></form></div>
    <h2>Having problems?</h2>
  </div></main>`, GH_HEAD);
}
function githubOauthList(state: MockState): string {
  if (state.blank.has("github")) return blankPage(state, "GitHub", "Applications", GH_HEAD);
  const rows = state.github.oauth.map(a => ghGrantRow(a, false)).join("");
  return ghFrame("Authorized OAuth Apps", `<div class="Subhead"><h2>Applications</h2></div>${GH_REVOKE_ALL}<div class="border-bottom">${listRows(state, "github", rows, "")}</div>`);
}
function githubAuthzList(state: MockState): string {
  if (state.blank.has("github")) return blankPage(state, "GitHub", "Applications", GH_HEAD);
  const rows = state.github.authorizations.map(a => ghGrantRow(a, true)).join("");
  return ghFrame("Authorized GitHub Apps", `<div class="Subhead"><h2>Applications</h2></div>${GH_REVOKE_ALL}${listRows(state, "github", rows, "")}`);
}
function githubInstallList(state: MockState): string {
  // The only link in an installation row reads "Configure"; the name is a plain
  // span. Some rows carry an extra "Review request" link that must be ignored.
  if (state.blank.has("github")) return blankPage(state, "GitHub", "Applications", GH_HEAD);
  const rows = state.github.installations.map((a, i) => `
    <div class="Box-row d-flex flex-items-center gap-2">
      <div class="CircleBadge CircleBadge--small"><img class="CircleBadge-icon" alt="${esc(a.name)}" src="${ICON}"></div>
      <span class="text-bold color-fg-default">${esc(a.name)}</span>
      ${i === 0 ? `Permission updates requested. <a class="Link--inTextBlock" href="/settings/installations/${a.id}/permissions/update">Review request</a>.` : ""}
      <div class="d-flex flex-1"><div class="BtnGroup flex-auto">
        <a class="btn iconbutton BtnGroup-item float-right" href="/settings/installations/${a.id}">Configure</a></div></div>
    </div>`).join("");
  return ghFrame("Installed GitHub Apps", `<div class="Subhead"><h2>Applications</h2></div><div class="Box">${listRows(state, "github", rows, "")}</div>`);
}
function githubGrantDetail(state: MockState, id: string): string {
  const oauth = state.github.oauth.find(a => a.id === id);
  const authz = state.github.authorizations.find(a => a.id === id);
  const app = oauth || authz;
  if (!app) return html("Page not found · GitHub", `<main><h1>404</h1></main>`, GH_HEAD);
  const list = oauth ? "oauth" : "authorizations";
  const scopes = app.scopes || [];
  const perms = oauth
    ? `<div>${scopes.map(s => `<div class="pl-0 listgroup-item"><svg class="octicon"></svg> ${esc(s)}</div>`).join("")}</div>`
    : `<p><strong>${esc(app.name)}</strong> can access your account <strong>octo-test</strong> to:</p>
       <ul class="tmp-mb-3 tmp-ml-4">${scopes.map(s => `<li>${esc(s)}</li>`).join("")}</ul>`;
  return ghFrame(`Connection with ${app.name}`, `<div class="oauth-application-info">
      <div class="d-flex"><div><h2 class="f2 text-normal">${esc(app.name)}</h2>
        <div class="text-small color-fg-muted"><span class="tmp-mr-3">${esc(app.lastUsed || "Never used")}</span></div></div></div>
      <div class="Subhead Subhead--spacious"><h2 class="Subhead-heading">Permissions</h2>
        <div class="Subhead-actions"><details>
          <summary class="btn btn-sm btn-danger" role="button">Revoke access</summary>
          <details-dialog aria-label="Are you sure you want to revoke authorization?" role="dialog">
            <form action="/settings/connections/applications/${app.id}" method="post" id="revform">
              <button type="submit" class="btn-danger btn btn-block">I understand, revoke access</button></form>
          </details-dialog></details></div></div>
      ${perms}
    </div>
    <script>${REVOKE_JS}
      document.getElementById("revform").addEventListener("submit", e => {
        e.preventDefault();
        mockRevoke({ platform: "github", list: "${list}", id: "${app.id}" }, () => { location.href = "/settings/applications"; });
      });
    </script>`);
}
function githubInstallDetail(state: MockState, id: string): string {
  const app = state.github.installations.find(a => a.id === id);
  if (!app) return html("Page not found · GitHub", `<main><h1>404</h1></main>`, GH_HEAD);
  return ghFrame(`Installed GitHub App - ${app.name}`, `
      <div class="d-flex"><div><h2 class="f2 text-normal">${esc(app.name)}</h2>
        <div class="text-small color-fg-muted"><span class="tmp-mr-3">Installed
          <relative-time tense="past" datetime="2026-09-06T14:59:57Z">September 6, 2026 14:59</relative-time></span></div></div></div>
      <div class="Subhead Subhead--spacious"><h2 class="Subhead-heading">Permissions</h2></div>
      <ul>${(app.scopes || []).map(s => `<li class="Box-row border-bottom px-0"><svg class="octicon"></svg> ${s}</li>`).join("")}</ul>
      <h2 class="Subhead-heading">Repository access</h2>
      <form class="js-integrations-install-form" action="/settings/installations/${app.id}/update" method="post" onsubmit="return false">
        <input type="hidden" name="_method" value="put">
        <input type="radio" value="all" ${app.repos === "all" ? "checked" : ""} name="install_target" id="install_target_all"> All repositories
        <input type="radio" value="selected" ${app.repos === "selected" ? "checked" : ""} name="install_target" id="install_target_selected"> Only select repositories
        <button type="submit" disabled class="Button">Save</button></form>
      <div id="danger-zone" class="Subhead"><h2 class="Subhead-heading">Danger zone</h2></div>
      <div class="Box Box--danger">
        <div class="Box-row"><form class="float-right" method="post" action="/settings/installations/${app.id}/suspended" id="susp">
          <input class="btn btn-danger" data-confirm="Are you sure you want to suspend this GitHub App?" type="submit" value="Suspend"></form>
          <strong>Suspend your installation</strong></div>
        <div class="Box-row"><form class="float-right" method="post" action="/settings/installations/${app.id}" id="unin">
          <input type="hidden" name="_method" value="delete">
          <input class="btn btn-danger" data-confirm="This action cannot be undone. Are you sure you want to uninstall this GitHub App?" type="submit" value="Uninstall"></form>
          <strong>Uninstall "${esc(app.name)}"</strong></div>
      </div>
    <script>${REVOKE_JS}
      // data-confirm: a native confirm() guards the submit, as on github.com.
      for (const form of [document.getElementById("susp"), document.getElementById("unin")]) {
        form.addEventListener("submit", e => {
          e.preventDefault();
          if (!confirm(form.querySelector("[data-confirm]").dataset.confirm)) return;
          if (form.id === "unin") {
            mockRevoke({ platform: "github", list: "installations", id: "${app.id}" }, () => { location.href = "/settings/installations"; });
          } else {
            mockRevoke({ platform: "github", list: "SUSPENDED-" + "${app.id}", id: "none" });
          }
        });
      }
    </script>`);
}

// ── LinkedIn ──────────────────────────────────────────────────────────────────
function linkedinList(state: MockState): string {
  if (state.blank.has("linkedin")) return blankPage(state, "LinkedIn", "Permitted services");
  const rows = state.linkedin.map(a => `
    <li class="permitted-service__wrapper" data-id="${a.id}">
      <img src="${ICON}" alt="${esc(a.name)}">
      <button type="button" aria-label="Remove ${esc(a.name)} service">Remove</button>
    </li>`).join("");
  const none = state.linkedin.length ? "" : `<p>You have not granted access to any services.</p>`;
  return html("Permitted services | LinkedIn", `<h1>Permitted services</h1>${none}<ul>${listRows(state, "linkedin", rows, "ul")}</ul>
    <script>${REVOKE_JS}
      for (const li of document.querySelectorAll("li.permitted-service__wrapper")) {
        li.querySelector("button").onclick = () => mockRevoke({ platform: "linkedin", id: li.dataset.id }, () => li.remove());
      }
    </script>`);
}

// ── Facebook ──────────────────────────────────────────────────────────────────
// Mirrors what src/page/facebook.ts reads on the real Apps and Websites page:
// each app links to its app_details page, sits beside "Added on <date>" and a
// Remove button, and removing asks "Remove <app>?" in a dialog that mentions
// "connections between Facebook and <app>" and has a pre-ticked notify box.
function facebookList(state: MockState): string {
  if (state.blank.has("facebook")) return blankPage(state, "Facebook settings", "Apps and websites");
  const rows = state.facebook.map(a => `
    <div class="row" data-id="${a.id}" data-name="${esc(a.name)}" style="display:flex;gap:12px;align-items:center;padding:8px">
      <img src="${ICON}" alt="" width="32" height="32">
      <a href="/settings/applications/app_details/?app_id=${a.id}">${esc(a.name)}</a><span>Added on Jan 2, 2024</span>
      <div role="button" aria-label="Remove" tabindex="0" style="padding:6px 12px;border:1px solid #888">Remove</div>
    </div>`).join("");
  const none = state.facebook.length ? "" : `<p>You have no apps or websites to review.</p>`;
  return html("Apps and websites | Facebook", `<h1>Apps and websites</h1>${none}<div id="list">${listRows(state, "facebook", rows, "#list")}</div>
    <div id="dlg" role="dialog" hidden style="position:fixed;top:60px;left:40px;width:420px;background:#fff;border:1px solid #000;padding:16px">
      <h2 id="dlgtitle"></h2>
      <p id="dlgtext"></p>
      <label><input type="checkbox" id="notify" checked aria-label="Allow Facebook to notify the app that your login connection was removed"> Notify the app</label>
      <div style="display:flex;gap:8px"><div role="button" id="cancel" style="padding:6px 12px;border:1px solid #888">Cancel</div>
      <div role="button" id="ok" aria-label="Remove" style="padding:6px 12px;border:1px solid #888">Remove</div></div>
    </div>
    <script>${REVOKE_JS}
      let pending = null;
      // Real mouse events only, like Facebook's React UI: ignore script clicks.
      const real = fn => e => { if (e.isTrusted) fn(e); };
      document.getElementById("list").addEventListener("click", real(e => {
        const button = e.target.closest("[role=button]");
        const row = button && button.closest(".row");
        if (!row) return;
        pending = row;
        document.getElementById("dlgtitle").textContent = "Remove " + row.dataset.name + "?";
        document.getElementById("dlgtext").textContent =
          "This will remove connections between Facebook and " + row.dataset.name + ". It will no longer have access to your information.";
        document.getElementById("notify").checked = true;
        document.getElementById("dlg").hidden = false;
      }));
      document.getElementById("cancel").addEventListener("click", real(() => { document.getElementById("dlg").hidden = true; }));
      document.getElementById("ok").addEventListener("click", real(() => {
        const row = pending;
        document.getElementById("dlg").hidden = true;
        mockRevoke({ platform: "facebook", id: row.dataset.id }, () => row.remove());
      }));
    </script>`);
}

// ── Microsoft ─────────────────────────────────────────────────────────────────
function microsoftList(state: MockState): string {
  if (state.blank.has("microsoft")) return blankPage(state, "Microsoft account", "Apps and services you've given access");
  const rows = state.microsoft.map(a => `
    <a class="consentManageServiceLink" href="/consent/Edit?client_id=${a.id}">
      <img src="${ICON}" alt=""><span class="consentManageAppName">${esc(a.name)}</span></a>`).join("");
  return html("Apps and services you've given access", `<h1>Apps and services you've given access</h1><div id="list">${listRows(state, "microsoft", rows, "#list")}</div>`);
}
function microsoftDetail(state: MockState, id: string): string {
  const app = state.microsoft.find(a => a.id === id);
  if (!app) return html("Microsoft account", `<p>Not found</p>`);
  return html(`${app.name}`, `<h1>${esc(app.name)}</h1>
    ${(app.scopes || []).map(s => `<div>${esc(s)}</div>`).join("")}
    <button type="button" id="rm">Remove these permissions</button>
    <script>${REVOKE_JS}
      document.getElementById("rm").onclick = () =>
        mockRevoke({ platform: "microsoft", id: "${app.id}" }, () => { location.href = "/consent/Manage"; });
    </script>`);
}

// ── X ─────────────────────────────────────────────────────────────────────────
function xLogin(): string {
  return html("Log in to X / X", `<h1>Sign in to X</h1><label>Phone, email or username<input autocomplete="username" name="text"></label>`);
}
const X_NAV = `<a data-testid="SideNav_NewTweet_Button" href="/compose/post">Post</a>`;
function xList(state: MockState): string {
  // Two row shapes: a link to the app's own page, or (inline) a row with its
  // own "Revoke access" button. No whitespace between the blocks, as in a
  // React-rendered page.
  if (state.blank.has("x")) return blankPage(state, "X", "Connected apps");
  const rows = state.x.map(a => a.inline
    ? `<div class="inline-row"><div><span>${esc(a.name)}</span></div><div role="button" tabindex="0" class="inline-revoke" data-id="${a.id}" data-name="${esc(a.name)}">Revoke access</div></div>`
    : `<a href="/settings/connected_apps/${a.id}" role="link"><div><span>${esc(a.name)}</span></div></a>`).join("");
  return html("Connected apps / X", `${X_NAV}<h2>Connected apps</h2><section>${listRows(state, "x", rows, "section")}</section>
    <div id="sheet" data-testid="confirmationSheetDialog" role="alertdialog" hidden>
      <p id="sheet-q"></p>
      <div role="button" data-testid="confirmationSheetCancel" id="cancel">Cancel</div>
      <div role="button" data-testid="confirmationSheetConfirm" id="ok">Revoke</div>
    </div>
    <script>${REVOKE_JS}
      // Stale-sheet mode: the hidden sheet is already wired to the first app,
      // and a row's own button opens nothing.
      const stale = ${JSON.stringify(state.xStaleSheet ? (state.x[0]?.id ?? null) : null)};
      let pending = stale;
      for (const b of document.querySelectorAll(".inline-revoke")) {
        b.onclick = () => {
          if (stale) return;
          pending = b.dataset.id; document.getElementById("sheet-q").textContent = "Revoke " + b.dataset.name + "?"; document.getElementById("sheet").hidden = false;
        };
      }
      document.getElementById("cancel").onclick = () => { document.getElementById("sheet").hidden = true; };
      document.getElementById("ok").onclick = () => mockRevoke({ platform: "x", id: pending }, () => { location.reload(); });
    </script>`);
}
function xDetail(state: MockState, id: string): string {
  const app = state.x.find(a => a.id === id);
  if (!app) return html("X", `${X_NAV}<p>Something went wrong.</p>`);
  return html(`${app.name} / X`, `${X_NAV}<h2>${esc(app.name)}</h2><p>Read and write access</p>
    <div role="button" id="rev" tabindex="0">Revoke app permissions</div>
    <div id="sheet" data-testid="confirmationSheetDialog" role="alertdialog" hidden>
      <p>Revoke ${esc(app.name)}?</p>
      <div role="button" data-testid="confirmationSheetCancel" id="cancel">Cancel</div>
      <div role="button" data-testid="confirmationSheetConfirm" id="ok">Revoke</div>
    </div>
    <script>${REVOKE_JS}
      document.getElementById("rev").onclick = () => { document.getElementById("sheet").hidden = false; };
      document.getElementById("cancel").onclick = () => { document.getElementById("sheet").hidden = true; };
      document.getElementById("ok").onclick = () =>
        mockRevoke({ platform: "x", id: "${app.id}" }, () => { location.href = "/settings/connected_apps"; });
    </script>`);
}

// ── Discord ───────────────────────────────────────────────────────────────────
function discordLogin(): string {
  return html("Discord", `<h1>Welcome back!</h1><input name="email" type="email"><input name="password" type="password">`);
}
function discordList(state: MockState): string {
  if (state.blank.has("discord")) return blankPage(state, "Discord", "Authorized Apps");
  const rows = state.discord.map(a => `
    <div class="app-row" data-id="${a.id}">
      <img src="${ICON}" alt="${esc(a.name)}"><h3>${esc(a.name)}</h3>
      <div>Permissions: access your username</div>
      <button type="button">Deauthorize</button>
    </div>`).join("");
  // The confirm modal is created on demand, as in a real client.
  return html("Discord | Authorized Apps", `<h2>Authorized Apps</h2><div id="list">${listRows(state, "discord", rows, "#list")}</div>
    <script>${REVOKE_JS}
      for (const row of document.querySelectorAll(".app-row")) {
        row.querySelector("button").onclick = () => {
          const modal = document.createElement("div");
          modal.setAttribute("role", "dialog");
          modal.setAttribute("aria-modal", "true");
          modal.innerHTML = "<h2></h2><button type='button' class='cancel'>Cancel</button><button type='button' class='ok'>Deauthorize</button>";
          modal.querySelector("h2").textContent = "Deauthorize " + row.querySelector("h3").textContent + "?";
          modal.querySelector(".cancel").onclick = () => modal.remove();
          modal.querySelector(".ok").onclick = () => {
            modal.remove();
            mockRevoke({ platform: "discord", id: row.dataset.id }, () => row.remove());
          };
          document.body.appendChild(modal);
        };
      }
    </script>`);
}

// ── Router ────────────────────────────────────────────────────────────────────
type Reply = { status?: number; body?: string; location?: string; contentType?: string };

function removeById(list: MockApp[], id: string): MockApp | undefined {
  const i = list.findIndex(a => a.id === id);
  return i >= 0 ? list.splice(i, 1)[0] : undefined;
}

function applyRevoke(state: MockState, q: URLSearchParams): void {
  const platform = q.get("platform") as PlatformKey;
  const id = q.get("id") || "";
  if (state.blankAfterRevoke.has(platform)) state.blank.add(platform);
  if (state.downAfterRevoke.has(platform)) state.down.add(platform);
  if (state.rowlessAfterRevoke.has(platform)) state.rowless.add(platform);
  if (state.slowAfterRevoke.has(platform)) state.slow.add(platform);
  if (state.bounceAfterRevoke.has(platform)) state.bounce.add(platform);
  if (state.noop.has(platform)) { state.ignored.push({ platform, id }); return; }
  let removed: MockApp | undefined;
  let extra: { list?: string; account?: number } = {};
  if (platform === "google") {
    const account = Number(q.get("account") || 0);
    removed = removeById(state.google[account]?.apps || [], id);
    extra = { account };
  } else if (platform === "github") {
    const list = (q.get("list") || "oauth") as keyof MockState["github"];
    removed = removeById(state.github[list], id);
    extra = { list };
  } else if (platform in state) {
    removed = removeById(state[platform] as MockApp[], id);
  }
  if (removed) state.revoked.push({ platform, name: removed.name, ...extra });
}

const HOSTS: Record<string, PlatformKey> = {
  "accounts.google.com": "google", "myaccount.google.com": "google", "github.com": "github",
  "www.linkedin.com": "linkedin", "www.facebook.com": "facebook", "login.live.com": "microsoft",
  "account.live.com": "microsoft", "x.com": "x", "discord.com": "discord",
};
export const platformOfHost = (host: string): PlatformKey | undefined => HOSTS[host];

export function respond(state: MockState, rawUrl: string): Reply | null {
  const url = new URL(rawUrl);
  const host = url.hostname;
  const path = url.pathname;

  if (path === "/__mock/revoke") {
    applyRevoke(state, url.searchParams);
    return { body: "ok", contentType: "text/plain" };
  }

  const bounced = platformOfHost(host);
  if (bounced && state.bounce.has(bounced) && path !== "/") return { status: 302, location: `https://${host}/` };

  if (host === "accounts.google.com") return { body: googleLogin() };
  if (host === "myaccount.google.com") {
    if (state.loggedOut.has("google")) {
      return { status: 302, location: "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent(rawUrl) };
    }
    const { index, base } = googleAccount(state, path);
    const rest = base ? path.slice(base.length) : path;
    if (!state.google[index]) return { status: 302, location: "https://accounts.google.com/ServiceLogin?authuser=" + index };
    if (rest === "/connections" || rest === "/connections/") return { body: googleList(state, index, base) };
    if (rest === "/connections/link") return { body: googleDetail(state, index, base, url.searchParams.get("id") || "") };
    if (rest === "/linkedapps" || rest === "/linkedapps/") return { body: googleList(state, index, base) };
    const overview = rest.match(/^\/linkedapps\/overview\/([^/]+)$/);
    if (overview) return { body: googleDetail(state, index, base, decodeURIComponent(overview[1])) };
    return { body: html("Google Account", "<h1>Google Account</h1>") };
  }

  if (host === "github.com") {
    if (path === "/login" || path === "/session") return { body: githubLogin() };
    if (state.loggedOut.has("github")) return { status: 302, location: "https://github.com/login?return_to=" + encodeURIComponent(path) };
    if (path === "/settings/applications") return { body: githubOauthList(state) };
    if (path === "/settings/apps/authorizations") return { body: state.githubSudo ? githubSudoPage() : githubAuthzList(state) };
    if (path === "/settings/installations") return { body: githubInstallList(state) };
    let m = path.match(/^\/settings\/connections\/applications\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const other = [...state.github.oauth, ...state.github.authorizations].find(a => a.id !== id);
      return { body: githubGrantDetail(state, state.githubWrongDetail && other ? other.id : id) };
    }
    m = path.match(/^\/settings\/installations\/(\d+)$/);
    if (m) return { body: githubInstallDetail(state, m[1]) };
    return { body: html("GitHub", "<main><h1>Dashboard</h1></main>", GH_HEAD) };
  }

  if (host === "www.linkedin.com") {
    if (path.startsWith("/login") || state.loggedOut.has("linkedin")) {
      return path.startsWith("/login")
        ? { body: html("LinkedIn Login, Sign in | LinkedIn", `<form class="login__form"><input id="username" name="session_key"></form>`) }
        : { status: 302, location: "https://www.linkedin.com/login?fromSignIn=true" };
    }
    if (path.includes("permitted-services")) return { body: linkedinList(state) };
    return { body: html("LinkedIn", "<h1>Feed</h1>") };
  }

  if (host === "www.facebook.com") {
    if (path.startsWith("/login") || state.loggedOut.has("facebook")) {
      return path.startsWith("/login")
        ? { body: html("Log in to Facebook", `<input id="email" name="email"><input name="pass" type="password">`) }
        : { status: 302, location: "https://www.facebook.com/login/?next=%2Fsettings" };
    }
    if (path === "/settings" || path === "/settings/") return { body: facebookList(state) };
    return { body: html("Facebook home", "<h1>Home</h1>") };
  }

  if (host === "login.live.com") return { body: html("Sign in to your Microsoft account", `<input name="loginfmt" id="i0116">`) };
  if (host === "account.live.com") {
    if (state.loggedOut.has("microsoft")) return { status: 302, location: "https://login.live.com/login.srf" };
    if (path === "/consent/Manage") return { body: microsoftList(state) };
    if (path === "/consent/Edit") return { body: microsoftDetail(state, url.searchParams.get("client_id") || "") };
    return { body: html("Microsoft account", "<h1>Account</h1>") };
  }

  if (host === "x.com") {
    if (path.startsWith("/i/flow/login")) return { body: xLogin() };
    if (state.loggedOut.has("x")) return { status: 302, location: "https://x.com/i/flow/login?redirect_after_login=%2Fsettings%2Fconnected_apps" };
    if (path === "/settings/connected_apps") return { body: xList(state) };
    const m = path.match(/^\/settings\/connected_apps\/([^/]+)$/);
    if (m) return { body: xDetail(state, m[1]) };
    return { body: html("Home / X", `${X_NAV}<h1>Home</h1>`) };
  }

  if (host === "discord.com") {
    if (path.startsWith("/login")) return { body: discordLogin() };
    if (state.loggedOut.has("discord")) return { status: 302, location: "https://discord.com/login?redirect_to=%2Fchannels%2F%40me" };
    if (path.startsWith("/channels/")) return { body: discordList(state) };
    return { body: html("Discord", "<h1>Discord</h1>") };
  }

  return null;
}

// ── Local HTTPS server (used by the extension-level suite) ────────────────────
function selfSignedCert(): { key: Buffer; cert: Buffer } {
  const dir = join(tmpdir(), "revoke-e2e-cert");
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  if (!existsSync(key) || !existsSync(cert)) {
    mkdirSync(dir, { recursive: true });
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
      "-days", "30", "-subj", "/CN=revoke-e2e-mock",
    ], { stdio: "ignore" });
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

export interface MockServer {
  state: MockState;
  /** Chromium flags that send every hostname to this server instead of the internet. */
  browserArgs: string[];
  close(): Promise<void>;
}

export async function startMockServer(state: MockState = defaultState()): Promise<MockServer> {
  const server: Server = createServer(selfSignedCert(), (req, res) => {
    const url = `https://${req.headers.host}${req.url}`;
    // Network down for this platform: no response at all, the connection drops.
    const platform = platformOfHost(String(req.headers.host || "").replace(/:\d+$/, ""));
    if (platform && state.down.has(platform)) { req.socket.destroy(); return; }
    const reply = respond(state, url);
    if (!reply) { res.writeHead(404, { "content-type": "text/plain" }).end("not mocked"); return; }
    if (req.headers["sec-fetch-dest"] === "document") state.visited.push(url);
    if (reply.location) { res.writeHead(reply.status || 302, { location: reply.location }).end(); return; }
    res.writeHead(reply.status || 200, {
      "content-type": reply.contentType || "text/html; charset=utf-8",
      "cache-control": "no-store",
    }).end(reply.body || "");
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    state,
    browserArgs: [
      `--host-resolver-rules=MAP * 127.0.0.1:${port}, EXCLUDE localhost, EXCLUDE 127.0.0.1`,
      "--ignore-certificate-errors",
      "--no-proxy-server",
    ],
    close: () => new Promise<void>(r => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

// GitHub → Settings → Applications. Three separate lists, three kinds of grant:
//
//   oauth                     /settings/applications          "Authorized OAuth Apps"
//   github-app-authorization  /settings/apps/authorizations   "Authorized GitHub Apps"
//   github-app-installation   /settings/installations         "Installed GitHub Apps"
//
// An app can legitimately appear in more than one list (authorizing a GitHub
// App and installing it are different grants), so rows are keyed by kind + name
// and never merged across lists.
//
// Self-contained page function — see the note at the top of detail.ts.

export type GithubOp = "list" | "find" | "revoke" | "confirm";
export type GithubKind = "oauth" | "github-app-authorization" | "github-app-installation";

export const GITHUB_KINDS: GithubKind[] = ["oauth", "github-app-authorization", "github-app-installation"];

export function githubPage(op: GithubOp, name?: string, kind?: GithubKind): any {
  const LISTS: Record<GithubKind, string> = {
    "oauth": "https://github.com/settings/applications",
    "github-app-authorization": "https://github.com/settings/apps/authorizations",
    "github-app-installation": "https://github.com/settings/installations",
  };
  const KINDS = Object.keys(LISTS) as GithubKind[];
  const LIST_NAMES: Record<GithubKind, string> = {
    "oauth": "Authorized OAuth Apps",
    "github-app-authorization": "Authorized GitHub Apps",
    "github-app-installation": "Installed GitHub Apps",
  };
  const SKIP = new Set([
    "revoke", "revoke access", "configure", "manage", "edit", "review request", "update",
    "install", "uninstall", "suspend", "report abuse", "next", "previous", "learn more",
  ]);
  const clean = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
  const okName = (n: string) => n.length >= 2 && n.length <= 80 && !SKIP.has(n.toLowerCase());

  const isReauthDoc = (doc: Document, url: string) =>
    /\/(?:sessions\/(?:sudo|verified-device)|sudo)(?:\/|$)/.test(new URL(url, "https://github.com").pathname) ||
    /confirm access|sudo mode|verify your identity/i.test(doc.querySelector('h1,h2')?.textContent || "");

  const isLoginDoc = (doc: Document, url: string) =>
    /\/(login|session|sessions)(\/|\?|$)/.test(new URL(url, "https://github.com").pathname + "?") ||
    !!doc.querySelector("input[name='login'], input[name='password'], .auth-form");

  type Row = {
    name: string; iconUrl: string | null; href: string; kind: GithubKind;
    lastUsedRaw: string | null; scopes?: string[]; authorizedDate?: string | null;
  };

  // Parse one list document into rows. The app name is derived the same way
  // for listing and for revoking, so a row always maps to exactly one app.
  //
  // Markup (2026): OAuth apps and GitHub App authorizations are
  // div.js-revoke-item rows holding a.developer-app-name; installations are
  // div.Box-row rows whose only link reads "Configure" and whose name is a
  // plain span.text-bold.
  const rowsFrom = (doc: Document, k: GithubKind): Row[] => {
    const sel = k === "github-app-installation"
      ? "a[href*='/settings/installations/']"
      : "a[href*='/settings/connections/applications/'], a[href*='/oauth/applications/']";
    // Anchored: skips ".../permissions/update" ("Review request") links and
    // the page-level ".../revoke_all" action.
    const want = k === "github-app-installation"
      ? /^\/settings\/installations\/\d+\/?$/
      : /^\/(settings\/connections|oauth)\/applications\/(?!revoke_all)[^/?#]+\/?$/;
    const out: Row[] = [];
    const seenHref = new Set<string>();
    for (const a of Array.from(doc.querySelectorAll(sel))) {
      const rawHref = a.getAttribute("href") || "";
      let path = "";
      try { path = new URL(rawHref, "https://github.com").pathname; } catch { continue; }
      if (!want.test(path)) continue;
      const href = "https://github.com" + path;
      if (seenHref.has(href)) continue;
      const row =
        (a.closest(".js-revoke-item, .Box-row, li, tr, [class*='ListItem']") as HTMLElement | null) ||
        (a.parentElement?.parentElement as HTMLElement | null) || (a as HTMLElement);
      const img = (row.querySelector("img") || a.querySelector("img")) as HTMLImageElement | null;
      // Candidates in order: GitHub's own name link, the link's text, a bold
      // element or heading in the row, the icon's alt text.
      const candidates = [
        clean(row.querySelector("a.developer-app-name")?.textContent),
        clean(a.querySelector("h1,h2,h3,h4,strong")?.textContent),
        clean((a.textContent || "").split("\n").map(s => s.trim()).filter(Boolean)[0]),
        ...Array.from(row.querySelectorAll("h1,h2,h3,h4,strong,.text-bold,[class*='text-bold'],[class*='Title']"))
          .map(e => clean(e.textContent)),
        clean(img?.getAttribute("alt")).replace(/^@/, ""),
      ];
      const nm = candidates.find(c => c && okName(c));
      if (!nm) continue;
      seenHref.add(href);
      const meta = clean(row.querySelector("p.text-small, .text-small")?.textContent) || clean(row.textContent);
      const used = meta.match(/(Last used[^·|]*?|Never used)(?=\s*(·|\||Owned by|$))/i);
      const src = img?.getAttribute("src");
      out.push({
        name: nm,
        iconUrl: src ? new URL(src, "https://github.com").href : null,
        href,
        kind: k,
        lastUsedRaw: used ? clean(used[1]) : null,
      });
    }
    return out;
  };

  // Fetch every page of one list (lists paginate with ?page=N).
  // `ready`: every page fetched was the list page itself (not a redirect to
  // somewhere else, not an empty shell), so "no rows" really means no apps.
  const fetchList = async (k: GithubKind): Promise<{ needsLogin: boolean; rows: Row[]; ok: boolean; ready: boolean; needsReauth?: boolean }> => {
    const rows: Row[] = [];
    const seen = new Set<string>();
    const pathOf = (u: string) => { try { return new URL(u, location.href).pathname.replace(/\/+$/, ""); } catch { return ""; } };
    let ready = true;
    for (let page = 1; page <= 20; page++) {
      const url = LISTS[k] + (page > 1 ? `?page=${page}` : "");
      let res: Response;
      try { res = await fetch(url, { credentials: "include" }); }
      catch { return { needsLogin: false, rows, ok: page > 1, ready: false }; }
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, "text/html");
      if (isReauthDoc(doc, res.url || url)) return { needsLogin: false, needsReauth: true, rows: [], ok: false, ready: false };
      if (isLoginDoc(doc, res.url || url)) return { needsLogin: true, rows: [], ok: false, ready: false };
      if (!res.ok) return { needsLogin: false, rows, ok: page > 1, ready: false };
      // Fetched settings pages include hidden error templates for overlays.
      // Inspect a copy without inert content; keep genuine page errors fatal.
      const readable = doc.body.cloneNode(true) as HTMLElement;
      readable.querySelectorAll('[hidden], [aria-hidden="true"], template, script, style').forEach(e => e.remove());
      if (
        pathOf(res.url || url) !== pathOf(LISTS[k]) || !doc.querySelector("h1, h2, h3") ||
        /something went wrong|try again|(couldn.t|could not|failed to|unable to) load/i.test(readable.textContent || "")
      ) ready = false;
      let added = 0;
      for (const r of rowsFrom(doc, k)) {
        if (seen.has(r.href)) continue;
        seen.add(r.href);
        rows.push(r);
        added++;
      }
      const hasNext = !!doc.querySelector("a[rel='next'], a.next_page");
      if (!added || !hasNext) break;
    }
    return { needsLogin: false, rows, ok: true, ready };
  };

  // What an app can do is only shown on its own page. Read it with a plain
  // same-origin GET (nothing is clicked or changed):
  //   OAuth app          div.listgroup-item per scope
  //   App authorization  <p>… can access your account … to:</p><ul><li>…
  //   Installation       ul > li.Box-row ("Read and write access to …"),
  //                      plus "Installed <relative-time datetime=…>"
  const fetchDetail = async (row: Row): Promise<void> => {
    try {
      const res = await fetch(row.href, { credentials: "include" });
      if (!res.ok) return;
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      if (isLoginDoc(doc, res.url || row.href)) return;
      const root = doc.querySelector("turbo-frame#settings-frame") || doc.querySelector("main") || doc.body;
      const scopes: string[] = [];
      const add = (t: string) => { if (t && t.length <= 200 && !scopes.includes(t)) scopes.push(t); };
      root.querySelectorAll(".listgroup-item").forEach(e => add(clean(e.textContent)));
      if (row.kind === "github-app-installation") {
        root.querySelectorAll("ul > li.Box-row").forEach(e => add(clean(e.textContent)));
        // Which repositories the installation reaches is a radio group
        // (install_target = all | selected | none); the chosen one carries `checked`.
        const target = root.querySelector("input[name='install_target'][checked]")?.getAttribute("value");
        if (target === "all") add("Access to all repositories");
        else if (target === "selected") add("Access to selected repositories only");
        else if (target === "none") add("No repository access");
      }
      for (const p of Array.from(root.querySelectorAll("p"))) {
        if (!/can access your account/i.test(p.textContent || "")) continue;
        const ul = p.nextElementSibling;
        if (ul && ul.tagName === "UL") ul.querySelectorAll(":scope > li").forEach(e => add(clean(e.textContent)));
      }
      if (scopes.length) row.scopes = scopes;
      const when = root.querySelector("relative-time[datetime]")?.getAttribute("datetime");
      const d = when ? new Date(when) : null;
      if (d && !isNaN(d.getTime())) {
        row.authorizedDate = d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
      }
    } catch { /* leave the row without details */ }
  };
  const fetchDetails = async (rows: Row[]): Promise<void> => {
    const queue = rows.slice(0, 150);
    const worker = async () => { for (let r = queue.shift(); r; r = queue.shift()) await fetchDetail(r); };
    await Promise.all([worker(), worker(), worker(), worker()]);
  };

  const pageIsLogin = () => isLoginDoc(document, window.location.href) || /sign in/i.test(document.title);

  if (op === "list") {
    return (async () => {
      if (isReauthDoc(document, location.href)) return { apps: [], needsLogin: false, ready: false, error: "GitHub requires account verification (reauthentication). Complete it in GitHub settings." };
      if (pageIsLogin()) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: true };
      const results = await Promise.all(KINDS.map(fetchList));
      if (results.some(r => r.needsLogin)) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: true };
      // GitHub puts some of these lists behind "Confirm access" (sudo mode) on
      // their own — in December 2026 "Authorized GitHub Apps" asks for it while
      // the other two load normally. Such a list is left out and named, and
      // the caller keeps what it stored from it; the lists that did load are
      // each complete, so they are still worth reporting.
      const unread = KINDS.filter((_, i) => results[i].needsReauth);
      if (unread.length === KINDS.length) return { apps: [], needsLogin: false, ready: false, error: "GitHub asks you to confirm access (sudo mode) before it shows your applications — that is not a new sign-in. Open GitHub's Applications settings, confirm, then sync again. Nothing was changed." };
      // Any other list that could not be read in full: report nothing rather
      // than a partial list that would look like apps had been removed.
      if (results.some(r => !r.needsReauth && (!r.ok || !r.ready))) return { apps: [], needsLogin: false, ready: false, error: "GitHub authorization lists are incomplete; no partial scan was saved" };
      const apps: Row[] = [];
      const seen = new Set<string>();
      for (const r of results) {
        for (const row of r.rows) {
          const key = row.kind + "\n" + row.name;
          if (seen.has(key)) continue;
          seen.add(key);
          apps.push(row);
        }
      }
      await fetchDetails(apps);
      const login = document.querySelector("meta[name='user-login']")?.getAttribute("content") || null;
      if (unread.length) {
        const names = unread.map(k => LIST_NAMES[k]).join(" and ");
        return {
          apps, accountEmail: login, pageTotal: null, needsLogin: false, unreadKinds: unread,
          notice: `${names} not read: GitHub asks you to confirm access first. Open that list on GitHub, confirm, then sync again.`,
          noticeUrl: LISTS[unread[0]],
        };
      }
      return { apps, accountEmail: login, pageTotal: null, needsLogin: false };
    })();
  }

  if (op === "find") {
    // Locate an app by EXACT name within one kind (or all kinds).
    return (async () => {
      // `rows` = how many apps the searched list(s) show, so the caller can
      // tell "not in the list" from "the list came back empty".
      if (pageIsLogin()) return { needsLogin: true, href: null, kind: null, rows: 0 };
      let total = 0;
      let ready = true;
      for (const k of (kind ? [kind] : KINDS)) {
        const r = await fetchList(k);
        if (r.needsLogin) return { needsLogin: true, href: null, kind: null, rows: 0 };
        if (r.needsReauth) return { needsLogin: false, href: null, kind: null, rows: 0, error: `GitHub asks you to confirm access before it shows ${LIST_NAMES[k]}. Open ${LISTS[k]}, confirm, then try again` };
        if (!r.ok) return { needsLogin: false, href: null, kind: null, rows: 0, error: "could not read " + LISTS[k] };
        total += r.rows.length;
        ready = ready && r.ready;
        const hit = r.rows.find(row => row.name === name);
        if (hit) return { needsLogin: false, href: hit.href, kind: k, rows: r.rows.length, ready: r.ready };
      }
      return { needsLogin: false, href: null, kind: null, rows: total, ready };
    })();
  }

  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const label = (el: Element) => clean(el.getAttribute("aria-label") || el.textContent);
  const openDialogs = () =>
    Array.from(document.querySelectorAll(
      "dialog[open], details[open] details-dialog, [role='dialog'], [role='alertdialog'], modal-dialog[open]",
    )).filter(visible);

  if (op === "revoke") {
    // Runs on the app's own detail page. Refuse to act on a page that does not
    // mention the app we were asked to revoke.
    if (pageIsLogin()) return { ok: false, needsLogin: true };
    const main = document.querySelector("turbo-frame#settings-frame") || document.querySelector("main") || document.body;
    // The page heading is exactly the app's name (or, if the heading markup
    // changes, the tab title is "Connection with <name>" / "… - <name>").
    // A page that merely mentions the name somewhere is not good enough.
    const headings = Array.from(main.querySelectorAll("h1, h2, h3")).map(h => clean(h.textContent));
    const title = clean(document.title);
    const titled = title === "Connection with " + name || title.split(/ [-·|] /).map(t => t.trim()).includes(name || "");
    if (name && !headings.includes(name) && !titled) return { ok: false, wrongPage: true };
    const want = kind === "github-app-installation" ? /^uninstall$/i : /^revoke( access)?$/i;
    const btn = Array.from(main.querySelectorAll("button, summary, [role='button'], a.btn, a.btn-danger, input[type='submit']"))
      .filter(b => !b.closest("dialog, details-dialog, [role='dialog'], [role='alertdialog']") || b.tagName === "SUMMARY")
      .find(b => want.test(label(b) || (b as HTMLInputElement).value || ""));
    if (!btn) return { ok: false };
    // "Uninstall" is a form submit guarded by data-confirm, i.e. a native
    // confirm() box that a script cannot click. The user already confirmed in
    // Revoke's own dialog, so answer yes for this one click only.
    const nativeConfirm = window.confirm;
    if (kind === "github-app-installation") window.confirm = () => true;
    try { (btn as HTMLElement).click(); }
    finally { setTimeout(() => { window.confirm = nativeConfirm; }, 1500); }
    return { ok: true, label: label(btn) || (btn as HTMLInputElement).value || "" };
  }

  if (op === "confirm") {
    // Only ever click a confirm control inside an open confirmation dialog.
    const dialogs = openDialogs();
    if (!dialogs.length) return { ok: false, needed: false };
    const want = /i understand|^(yes, )?(revoke|uninstall)( access| this (app|github app))?$|^ok$/i;
    for (const d of dialogs) {
      const btn = Array.from(d.querySelectorAll("button, [role='button'], input[type='submit']"))
        .find(b => visible(b) && want.test(label(b) || (b as HTMLInputElement).value || "") && !/cancel|close/i.test(label(b)));
      if (btn) { (btn as HTMLElement).click(); return { ok: true, needed: true }; }
    }
    return { ok: false, needed: true };
  }

  return null;
}

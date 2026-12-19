// Google Account → "Third-party apps & services" (myaccount.google.com/connections).
// Self-contained page function — see the note at the top of detail.ts.
//
// One dispatcher keeps the row/name logic identical for listing, revoking and
// verifying, so "the app the user picked" always means the same row.

export type GoogleOp = "list" | "hrefs" | "open" | "deleteAll" | "confirm" | "state" | "seeDetailsBox";

export function googlePage(op: GoogleOp, name?: string): any {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const isLogin = () => {
    const u = window.location.href;
    const t = document.title.toLowerCase();
    return (
      u.includes("accounts.google.com") || u.includes("/signin") || u.includes("ServiceLogin") ||
      t.includes("sign in") || t.includes("choose an account") ||
      !!document.querySelector('input[type="email"], [data-identifier]')
    );
  };
  // An app row is a <ul><li> with an icon; category/description rows have none.
  const rows = () => Array.from(document.querySelectorAll("ul li")).filter(li => li.querySelector("img, svg"));
  const validName = (n: string) => n.length >= 2 && n.length <= 60;
  // The row's text, when that is just the name. A row that links somewhere and
  // also carries a description or status under the name reads as one long
  // run-together string, so there the name is its first piece of visible text.
  const rowName = (li: Element) => {
    const whole = (li.textContent || "").trim().split("\n")[0].trim();
    if (validName(whole) || !li.querySelector("a[href]")) return whole;
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement?.closest("svg, style, script")) continue;
      const t = (n.textContent || "").trim().split("\n")[0].trim();
      if (t) return t;
    }
    return whole;
  };
  const namedRows = () => rows().filter(li => validName(rowName(li)));
  const rowHref = (li: Element) => {
    const a = li.querySelector("a[href*='connections/']") as HTMLAnchorElement | null;
    return a ? a.href : null; // absolute, so it keeps the /u/<N>/ account prefix
  };

  // The page itself has rendered — it is not a blank or half-loaded shell, is
  // not still loading (no visible progress indicator) and is not reporting an
  // error. Only then can "no apps listed" mean there are none.
  const ready = () =>
    document.readyState === "complete" && !isLogin() &&
    !!document.querySelector("h1, h2, h3, [role='heading']") &&
    !Array.from(document.querySelectorAll("[role='progressbar'], [aria-busy='true']")).some(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }) &&
    !/something went wrong|try again|(couldn.t|could not|failed to|unable to) load/i.test(document.body?.innerText || "");

  if (op === "list") {
    return (async () => {
      if (isLogin()) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: true };
      // The list is not virtualized — every row is in the DOM at once, so we
      // only wait for it to render (background tabs render slowly). Rows can
      // appear before their names do, so wait for rows that have a name.
      let n = 0;
      for (let i = 0; i < 40; i++) {
        n = namedRows().length;
        await sleep(500);
        if (n > 0 && namedRows().length === n) break;
      }
      const seen = new Set<string>();
      const apps: Array<{ name: string; iconUrl: string | null; href: string | null }> = [];
      for (const li of namedRows()) {
        const nm = rowName(li);
        if (seen.has(nm)) continue;
        seen.add(nm);
        const img = li.querySelector("img") as HTMLImageElement | null;
        apps.push({ name: nm, iconUrl: img?.src || null, href: rowHref(li) });
      }
      const m = (document.body.innerText || "").match(/(\d+)\s+apps?\b/i);
      const result = { apps, accountEmail: null, pageTotal: m ? Number(m[1]) : null, needsLogin: isLogin() };
      if (apps.length > 0 || result.needsLogin) return result;

      // Nothing was read. That only means "no linked apps" when the page has
      // finished rendering and shows nothing that looks like an app row.
      // Otherwise say the page could not be read, and record its shape (the
      // title, counts and tag names; none of the page's text) so the debug
      // log shows why.
      const all = rows();
      const links = document.querySelectorAll("a[href*='connections/']").length;
      const shape = {
        path: window.location.pathname,
        title: document.title.slice(0, 60),
        visibility: document.visibilityState,
        ready: ready(),
        iconRows: all.length,
        rowTextLengths: all.slice(0, 12).map(li => (li.textContent || "").trim().length),
        firstRowTags: all[0]
          ? Array.from(all[0].querySelectorAll("*")).slice(0, 16).map(e => e.tagName.toLowerCase()).join(" ")
          : null,
        listItems: document.querySelectorAll("li").length,
        roleListItems: document.querySelectorAll("[role='listitem']").length,
        connectionLinks: links,
        images: document.querySelectorAll("img").length,
        textLength: (document.body.innerText || "").length,
      };
      return { ...result, unreadable: all.length > 0 || links > 0 || !shape.ready, shape };
    })();
  }

  if (op === "hrefs") {
    const m: Record<string, string> = {};
    for (const li of rows()) {
      const nm = rowName(li);
      const href = rowHref(li);
      if (nm && href && !m[nm]) m[nm] = href;
    }
    return m;
  }

  if (op === "state") {
    return { needsLogin: isLogin(), rows: rows().length, present: rows().some(li => rowName(li) === name), ready: ready() };
  }

  if (op === "open") {
    for (const li of rows()) {
      if (rowName(li) !== name) continue; // exact match only
      ((li.querySelector("a, [role='button'], [tabindex]") as HTMLElement) || (li as HTMLElement)).click();
      return true;
    }
    return false;
  }

  if (op === "deleteAll") {
    const el = Array.from(document.querySelectorAll("*")).find(
      e => e.children.length <= 3 && /^delete all$/i.test((e.textContent || "").trim()),
    );
    if (!el) return false;
    ((el.closest("[role='button'], button, a, li, [jsaction]") as HTMLElement) || (el as HTMLElement)).click();
    return true;
  }

  if (op === "confirm") {
    // Only ever click inside a confirmation dialog — never fall back to the page.
    const dialogs = Array.from(document.querySelectorAll("[role='dialog'], [role='alertdialog']"));
    const visible = dialogs.filter(d => (d as HTMLElement).offsetParent !== null);
    const scope = visible[visible.length - 1] || dialogs[dialogs.length - 1];
    if (!scope) return false;
    const btn = Array.from(scope.querySelectorAll("button, [role='button']")).find(
      b => /^(confirm|delete|remove|delete all)$/i.test((b.textContent || "").trim()),
    );
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  }

  if (op === "seeDetailsBox") {
    const leaf = Array.from(document.querySelectorAll("*")).find(
      e => e.children.length === 0 && /^see details$/i.test((e.textContent || "").trim()),
    );
    if (!leaf) return null;
    let n: Element | null = leaf;
    for (let i = 0; i < 6 && n; i++) {
      if ((n as HTMLElement).getAttribute("role") || getComputedStyle(n as HTMLElement).cursor === "pointer") break;
      n = n.parentElement;
    }
    const r = (n || leaf).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }

  return null;
}

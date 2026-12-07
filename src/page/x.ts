// X → Settings → Connected apps (x.com/settings/connected_apps).
// Each app links to a detail page and/or has an inline "Revoke access" control.
// Self-contained page function — see the note at the top of detail.ts.

export type XOp = "list" | "state" | "revoke" | "revokeOnPage" | "confirm";

export function xPage(op: XOp, name?: string): any {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const u = window.location.href;
  const loggedIn = () =>
    !!document.querySelector('[data-testid="SideNav_NewTweet_Button"], [data-testid="SideNav_AccountSwitcher_Button"]');
  const isLogin = () =>
    u.includes("/i/flow/login") || u.includes("/i/jf/onboarding") ||
    u.includes("mode=login") || u.includes("redirect_after_login") ||
    (!loggedIn() && (
      !!document.querySelector('input[autocomplete="username"], input[name="text"]') ||
      /email or username/i.test(document.body.innerText || "")
    ));
  const skip = new Set(["revoke", "revoke access", "connected apps", "settings", "see more"]);
  const okName = (n: string | undefined | null): n is string =>
    !!n && n.length >= 2 && n.length <= 80 && !skip.has(n.toLowerCase());

  // Rendered text, one line per block. textContent has no line breaks between
  // sibling blocks ("NameRevoke access"), which would hide where a name ends.
  const text = (el: Element) => (el as HTMLElement).innerText || el.textContent || "";

  // Rows that link to an app's detail page.
  const anchorRows = () => {
    const out: Array<{ name: string; iconUrl: string | null; href: string }> = [];
    for (const a of Array.from(document.querySelectorAll('a[href*="/settings/connected_apps/"]'))) {
      const href = a.getAttribute("href") || "";
      if (!/\/connected_apps\/[^/?#]+/.test(href)) continue;
      const lines = text(a).split("\n").map(s => s.trim()).filter(Boolean);
      const nm = lines.find(l => l.length >= 2 && l.length <= 80 && !/revoke|permission/i.test(l));
      if (!okName(nm)) continue;
      out.push({
        name: nm.trim(),
        iconUrl: (a.querySelector("img") as HTMLImageElement | null)?.src || null,
        href: href.startsWith("http") ? href : `https://x.com${href}`,
      });
    }
    return out;
  };
  // Rows that carry their own "Revoke" button. The name is derived the same
  // way for listing and for revoking, so a button always maps to one app.
  const buttonRows = () => {
    const out: Array<{ name: string; iconUrl: string | null; btn: HTMLElement }> = [];
    for (const btn of Array.from(document.querySelectorAll("button, [role='button']"))) {
      const label = (btn.getAttribute("aria-label") || btn.textContent || "").trim();
      if (!/revoke/i.test(label)) continue;
      // A confirmation sheet's own "Revoke" button is not an app row.
      if (btn.closest("[data-testid='confirmationSheetDialog'], [role='alertdialog'], [role='dialog'], [aria-modal='true']")) continue;
      let row: HTMLElement | null = btn.parentElement;
      for (let i = 0; i < 8 && row; i++) {
        const t = text(row);
        if (t.length > 400) { row = row.parentElement; continue; }
        const lines = t.split("\n").map(s => s.trim()).filter(s => s.length >= 2 && s.length <= 80);
        const nm = lines.find(l => !/revoke|permission|access to your/i.test(l));
        if (nm) {
          if (okName(nm)) {
            out.push({ name: nm.trim(), iconUrl: (row.querySelector("img") as HTMLImageElement | null)?.src || null, btn: btn as HTMLElement });
          }
          break;
        }
        row = row.parentElement;
      }
    }
    return out;
  };

  if (op === "list") {
    return (async () => {
      if (isLogin()) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: true };
      for (let i = 0; i < 12; i++) {
        window.scrollTo(0, document.body.scrollHeight);
        await sleep(500);
      }
      const seen = new Set<string>();
      const apps: Array<{ name: string; iconUrl: string | null; href: string | null }> = [];
      for (const r of anchorRows()) {
        if (seen.has(r.name)) continue;
        seen.add(r.name);
        apps.push({ name: r.name, iconUrl: r.iconUrl, href: r.href });
      }
      for (const r of buttonRows()) {
        if (seen.has(r.name)) continue;
        seen.add(r.name);
        apps.push({ name: r.name, iconUrl: r.iconUrl, href: null });
      }
      return { apps, accountEmail: null, pageTotal: null, needsLogin: isLogin() };
    })();
  }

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

  if (op === "state") {
    const present = anchorRows().some(r => r.name === name) || buttonRows().some(r => r.name === name);
    return { needsLogin: isLogin(), rows: anchorRows().length + buttonRows().length, present, ready: ready() };
  }

  if (op === "revoke") {
    // Exact name match only: "Git" must never hit the "GitHub Desktop" row.
    const b = buttonRows().find(r => r.name === name);
    if (b) {
      b.btn.scrollIntoView({ block: "center" });
      b.btn.click();
      return { clicked: true };
    }
    const a = anchorRows().find(r => r.name === name);
    if (a) return { href: a.href };
    return { notFound: true };
  }

  if (op === "revokeOnPage") {
    // Only valid on a single app's detail page.
    if (!/\/connected_apps\/[^/?#]+/.test(window.location.pathname)) return false;
    const btn = Array.from(document.querySelectorAll("button, [role='button']")).find(b => {
      const t = (b.getAttribute("aria-label") || b.textContent || "").trim();
      return /revoke\s+(app\s+)?permissions?/i.test(t) || /^revoke access$/i.test(t);
    });
    if (!btn) return false;
    (btn as HTMLElement).scrollIntoView({ block: "center" });
    (btn as HTMLElement).click();
    return true;
  }

  if (op === "confirm") {
    // Only click inside X's confirmation sheet / a modal dialog. Searching the
    // whole page would hit another app's "Revoke access" button.
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const direct = document.querySelector('[data-testid="confirmationSheetConfirm"]') as HTMLElement | null;
    if (direct && shown(direct)) { direct.click(); return true; }
    const dialogs = Array.from(document.querySelectorAll(
      "[data-testid='confirmationSheetDialog'], [role='alertdialog'], [role='dialog'], [aria-modal='true']",
    ));
    const dlg = dialogs.filter(shown).pop();
    if (!dlg) return false;
    // Never a button that belongs to an app's row in the list.
    const rowButtons = new Set<Element>(buttonRows().map(r => r.btn));
    const btn = Array.from(dlg.querySelectorAll("button, [role='button']")).find(b =>
      !rowButtons.has(b) &&
      /^(revoke|yes|confirm)/i.test((b.getAttribute("aria-label") || b.textContent || "").trim()),
    );
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  }

  return null;
}

// Microsoft personal accounts: account.live.com/consent/Manage (NOT the Entra
// myapps portal, which is for work/school accounts). Each app is an
// <a class="consentManageServiceLink"> wrapping a .consentManageAppName.
// Self-contained page function — see the note at the top of detail.ts.

export type MicrosoftOp = "list" | "count" | "href" | "hrefs" | "remove" | "confirm";

export function microsoftPage(op: MicrosoftOp, name?: string): any {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const SEL = "a.consentManageServiceLink";
  const links = () => Array.from(document.querySelectorAll(SEL)) as HTMLAnchorElement[];
  const linkName = (a: Element) =>
    (a.querySelector(".consentManageAppName")?.textContent || a.textContent || "").trim().split("\n")[0].trim();
  const isLogin = () =>
    window.location.href.includes("login.live.com") ||
    window.location.href.includes("login.microsoftonline.com") ||
    !!document.querySelector("input[name='loginfmt'], #i0116, #i0118");

  if (op === "list") {
    return (async () => {
      // The consent page does transient SSO redirect hops, so don't declare
      // needsLogin until rows fail to show up.
      let n = 0;
      for (let i = 0; i < 40; i++) {
        n = links().length;
        if (n > 0) break;
        await sleep(500);
      }
      if (n === 0) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: isLogin() };
      const seen = new Set<string>();
      const apps: Array<{ name: string; iconUrl: string | null; href: string | null }> = [];
      for (const a of links()) {
        const nm = linkName(a);
        if (!nm || nm.length < 2 || nm.length > 80 || seen.has(nm)) continue;
        seen.add(nm);
        const img = a.querySelector("img") as HTMLImageElement | null;
        apps.push({ name: nm, iconUrl: img?.src || null, href: a.href || null });
      }
      return { apps, accountEmail: null, pageTotal: null, needsLogin: false };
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

  if (op === "count") return { needsLogin: isLogin(), rows: links().length, ready: ready() };

  if (op === "href") {
    const link = links().find(a => linkName(a) === name); // exact match only
    return link ? link.href : null;
  }

  if (op === "hrefs") {
    const m: Record<string, string> = {};
    for (const a of links()) {
      const nm = linkName(a);
      if (nm && a.href && !m[nm]) m[nm] = a.href;
    }
    return m;
  }

  if (op === "remove") {
    const btn = Array.from(document.querySelectorAll("button, a, input[type='submit'], [role='button']")).find(
      b => /remove these permissions/i.test(((b as HTMLInputElement).value || b.textContent || "").trim()),
    );
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  }

  if (op === "confirm") {
    const dlg = document.querySelector("[role='dialog'], .simpleDialog, #dialogContainer");
    if (!dlg) return false; // no dialog → nothing to confirm; never click around the page
    const btn = Array.from(dlg.querySelectorAll("button, input[type='submit'], [role='button'], a")).find(
      b => /^(yes|remove|confirm|ok)$/i.test(((b as HTMLInputElement).value || b.textContent || "").trim()),
    );
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  }

  return null;
}

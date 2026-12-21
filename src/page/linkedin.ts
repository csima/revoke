// LinkedIn → Permitted services. Each service is an
// <li class="permitted-service__wrapper"> whose logo alt text is the app name.
// Self-contained page function — see the note at the top of detail.ts.

export type LinkedinOp = "list" | "state" | "remove";

export function linkedinPage(op: LinkedinOp, name?: string): any {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const SEL = "li.permitted-service__wrapper, [class*='permitted-service__wrapper']";
  const wrappers = () => Array.from(document.querySelectorAll(SEL));
  const wrapperName = (el: Element) => {
    const img = el.querySelector("img");
    const heading = el.querySelector("[class*='title'], [class*='name'], h3, h4, strong");
    return (img?.getAttribute("alt") || heading?.textContent || (el.textContent || "").split("\n")[0]).trim();
  };
  const isLogin = () => {
    const u = window.location.href;
    const t = document.title.toLowerCase();
    return (
      u.includes("/login") || u.includes("/checkpoint") || u.includes("/authwall") ||
      t.includes("sign in") || t.includes("join linkedin") ||
      !!document.querySelector("#username, input[name='session_key'], .login__form")
    );
  };

  // The page itself has rendered — it is not a blank or half-loaded shell, is
  // not still loading (no visible progress indicator) and is not reporting an
  // error. Only then can "no apps listed" mean there are none.
  const ready = () =>
    document.readyState === "complete" && !isLogin() &&
    Array.from(document.querySelectorAll("h1, h2, h3, [role='heading']")).some(el => el.textContent?.trim() === "Permitted services") &&
    (wrappers().length > 0 || /You have not granted access to any services\./.test(document.body?.innerText || "")) &&
    !Array.from(document.querySelectorAll("[role='progressbar'], [aria-busy='true']")).some(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }) &&
    !/something went wrong|try again|(couldn.t|could not|failed to|unable to) load/i.test(document.body?.innerText || "");

  if (op === "list") {
    return (async () => {
      if (isLogin()) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: true };
      // Wait for the list to render (the page redirects to /mypreferences/...).
      let n = 0;
      for (let i = 0; i < 30; i++) {
        n = wrappers().length;
        await sleep(500);
        if (ready() && wrappers().length === n) break;
      }
      if (!ready()) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: isLogin(), ready: false, error: "LinkedIn permitted services did not finish loading" };
      const seen = new Set<string>();
      const apps: Array<{ name: string; iconUrl: string | null; scopes: string[] }> = [];
      for (const el of wrappers()) {
        const nm = wrapperName(el);
        if (!nm || nm.length < 2 || nm.length > 80 || seen.has(nm)) continue;
        seen.add(nm);
        const img = el.querySelector("img") as HTMLImageElement | null;
        // The read-only disclosure may mount the permission list lazily.
        const toggles = Array.from(el.querySelectorAll<HTMLButtonElement>('button'))
          .filter(b => b.getAttribute('aria-label') === `Show more ${nm} permissions` && b.getClientRects().length > 0 && !b.disabled);
        if (toggles.length === 1) {
          toggles[0].click();
          for (let i = 0; i < 20 && !el.querySelector('li.permitted-service__list-item'); i++) await sleep(100);
        }
        const scopes = Array.from(el.querySelectorAll('li.permitted-service__list-item'))
          .map(e => (e.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
        apps.push({ name: nm, iconUrl: img?.src || null, scopes: [...new Set(scopes)] });
      }
      return { apps, accountEmail: null, pageTotal: wrappers().length, needsLogin: isLogin(), ready: ready() && apps.length === wrappers().length };
    })();
  }

  if (op === "state") {
    return { needsLogin: isLogin(), rows: wrappers().length, present: wrappers().some(w => wrapperName(w) === name), ambiguous: wrappers().filter(w => wrapperName(w) === name).length > 1, ready: ready() };
  }

  if (op === "remove") {
    const target = name || "";
    const isRemove = (b: Element) =>
      /^remove\b/i.test((b.getAttribute("aria-label") || "").trim()) || /^remove\b/i.test((b.textContent || "").trim());
    // 1) The remove control inside the one row whose name is exactly the app's.
    const row = wrappers().find(w => wrapperName(w) === target);
    let btn: Element | undefined = row
      ? Array.from(row.querySelectorAll("button, a, [role='button']")).find(isRemove)
      : undefined;
    // 2) Otherwise a control labelled exactly "Remove <app> service" — the name
    //    must be the whole middle of the label, never a substring of another
    //    app's name ("Zoom" must not match "Remove ZoomInfo service").
    if (!btn) {
      const want = `remove ${target} service`.toLowerCase().replace(/\s+/g, " ");
      btn = Array.from(document.querySelectorAll("button, a, [role='button']")).find(b => {
        const al = (b.getAttribute("aria-label") || "").toLowerCase().replace(/\s+/g, " ").trim();
        return al === want || al.startsWith(`${want} `);
      });
    }
    if (!btn) return false;
    (btn as HTMLElement).scrollIntoView({ block: "center" });
    (btn as HTMLElement).click();
    return true;
  }

  return null;
}

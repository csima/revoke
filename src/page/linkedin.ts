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

  if (op === "list") {
    return (async () => {
      if (isLogin()) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: true };
      // Wait for the list to render (the page redirects to /mypreferences/...).
      let n = 0;
      for (let i = 0; i < 30; i++) {
        n = wrappers().length;
        await sleep(500);
        if (n > 0 && wrappers().length === n) break;
      }
      const seen = new Set<string>();
      const apps: Array<{ name: string; iconUrl: string | null }> = [];
      for (const el of wrappers()) {
        const nm = wrapperName(el);
        if (!nm || nm.length < 2 || nm.length > 80 || seen.has(nm)) continue;
        seen.add(nm);
        const img = el.querySelector("img") as HTMLImageElement | null;
        apps.push({ name: nm, iconUrl: img?.src || null });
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
    return { needsLogin: isLogin(), rows: wrappers().length, present: wrappers().some(w => wrapperName(w) === name), ready: ready() };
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

// Facebook → Settings → Apps and Websites. The DOM is obfuscated, but every
// connected-app row uniquely contains "Added on <date>" (settings-nav rows do
// not). We climb from each app logo to the nearest ancestor carrying that text
// and take the name preceding it. Covers both Active and Expired apps.
// Self-contained page function — see the note at the top of detail.ts.
//
// The React UI ignores synthetic clicks, so the revoke ops only return viewport
// coordinates; the service worker delivers real mouse input via CDP.

export type FacebookOp = "list" | "state" | "listRemoveCoords" | "dialogRemoveCoords" | "detailRemoveCoords";

export function facebookPage(op: FacebookOp, name?: string): any {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const isLogin = () => {
    const u = window.location.href;
    const t = document.title.toLowerCase();
    return (
      u.includes("/login") || u.includes("/r.php") || u.includes("/checkpoint") ||
      t === "facebook" || t.includes("log in") || t.includes("log into facebook") ||
      !!document.querySelector("#email[name='email'], input[name='pass'], [data-testid='royal_login_button']")
    );
  };
  const ADDED = /added on/i;
  const rowOf = (start: Element, hops: number): HTMLElement | null => {
    let el: HTMLElement | null = start.parentElement;
    for (let i = 0; i < hops && el; i++) {
      if (ADDED.test(el.textContent || "")) break;
      el = el.parentElement;
    }
    return el && ADDED.test(el.textContent || "") ? el : null;
  };
  const rowName = (row: Element) => (row.textContent || "").split(ADDED)[0].trim();
  const appRows = (root: ParentNode = document): HTMLElement[] => {
    const out: HTMLElement[] = [];
    const seenEl = new Set<Element>();
    for (const img of Array.from(root.querySelectorAll("img"))) {
      const el = rowOf(img, 7);
      if (el && !seenEl.has(el)) { seenEl.add(el); out.push(el); }
    }
    return out;
  };
  const center = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  };
  const isRemove = (b: Element) =>
    /^remove$/i.test((b.getAttribute("aria-label") || "").trim()) || /^remove$/i.test((b.textContent || "").trim());

  if (op === "list") {
    return (async () => {
      if (isLogin()) return { apps: [], accountEmail: null, pageTotal: null, needsLogin: true };
      // Scroll until the app-row count stabilizes (Active + Expired sections).
      let prev = -1, stable = 0;
      for (let i = 0; i < 40; i++) {
        window.scrollTo(0, document.body.scrollHeight);
        await sleep(500);
        const n = appRows().length;
        if (n === prev) { if (++stable >= 3) break; } else stable = 0;
        prev = n;
      }
      const seen = new Set<string>();
      const apps: Array<{ name: string; iconUrl: string | null }> = [];
      for (const row of appRows()) {
        const nm = rowName(row);
        if (!nm || nm.length < 2 || nm.length > 80 || seen.has(nm)) continue;
        seen.add(nm);
        const img = row.querySelector("img") as HTMLImageElement | null;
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
    const rows = appRows();
    return { needsLogin: isLogin(), rows: rows.length, present: rows.some(r => rowName(r) === name), ready: ready() };
  }

  if (op === "listRemoveCoords") {
    return (async () => {
      const btns = Array.from(document.querySelectorAll("[role='button'], button, a[role='link']")).filter(isRemove);
      for (const btn of btns) {
        // The row this button belongs to: its nearest ancestor that is, or
        // contains, exactly one app row — and that row's name must equal the
        // app's name. A substring test here could remove a different app.
        let el: HTMLElement | null = btn as HTMLElement;
        for (let i = 0; i < 10 && el; i++) {
          const t = el.textContent || "";
          if (ADDED.test(t)) {
            if (t.length >= 300) break;
            const inner = appRows(el).filter(r => el!.contains(r));
            const names = inner.length ? inner.map(rowName) : [rowName(el)];
            if (names.length === 1 && names[0] === name) {
              (btn as HTMLElement).scrollIntoView({ block: "center" });
              await sleep(400);
              return center(btn as HTMLElement);
            }
            break; // this button belongs to some other row
          }
          el = el.parentElement;
        }
      }
      return null;
    })();
  }

  if (op === "dialogRemoveCoords") {
    return (async () => {
      // Scope to the innermost confirm modal (smallest dialog with the confirm
      // copy), then pick the RIGHTMOST "Remove" — the blue primary button. The
      // first/left "Remove" sits next to Cancel and picking it closes the modal
      // without removing anything.
      const dialogs = Array.from(document.querySelectorAll("[role='dialog'], [role='alertdialog']")).filter(d => {
        const t = d.textContent || "";
        return /connections between facebook/i.test(t) || (/(no longer|are you sure|will no longer)/i.test(t) && t.includes(name || ""));
      });
      if (!dialogs.length) return null;
      dialogs.sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return ra.width * ra.height - rb.width * rb.height; });
      const modal = dialogs[0];
      const removes = Array.from(modal.querySelectorAll("[role='button'], button")).filter(
        b => /^remove$/i.test(((b.getAttribute("aria-label") || "") || (b.textContent || "")).trim()),
      );
      if (!removes.length) return null;
      removes.sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left);
      const btn = removes[0] as HTMLElement;
      btn.scrollIntoView({ block: "center" });
      await sleep(300);
      return center(btn);
    })();
  }

  if (op === "detailRemoveCoords") {
    return (async () => {
      // Only valid on the app-detail page; the topmost "Remove" is the app-level one.
      if (!location.href.includes("app_details") && !location.href.includes("app_id=")) return null;
      window.scrollTo(0, 0);
      await sleep(500);
      const btns = Array.from(document.querySelectorAll("[role='button'], button, a[role='link']")).filter(isRemove);
      if (!btns.length) return null;
      btns.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      const btn = btns[0] as HTMLElement;
      btn.scrollIntoView({ block: "center" });
      await sleep(300);
      return center(btn);
    })();
  }

  return null;
}

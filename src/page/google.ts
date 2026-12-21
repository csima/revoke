// Self-contained dispatcher injected into Google's account settings page.
export type GoogleOp = "list" | "hrefs" | "open" | "deleteAll" | "confirm" | "state" | "seeDetailsBox";

export function googlePage(op: GoogleOp, name?: string, targetHref?: string): any {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const text = (e: Element) => ((e as HTMLElement).innerText || e.textContent || "").trim();
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility === "visible" && s.display !== "none" && !e.closest('[aria-hidden="true"]');
  };
  const isLogin = () => location.hostname === "accounts.google.com" || /\/signin|ServiceLogin/.test(location.href) || !!document.querySelector('input[type="email"], input[type="password"]');
  const listRoute = () => /^\/(?:u\/\d+\/)?(?:connections|linkedapps)\/?$/.test(location.pathname);
  const rows = () => {
    const found = new Map<string, { name: string; href: string; iconUrl: string | null; el: HTMLAnchorElement }>();
    for (const el of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="linkedapps/overview/"], a[href*="connections/"]'))) {
      const u = new URL(el.href);
      if (u.origin !== location.origin || !/^\/(?:u\/\d+\/)?(?:linkedapps\/overview|connections)\/[^/]+/.test(u.pathname)) continue;
      const nm = text(el).split('\n')[0].trim();
      if (!nm || nm.length > 120) continue;
      found.set(u.href, { name: nm, href: u.href, iconUrl: el.querySelector('img')?.src || null, el });
    }
    return [...found.values()];
  };
  const ready = () => listRoute() && !isLogin() &&
    Array.from(document.querySelectorAll('h1,[role="heading"]')).some(e => /^(linked apps|your connections to third-party apps.*|third-party apps.*)$/i.test(text(e))) &&
    !Array.from(document.querySelectorAll('[role="progressbar"],[aria-busy="true"]')).some(shown) &&
    !/something went wrong|could not load|unable to load/i.test(document.body.innerText) &&
    !Array.from(document.querySelectorAll<HTMLInputElement>('input')).some(e => /search/i.test(e.getAttribute('aria-label') || e.placeholder) && e.value.trim()) &&
    !document.querySelector('[aria-pressed="true"]');
  const empty = () => /no (?:linked apps|connections|third-party apps)|haven.t (?:linked|connected) any/i.test(document.body.innerText);
  const collect = async () => {
    let previous = '', stable = 0;
    for (let i = 0; i < 40; i++) {
      if (isLogin()) return { apps: [], needsLogin: true, ready: false };
      const items = rows(), signature = JSON.stringify(items.map(r => [r.href, r.name]));
      stable = signature === previous ? stable + 1 : 0;
      previous = signature;
      if (ready() && (items.length > 0 || empty()) && stable >= 3) return {
        // Google regenerates opaque href tokens on reload. Keep duplicates
        // visible, but never treat an ordinal as revocation identity.
        apps: items.map(({ el: _el, ...r }, i) => ({ ...r, externalId: items.filter(a => a.name === r.name).length > 1 ? `ambiguous:${items.slice(0, i).filter(a => a.name === r.name).length}` : undefined })),
        needsLogin: false, ready: true, pageTotal: items.length,
      };
      await sleep(400);
    }
    return { apps: [], needsLogin: isLogin(), ready: false, error: 'Google linked-app list is incomplete, filtered, or not ready' };
  };
  const matches = () => rows().filter(r => r.name === name);
  if (op === 'list') return collect();
  if (op === 'state') return collect().then(r => ({ needsLogin: r.needsLogin, ready: r.ready, rows: r.ready ? r.apps.length : 0, present: r.ready && matches().length > 0, ambiguous: matches().length > 1, targetHref: matches().length === 1 ? matches()[0].href : undefined }));
  if (op === 'hrefs') return collect().then(r => {
    const out: Record<string, string> = {};
    if (!r.ready) return out;
    for (const item of rows()) {
      out[item.href] = item.href;
      if (rows().filter(a => a.name === item.name).length === 1) out[item.name] = item.href;
    }
    return out;
  });
  if (op === 'open') {
    const m = matches();
    if (!ready() || m.length !== 1 || m[0].href !== targetHref) return false;
    m[0].el.click(); return true;
  }
  if (op === 'deleteAll') {
    if (isLogin() || !targetHref || location.href !== targetHref || !Array.from(document.querySelectorAll('h1,[role="heading"]')).some(e => text(e) === name)) return false;
    const bs = Array.from(document.querySelectorAll<HTMLElement>('button,[role="button"]')).filter(e => shown(e) && /^delete all(?:\s|$)/i.test(text(e)));
    if (bs.length !== 1) return false;
    bs[0].click(); return true;
  }
  if (op === 'confirm') {
    const ds = Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"]')).filter(e => shown(e) && !!name && text(e).includes(name));
    if (ds.length !== 1) return false;
    const bs = Array.from(ds[0].querySelectorAll<HTMLElement>('button,[role="button"]')).filter(e => shown(e) && /^(confirm|delete|remove|delete all)$/i.test(text(e)));
    if (bs.length !== 1) return false;
    bs[0].click(); return true;
  }
  if (op === 'seeDetailsBox') {
    const e = Array.from(document.querySelectorAll<HTMLElement>('a,button,[role="button"]')).find(e => shown(e) && /^see details$/i.test(text(e)));
    if (!e) return null;
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }
  return null;
}

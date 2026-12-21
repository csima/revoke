// Self-contained Facebook Apps and Websites dispatcher. All coordinates are
// checked against the actual hit target; hidden duplicate controls never count.
export type FacebookOp = "list" | "state" | "moreCoords" | "pagination" | "scrollMore" | "listRemoveCoords" | "dialogRemoveCoords" | "detailRemoveCoords" | "notificationCoords";

export function facebookPage(op: FacebookOp, name?: string, targetHref?: string): any {
  const text = (e: Element) => ((e as HTMLElement).innerText || e.textContent || '').trim();
  const label = (e: Element) => (e.getAttribute('aria-label') ||
    (e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ').trim() ||
    Array.from((e as HTMLInputElement).labels || []).map(l => text(l)).join(' ').trim() || text(e)).trim();
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.display !== 'none' && !e.closest('[aria-hidden="true"]');
  };
  const isLogin = () => /\/login|\/checkpoint|\/reauth/.test(location.pathname) || !!document.querySelector('#email[name="email"],input[name="pass"]');
  const listRoute = () => /^\/settings\/?$/.test(location.pathname) && new URL(location.href).searchParams.get('tab') === 'applications';
  type Row = { name: string; href: string; iconUrl: string | null; row: HTMLElement };
  let rowCache: Row[] | undefined;
  // Each injected operation observes one synchronous document state. Avoid
  // repeatedly walking hundreds of rows for its readiness/identity checks.
  const rows = (): Row[] => {
    if (rowCache) return rowCache;
    const out: Row[] = [];
    const seen = new Set<string>();
    for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/settings/applications/app_details/"]'))) {
      if (seen.has(a.href)) continue;
      let row: HTMLElement | null = a.parentElement;
      for (let i = 0; i < 8 && row; i++, row = row.parentElement) {
        // Row identity is structural text; innerText forces layout for every
        // loaded grant and makes large paginated accounts prohibitively slow.
        const t = (row.textContent || '').trim();
        if (!/added on/i.test(t)) continue;
        if (row.querySelectorAll('a[href*="/settings/applications/app_details/"]').length !== 1) break;
        const nm = t.split(/added on/i)[0].trim();
        if (nm && nm.length <= 120) { out.push({ name: nm, href: a.href, iconUrl: row.querySelector('img')?.src || null, row }); seen.add(a.href); }
        break;
      }
    }
    return rowCache = out;
  };
  const more = () => Array.from(document.querySelectorAll<HTMLElement>('button,[role="button"]')).filter(e => shown(e) && /^see more(?: apps and websites)?$/i.test(label(e)));
  const ready = () => listRoute() && !isLogin() && /Apps and websites/i.test(document.body.innerText) &&
    !more().length && !Array.from(document.querySelectorAll('button,[role="button"]')).some(e => shown(e) && /^loading/i.test(label(e))) && !Array.from(document.querySelectorAll('[role="progressbar"],[aria-busy="true"]')).some(shown) &&
    !/something went wrong|could not load|unable to load/i.test(document.body.innerText) &&
    (rows().length > 0 || /(?:no|haven.t.*any) apps (?:and|or) websites/i.test(document.body.innerText)) && rows().length === rawRowCount();
  const rawRowCount = () => new Set(Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/settings/applications/app_details/"]')).map(a => a.href)).size;
  const match = () => name ? rows().filter(r => r.name === name && (!targetHref || r.href === targetHref)) : [];
  const center = (el: HTMLElement, scroll = true) => {
    if (scroll) el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!shown(el) || !hit || !(el === hit || el.contains(hit)) || el.getAttribute('aria-disabled') === 'true') return null;
    return { x, y };
  };
  if (op === 'pagination' || op === 'scrollMore') {
    const ms = more();
    const loading = Array.from(document.querySelectorAll('button,[role="button"]')).some(e => shown(e) && /^loading/i.test(label(e))) ||
      Array.from(document.querySelectorAll('[role="progressbar"],[aria-busy="true"]')).some(shown);
    const hydrated = document.readyState === 'complete' && listRoute() && !isLogin() && /Apps and websites/i.test(document.body.innerText) &&
      !/something went wrong|could not load|unable to load/i.test(document.body.innerText) && rows().length === rawRowCount();
    const button = hydrated && !loading && ms.length === 1 ? ms[0] : null;
    if (op === 'scrollMore' && button) button.scrollIntoView({ block: 'center', behavior: 'instant' });
    return { needsLogin: isLogin(), hydrated, loading, visible: document.visibilityState === 'visible', moreCount: ms.length, loadedRows: rawRowCount(), parsedRows: rows().length, ready: ready(),
      point: button ? center(button, false) : null };
  }
  if (op === 'moreCoords') {
    const ms = more(); return listRoute() && ms.length === 1 ? center(ms[0]) : null;
  }
  if (op === 'list') return {
    apps: ready() ? rows().map(({ row: _row, ...r }) => ({ ...r, externalId: new URL(r.href).searchParams.get('app_id') })) : [],
    needsLogin: isLogin(), ready: ready(), pageTotal: ready() ? rawRowCount() : null,
    error: ready() || isLogin() ? undefined : 'Facebook list is incomplete or not ready; expand every page before scanning',
  };
  if (op === 'state') return { needsLogin: isLogin(), ready: ready(), loadedRows: rawRowCount(), rows: ready() ? rows().length : 0, present: match().length > 0, ambiguous: match().length > 1 };
  if (op === 'listRemoveCoords') {
    const m = match(); if (!ready() || m.length !== 1) return null;
    const bs = Array.from(m[0].row.querySelectorAll<HTMLElement>('button,[role="button"]')).filter(b => shown(b) && /^remove$/i.test(label(b)));
    return bs.length === 1 ? center(bs[0]) : null;
  }
  const modal = () => {
    const ds = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')).filter(d => shown(d) && (label(d) === `Remove ${name}?` || Array.from(d.querySelectorAll('h1,h2,[role="heading"]')).some(h => text(h) === `Remove ${name}?`)));
    return ds.length === 1 ? ds[0] : null;
  };
  if (op === 'notificationCoords') {
    const d = modal(); if (!d) return null;
    const boxes = Array.from(d.querySelectorAll<HTMLElement>('[role="checkbox"],input[type="checkbox"]')).filter(e => shown(e) && (e.getAttribute('aria-checked') === 'true' || (e as HTMLInputElement).checked));
    // Opt out of provider notifications. Never opt into deleting posts/data.
    const b = boxes.find(e => /allow facebook to notify/i.test(label(e)));
    return b ? center(b) : null;
  }
  if (op === 'dialogRemoveCoords') {
    const d = modal(); if (!d || !/connections between Facebook and/i.test(text(d))) return null;
    if (Array.from(d.querySelectorAll('[role="checkbox"],input[type="checkbox"]')).some(e => e.getAttribute('aria-checked') === 'true' || (e as HTMLInputElement).checked)) return null;
    const bs = Array.from(d.querySelectorAll<HTMLElement>('button,[role="button"]')).filter(e => shown(e) && /^remove$/i.test(label(e)));
    return bs.length === 1 ? center(bs[0]) : null;
  }
  if (op === 'detailRemoveCoords') {
    if (!targetHref || location.href !== targetHref) return null;
    const bs = Array.from(document.querySelectorAll<HTMLElement>('button,[role="button"]')).filter(e => shown(e) && label(e) === `Remove ${name} from your Apps and Websites`);
    return bs.length === 1 ? center(bs[0]) : null;
  }
  return null;
}

// Discord → User Settings → Authorized Apps. Each app row has a "Deauthorize"
// button. Self-contained page function — see the note at the top of detail.ts.

export type DiscordOp = "list" | "state" | "deauthorize" | "confirm";

export function discordPage(op: DiscordOp, name?: string): any {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const u = window.location.href;
  const loginWall = () =>
    u.includes("/login") || u.includes("/register") ||
    /welcome back/i.test(document.body.innerText || "") ||
    !!document.querySelector('input[name="email"], input[type="email"]');
  const loggedIn = () => (u.includes("/channels/") || u.includes("/app")) && !u.includes("/login");
  const isLogin = () => loginWall() && !loggedIn();

  const skip = new Set(["deauthorize", "authorized apps", "user settings", "my account", "log out"]);
  const nameFromRow = (root: HTMLElement): string | null => {
    const img = root.querySelector("img[alt]") as HTMLImageElement | null;
    if (img?.alt && img.alt.length >= 2 && img.alt.length <= 80) return img.alt.trim();
    for (const sel of ["h1", "h2", "h3", "h4", "strong"]) {
      const el = root.querySelector(sel);
      const t = (el?.textContent || "").trim().split("\n")[0].trim();
      if (t && t.length >= 2 && t.length <= 80 && !skip.has(t.toLowerCase())) return t;
    }
    const lines = (root.textContent || "").split("\n").map(s => s.trim()).filter(Boolean);
    return lines.find(l =>
      l.length >= 2 && l.length <= 80 &&
      !/deauthorize|authorized|permission|added on/i.test(l),
    ) || null;
  };
  const isDeauthBtn = (b: Element) => /^deauthorize$/i.test((b.textContent || "").trim());
  const DIALOGS = "[role='dialog'], [role='alertdialog'], [aria-modal='true']";
  // A confirmation modal is a dialog that offers a way to back out. (Discord's
  // settings view may itself be a dialog, so "inside a dialog" is not enough.)
  const inConfirmModal = (el: Element) => {
    const d = el.closest(DIALOGS);
    return !!d && Array.from(d.querySelectorAll("button, [role='button']")).some(b =>
      /^(cancel|nevermind|never mind|go back|no)$/i.test((b.textContent || "").trim()));
  };
  // One entry per "Deauthorize" button in the list (not in a confirm modal),
  // named by its row. Listing and revoking share this, so a button always maps
  // to exactly one app name.
  const rows = () => {
    const out: Array<{ name: string; iconUrl: string | null; btn: HTMLElement }> = [];
    for (const btn of Array.from(document.querySelectorAll("button, [role='button']"))) {
      if (!isDeauthBtn(btn) || inConfirmModal(btn)) continue;
      let row: HTMLElement | null = btn.parentElement;
      for (let i = 0; i < 10 && row; i++) {
        const nm = nameFromRow(row);
        if (nm) {
          const n = nm.trim();
          if (n.length >= 2 && n.length <= 80 && !skip.has(n.toLowerCase())) {
            out.push({ name: n, iconUrl: (row.querySelector("img") as HTMLImageElement | null)?.src || null, btn: btn as HTMLElement });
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
      const apps: Array<{ name: string; iconUrl: string | null; href: string }> = [];
      for (const r of rows()) {
        if (seen.has(r.name)) continue;
        seen.add(r.name);
        apps.push({ name: r.name, iconUrl: r.iconUrl, href: "https://discord.com/channels/@me/settings/authorized-apps" });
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
    const all = rows();
    return { needsLogin: isLogin(), rows: all.length, present: all.some(r => r.name === name), ready: ready() };
  }

  if (op === "deauthorize") {
    const all = rows();
    const r = all.find(x => x.name === name); // exact match only
    if (!r) return false;
    // Mark every button that belongs to the app list before clicking, so the
    // confirm step can tell a confirmation button from another app's row.
    for (const x of all) x.btn.setAttribute("data-revoke-listed", "1");
    r.btn.scrollIntoView({ block: "center" });
    r.btn.click();
    return true;
  }

  if (op === "confirm") {
    // Click "Deauthorize" only when it is the single such button inside a
    // dialog AND it did not exist in the app list before we clicked. A button
    // that was already listed belongs to some app's row — clicking it would
    // deauthorize that app instead.
    const isConfirmBtn = (b: Element) => /^(yes,?\s*)?deauthorize$/i.test((b.textContent || "").trim());
    const listRows = new Map(rows().map(x => [x.btn as Element, x.name]));
    const dialogs = Array.from(document.querySelectorAll(DIALOGS)).reverse();
    for (const d of dialogs) {
      const btns = Array.from(d.querySelectorAll("button, [role='button']")).filter(b =>
        isConfirmBtn(b) && !b.hasAttribute("data-revoke-listed") && !(listRows.has(b) && listRows.get(b) !== name));
      if (btns.length === 1) {
        (btns[0] as HTMLElement).click();
        return true;
      }
    }
    return false;
  }

  return null;
}

import type { Page } from "@playwright/test";

// ── Independent "source of truth" readers ─────────────────────────────────────
// These scrape each platform's settings page DIRECTLY (DOM), with NO dependency
// on the extension's AI extraction. They are the oracle we validate findings
// against. Each returns the distinct app names a human would see on the page.

export interface OracleResult {
  platform: string;
  url: string;
  pageTotal: number | null; // count the page itself advertises, if any
  names: string[]; // distinct app names, sorted
  rawCount: number; // rows seen including duplicates
}

const SETTINGS_URL: Record<string, string> = {
  google: "https://myaccount.google.com/connections",
  github: "https://github.com/settings/applications",
  linkedin: "https://www.linkedin.com/psettings/permitted-services",
  facebook: "https://www.facebook.com/settings?tab=applications",
  microsoft: "https://account.live.com/consent/Manage",
  x: "https://x.com/settings/connected_apps",
  discord: "https://discord.com/channels/@me/settings/authorized-apps",
};

export function settingsUrl(platform: string): string {
  const u = SETTINGS_URL[platform];
  if (!u) throw new Error(`No settings URL for platform: ${platform}`);
  return u;
}

async function autoScroll(page: Page, steps = 14) {
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 2200);
    await page.waitForTimeout(450);
  }
  await page.waitForTimeout(1200);
}

function finalize(platform: string, url: string, pageTotal: number | null, raw: string[]): OracleResult {
  const names = Array.from(new Set(raw.map((n) => n.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  );
  return { platform, url, pageTotal, names, rawCount: raw.length };
}

// ── Google: rows are <ul><li> with an icon + name ─────────────────────────────
async function readGoogle(page: Page): Promise<OracleResult> {
  const url = settingsUrl("google");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  await autoScroll(page);
  const { raw, total } = await page.evaluate(() => {
    const lis = Array.from(document.querySelectorAll("ul li"));
    const raw: string[] = [];
    for (const el of lis) {
      if (!el.querySelector("img, svg")) continue; // app rows always have an icon
      const name = (el.textContent || "").trim().split("\n")[0].trim();
      if (name.length < 2 || name.length > 60) continue;
      raw.push(name);
    }
    const m = (document.body.innerText || "").match(/(\d+)\s+apps?\b/i);
    return { raw, total: m ? Number(m[1]) : null };
  });
  return finalize("google", url, total, raw);
}

// ── GitHub: server-rendered; three separate lists ─────────────────────────────
// Written against GitHub's own class names (not the extension's heuristics):
//   /settings/applications        .js-revoke-item a.developer-app-name   (OAuth apps)
//   /settings/apps/authorizations .js-revoke-item a.developer-app-name   (GitHub App authorizations)
//   /settings/installations       .Box-row > span.text-bold              (installed GitHub Apps;
//                                                                         the only link reads "Configure")
export interface GithubOracle { oauth: string[]; authorizations: string[]; installations: string[] }

export async function readGithubLists(page: Page): Promise<GithubOracle> {
  const read = async (path: string, selector: string) => {
    const names: string[] = [];
    for (let n = 1; n <= 20; n++) {
      await page.goto(`https://github.com${path}${n > 1 ? `?page=${n}` : ""}`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1200);
      const got = await page.evaluate((sel) => ({
        names: Array.from(document.querySelectorAll(sel)).map(e => (e.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean),
        next: !!document.querySelector("a[rel='next'], a.next_page"),
      }), selector);
      names.push(...got.names);
      if (!got.next || got.names.length === 0) break;
    }
    return names;
  };
  return {
    oauth: await read("/settings/applications", ".js-revoke-item a.developer-app-name"),
    authorizations: await read("/settings/apps/authorizations", ".js-revoke-item a.developer-app-name"),
    installations: await read("/settings/installations", ".Box-row > span.text-bold"),
  };
}

async function readGithub(page: Page): Promise<OracleResult> {
  const lists = await readGithubLists(page);
  return finalize("github", settingsUrl("github"), null, [...lists.oauth, ...lists.authorizations, ...lists.installations]);
}

// ── LinkedIn: permitted services list ─────────────────────────────────────────
async function readLinkedin(page: Page): Promise<OracleResult> {
  const url = settingsUrl("linkedin");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  await autoScroll(page, 6);
  const raw = await page.evaluate(() => {
    const out: string[] = [];
    const els = document.querySelectorAll("li.permitted-service__wrapper, [class*='permitted-service__wrapper']");
    for (const el of Array.from(els)) {
      const img = el.querySelector("img");
      const name = (img?.getAttribute("alt") || (el.textContent || "").split("\n")[0] || "").trim();
      if (name && name.length >= 2 && name.length <= 80) out.push(name);
    }
    return out;
  });
  return finalize("linkedin", url, null, raw);
}

// ── Facebook: apps & websites (Active + Expired) ──────────────────────────────
async function readFacebook(page: Page): Promise<OracleResult> {
  const url = settingsUrl("facebook");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  await autoScroll(page, 12);
  const raw = await page.evaluate(() => {
    const out: string[] = [];
    const seenEl = new Set<Element>();
    for (const img of Array.from(document.querySelectorAll("img"))) {
      let el: HTMLElement | null = img.parentElement;
      for (let i = 0; i < 7 && el; i++) {
        if (/added on/i.test(el.textContent || "")) break;
        el = el.parentElement;
      }
      if (el && /added on/i.test(el.textContent || "") && !seenEl.has(el)) {
        seenEl.add(el);
        const name = (el.textContent || "").split(/added on/i)[0].trim();
        if (name && name.length >= 2 && name.length <= 80) out.push(name);
      }
    }
    return out;
  });
  return finalize("facebook", url, null, raw);
}

// ── Microsoft (personal account consent manager) ──────────────────────────────
async function readMicrosoft(page: Page): Promise<OracleResult> {
  const url = settingsUrl("microsoft");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  await autoScroll(page, 8);
  const raw = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll("a.consentManageServiceLink"))) {
      const nameEl = el.querySelector(".consentManageAppName");
      const name = (nameEl?.textContent || "").trim();
      if (name && name.length >= 2 && name.length <= 80) out.push(name);
    }
    return out;
  });
  return finalize("microsoft", url, null, raw);
}

// ── X: connected apps (OAuth third-party) ─────────────────────────────────────
async function readX(page: Page): Promise<OracleResult> {
  const url = settingsUrl("x");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  await autoScroll(page, 10);
  const raw = await page.evaluate(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const skip = new Set(["revoke", "revoke access", "connected apps", "settings"]);
    const push = (name: string) => {
      const n = name.trim();
      if (!n || n.length < 2 || n.length > 80 || seen.has(n) || skip.has(n.toLowerCase())) return;
      seen.add(n);
      out.push(n);
    };
    for (const a of Array.from(document.querySelectorAll('a[href*="/settings/connected_apps/"]'))) {
      const href = a.getAttribute("href") || "";
      if (!/\/connected_apps\/[^/?#]+/.test(href)) continue;
      const lines = (a.textContent || "").split("\n").map(s => s.trim()).filter(Boolean);
      const name = lines.find(l => l.length >= 2 && l.length <= 80 && !/revoke|permission/i.test(l));
      if (name) push(name);
    }
    for (const btn of Array.from(document.querySelectorAll("button, [role='button']"))) {
      const label = (btn.getAttribute("aria-label") || btn.textContent || "").trim();
      if (!/revoke/i.test(label)) continue;
      let row: HTMLElement | null = btn.parentElement;
      for (let i = 0; i < 8 && row; i++) {
        const t = row.textContent || "";
        if (t.length > 400) { row = row.parentElement; continue; }
        const lines = t.split("\n").map(s => s.trim()).filter(s => s.length >= 2 && s.length <= 80);
        const name = lines.find(l => !/revoke|permission|access to your/i.test(l));
        if (name) { push(name); break; }
        row = row.parentElement;
      }
    }
    return out;
  });
  return finalize("x", url, null, raw);
}

// ── Discord: Authorized Apps (OAuth third-party) ────────────────────────────────
async function readDiscord(page: Page): Promise<OracleResult> {
  const url = settingsUrl("discord");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(8000);
  await autoScroll(page, 10);
  const raw = await page.evaluate(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const skip = new Set(["deauthorize", "authorized apps", "user settings", "my account"]);
    const push = (name: string) => {
      const n = name.trim();
      if (!n || n.length < 2 || n.length > 80 || seen.has(n) || skip.has(n.toLowerCase())) return;
      seen.add(n);
      out.push(n);
    };
    const nameFromRow = (root: HTMLElement) => {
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
    for (const btn of Array.from(document.querySelectorAll("button, [role='button']"))) {
      if (!/^deauthorize$/i.test((btn.textContent || "").trim())) continue;
      let row: HTMLElement | null = btn.parentElement;
      for (let i = 0; i < 10 && row; i++) {
        const name = nameFromRow(row);
        if (name) { push(name); break; }
        row = row.parentElement;
      }
    }
    return out;
  });
  return finalize("discord", url, null, raw);
}

const READERS: Record<string, (p: Page) => Promise<OracleResult>> = {
  google: readGoogle,
  github: readGithub,
  linkedin: readLinkedin,
  facebook: readFacebook,
  microsoft: readMicrosoft,
  x: readX,
  discord: readDiscord,
};

export async function readOracle(platform: string, page: Page): Promise<OracleResult> {
  const reader = READERS[platform];
  if (!reader) throw new Error(`No oracle implemented yet for platform: ${platform}`);
  return reader(page);
}

// ── Diff a set of extension findings against the oracle ────────────────────────
export interface OracleDiff {
  oracleCount: number;
  extensionCount: number;
  pageTotal: number | null;
  missingInExtension: string[]; // on the page but NOT found by the extension
  extraInExtension: string[]; // found by the extension but NOT on the page
  matched: number;
}

export function diffFindings(oracle: OracleResult, extensionNames: string[]): OracleDiff {
  const norm = (s: string) => s.trim().toLowerCase();
  const oracleSet = new Set(oracle.names.map(norm));
  const extSet = new Set(extensionNames.map(norm));
  const missingInExtension = oracle.names.filter((n) => !extSet.has(norm(n)));
  const extraInExtension = extensionNames.filter((n) => !oracleSet.has(norm(n)));
  return {
    oracleCount: oracleSet.size,
    extensionCount: extSet.size,
    pageTotal: oracle.pageTotal,
    missingInExtension,
    extraInExtension,
    matched: oracle.names.filter((n) => extSet.has(norm(n))).length,
  };
}

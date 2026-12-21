// Prints the structure of the real Google "Linked apps" page, for fixing the
// reader in src/page/google.ts when Google changes its markup.
//
// Against a signed-in Playwright profile (see `npm run e2e:profile`):
//   REVOKE_PROFILE=.pw-profile HEADED=1 node e2e/_googleprobe.mjs
//
// Or in any signed-in Chrome: print a snippet, paste it into the DevTools
// console on https://myaccount.google.com/connections, and the result is copied
// to the clipboard:
//   node e2e/_googleprobe.mjs --print
//
// Output is structure only: tag names, roles, attribute names, link shapes and
// text lengths. App names and other page text are replaced by their length.
import { resolve } from "path";

const probe = () => {
  const idless = (s) => s.replace(/[A-Za-z0-9_-]{16,}/g, "…");
  const hrefShape = (href) => {
    try {
      const u = new URL(href, location.href);
      const keys = Array.from(u.searchParams.keys()).sort().join("&");
      return (u.origin === location.origin ? "" : u.origin) + idless(u.pathname) + (keys ? `?${keys}` : "");
    } catch { return "?"; }
  };
  // Tag with the attributes that say what an element is for. Values are kept
  // only for role; every other attribute is reduced to its name.
  const tagOf = (el) => {
    const names = Array.from(el.attributes).map(a => a.name)
      .filter(n => n === "tabindex" || n === "jsaction" || n === "jsname" || n === "jscontroller" || n === "aria-label" || n.startsWith("data-"));
    const role = el.getAttribute("role");
    const href = el.getAttribute("href");
    return el.tagName.toLowerCase() +
      (role ? `[role=${role}]` : "") +
      (href != null ? `[href=${hrefShape(href)}]` : "") +
      (names.length ? `[${names.join(",")}]` : "");
  };
  // An element's markup with every text run replaced by its length.
  const skeleton = (el, limit = 1400) => {
    if (!el) return null;
    const walk = (node, depth) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = (node.textContent || "").trim();
        return t ? `"${t.length}"` : "";
      }
      if (node.nodeType !== Node.ELEMENT_NODE || depth > 14) return "";
      const tag = node.tagName.toLowerCase();
      if (tag === "script" || tag === "style") return "";
      if (tag === "svg") return "<svg/>";
      const inner = Array.from(node.childNodes).map(c => walk(c, depth + 1)).join("");
      return `<${tagOf(node)}>${inner}</${tag}>`;
    };
    return walk(el, 0).slice(0, limit);
  };
  const chainOf = (el, n = 9) => {
    const chain = [];
    for (let e = el; e && e !== document.body && chain.length < n; e = e.parentElement) {
      const role = e.getAttribute("role");
      chain.push(e.tagName.toLowerCase() + (role ? `[role=${role}]` : ""));
    }
    return chain.join(" < ");
  };
  // The row an icon belongs to: the largest ancestor that still holds only
  // that one image.
  const rowOf = (img) => {
    let e = img;
    while (e.parentElement && e.parentElement !== document.body && e.parentElement.querySelectorAll("img").length === 1) e = e.parentElement;
    return e;
  };
  const textLeafLengths = (el) => {
    const out = [];
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.parentElement && n.parentElement.closest("svg, style, script")) continue;
      const t = (n.textContent || "").trim();
      if (t) out.push(t.length);
    }
    return out.slice(0, 8);
  };
  const tally = (items) => {
    const m = new Map();
    for (const i of items) m.set(i, (m.get(i) || 0) + 1);
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} × ${k}`);
  };

  const imgs = Array.from(document.querySelectorAll("img"));
  const groups = new Map();
  for (const img of imgs) {
    const key = chainOf(img);
    const g = groups.get(key) || { count: 0, sample: img, last: img };
    g.count++; g.last = img;
    groups.set(key, g);
  }
  const imageGroups = Array.from(groups.entries()).sort((a, b) => b[1].count - a[1].count).slice(0, 4).map(([chain, g]) => {
    const row = rowOf(g.sample);
    const clickable = row.closest("a, button, [role='link'], [role='button'], [jsaction], [tabindex]") ||
      row.querySelector("a, button, [role='link'], [role='button'], [jsaction], [tabindex]");
    const parent = row.parentElement;
    return {
      images: g.count,
      chain,
      row: tagOf(row),
      rowTextLength: (row.textContent || "").trim().length,
      rowTextLeafLengths: textLeafLengths(row),
      rowInnerTextHasNewline: ((row).innerText || "").trim().includes("\n"),
      rowSkeleton: skeleton(row),
      lastRowSkeleton: skeleton(rowOf(g.last), 700),
      clickable: clickable ? tagOf(clickable) : null,
      clickableIsRowOrAncestor: clickable ? clickable.contains(row) : null,
      parent: parent ? tagOf(parent) : null,
      parentChildren: parent ? tally(Array.from(parent.children).map(c => tagOf(c).replace(/\[href=[^\]]*\]/, "[href]"))).slice(0, 6) : null,
      grandparent: parent && parent.parentElement ? tagOf(parent.parentElement) : null,
    };
  });

  const iconRows = Array.from(document.querySelectorAll("ul li")).filter(li => li.querySelector("img, svg"));
  return {
    url: location.origin + location.pathname,
    title: document.title,
    signIn: location.hostname === "accounts.google.com" || !!document.querySelector('input[type="email"]'),
    visibility: document.visibilityState,
    headings: Array.from(document.querySelectorAll("h1, h2, h3, [role='heading']")).map(h => `${h.tagName.toLowerCase()}:${(h.textContent || "").trim().length}`).slice(0, 12),
    countsOnPage: ((document.body.innerText || "").match(/\(\d+\)|\b\d+\s+(total\s+)?apps?\b/gi) || []).slice(0, 10),
    images: imgs.length,
    imageGroups,
    anchors: tally(Array.from(document.querySelectorAll("a[href]")).map(a => hrefShape(a.getAttribute("href")))).slice(0, 20),
    roles: tally(Array.from(document.querySelectorAll("[role]")).map(e => e.getAttribute("role"))).slice(0, 20),
    containers: {
      ul: document.querySelectorAll("ul").length, ol: document.querySelectorAll("ol").length, li: document.querySelectorAll("li").length,
      table: document.querySelectorAll("table").length, main: document.querySelectorAll("main, [role='main']").length,
    },
    oldReader: { iconRows: iconRows.length, iconRowTextLengths: iconRows.slice(0, 10).map(li => (li.textContent || "").trim().length) },
    page: { scrollHeight: document.scrollingElement ? document.scrollingElement.scrollHeight : null, viewport: innerHeight, bodyTextLength: (document.body.innerText || "").length },
  };
};

if (process.argv.includes("--print")) {
  console.log(`copy(JSON.stringify((${probe.toString()})(), null, 1))`);
  process.exit(0);
}

const { chromium } = await import("@playwright/test");
const profile = resolve(process.env.REVOKE_PROFILE || ".pw-profile");
const ctx = await chromium.launchPersistentContext(profile, {
  channel: process.env.REVOKE_CHANNEL || "chromium",
  headless: !process.env.HEADED,
  args: ["--disable-blink-features=AutomationControlled"],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.setViewportSize({ width: 1280, height: 1000 });
await page.goto("https://myaccount.google.com/connections", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(8000);
console.log(JSON.stringify(await page.evaluate(probe), null, 1));
await ctx.close();

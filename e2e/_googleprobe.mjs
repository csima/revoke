// Prints the structure of the real Google "Linked apps" page, for fixing the
// reader in src/page/google.ts when Google changes its markup. Uses a profile
// that is already signed in (see `npm run e2e:profile`).
//
//   REVOKE_PROFILE=.pw-profile HEADED=1 node e2e/_googleprobe.mjs
//
// Output is structure only: tag names, roles, link paths and text lengths.
// App names and other page text are replaced by their length.
import { chromium } from "@playwright/test";
import { resolve } from "path";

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

const info = await page.evaluate(() => {
  // An element's markup with every text run replaced by its length and every
  // attribute dropped except role and the path of a link.
  const skeleton = (el) => {
    if (!el) return null;
    const walk = (node, depth) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = (node.textContent || "").trim();
        return t ? `"${t.length}"` : "";
      }
      if (node.nodeType !== Node.ELEMENT_NODE || depth > 12) return "";
      const tag = node.tagName.toLowerCase();
      if (tag === "script" || tag === "style") return "";
      const role = node.getAttribute("role");
      const href = node.getAttribute("href");
      const attrs =
        (role ? ` role=${role}` : "") +
        (href ? ` href=${href.split("?")[0].replace(/[A-Za-z0-9_-]{20,}/g, "…")}` : "") +
        (node.hasAttribute("jsaction") ? " jsaction" : "") +
        (node.hasAttribute("tabindex") ? " tabindex" : "");
      const inner = Array.from(node.childNodes).map(c => walk(c, depth + 1)).join("");
      return `<${tag}${attrs}>${inner}</${tag}>`;
    };
    return walk(el, 0).slice(0, 1200);
  };
  const iconRows = Array.from(document.querySelectorAll("ul li")).filter(li => li.querySelector("img, svg"));
  const links = Array.from(document.querySelectorAll("a[href*='connections/']"));
  const roleItems = Array.from(document.querySelectorAll("[role='listitem']"));
  const linkRow = links[0] ? links[0].closest("li, [role='listitem']") || links[0] : null;
  return {
    url: location.origin + location.pathname,
    title: document.title,
    signIn: location.hostname === "accounts.google.com" || !!document.querySelector('input[type="email"]'),
    headings: Array.from(document.querySelectorAll("h1, h2, h3, [role='heading']")).map(h => `${h.tagName.toLowerCase()}:${(h.textContent || "").trim().length}`).slice(0, 12),
    iconRows: iconRows.length,
    iconRowTextLengths: iconRows.slice(0, 15).map(li => (li.textContent || "").trim().length),
    iconRowsWithNewlineInText: iconRows.filter(li => (li.textContent || "").trim().includes("\n")).length,
    firstIconRows: iconRows.slice(0, 3).map(skeleton),
    lastIconRow: skeleton(iconRows[iconRows.length - 1]),
    allListItems: document.querySelectorAll("li").length,
    roleListItems: roleItems.length,
    firstRoleListItem: skeleton(roleItems[0]),
    connectionLinks: links.length,
    firstConnectionLinkRow: skeleton(linkRow),
    connectionLinkParents: Array.from(new Set(links.slice(0, 40).map(a => {
      const chain = [];
      for (let e = a; e && e !== document.body && chain.length < 6; e = e.parentElement) chain.push(e.tagName.toLowerCase());
      return chain.join(" < ");
    }))),
    images: document.querySelectorAll("img").length,
    bodyTextLength: (document.body.innerText || "").length,
    countsOnPage: ((document.body.innerText || "").match(/\(\d+\)|\b\d+\s+(total\s+)?apps?\b/gi) || []).slice(0, 10),
  };
});
console.log(JSON.stringify(info, null, 1));
await ctx.close();

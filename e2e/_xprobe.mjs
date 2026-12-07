import { chromium } from "@playwright/test";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { mkdirSync } from "fs";
import { resetExtensionCache } from "./reset-cache.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const profile = resolve(process.env.PERMGUARD_PROFILE || ".pw-profile");
resetExtensionCache(profile);
const shots = resolve(__dirname, ".shots");
mkdirSync(shots, { recursive: true });

const URLS = [
  "https://x.com/settings/connected_apps",
  "https://x.com/settings/applications",
  "https://twitter.com/settings/connected_apps",
];

const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: !process.env.HEADED,
  args: ["--disable-blink-features=AutomationControlled"],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.setViewportSize({ width: 1280, height: 1000 });

for (const url of URLS) {
  console.log("\n===", url, "===");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  console.log("final url:", page.url(), "title:", await page.title());
  const info = await page.evaluate(() => {
    const u = location.href;
    const t = document.title.toLowerCase();
    const login = u.includes("/login") || u.includes("/i/flow/login") || !!document.querySelector('input[autocomplete="username"]');
    const testIds = [...new Set([...document.querySelectorAll("[data-testid]")].map(e => e.getAttribute("data-testid")).filter(Boolean))].slice(0, 40);
    const links = [...document.querySelectorAll("a[href*='connected'], a[href*='app']")].map(a => ({ href: a.getAttribute("href"), text: (a.textContent || "").trim().slice(0, 60) })).slice(0, 15);
    const h = [...document.querySelectorAll("h1,h2,h3,[role='heading']")].map(e => (e.textContent || "").trim()).filter(t => t.length < 80).slice(0, 15);
    const rows = [];
    for (const el of document.querySelectorAll("[data-testid*='connected'], [data-testid*='app'], article, [role='listitem']")) {
      const name = (el.textContent || "").trim().split("\n").map(s => s.trim()).filter(s => s.length > 2 && s.length < 60)[0];
      if (name && !rows.includes(name)) rows.push(name);
      if (rows.length >= 20) break;
    }
    return { login, testIds, links, headings: h, sampleRows: rows, bodySnippet: (document.body.innerText || "").slice(0, 800) };
  });
  console.log(JSON.stringify(info, null, 1));
  await page.screenshot({ path: resolve(shots, `x-probe-${url.replace(/[^a-z]+/gi, "_")}.png`) });
}

await ctx.close();

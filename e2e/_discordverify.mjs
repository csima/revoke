import { chromium } from "@playwright/test";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { resetExtensionCache } from "./reset-cache.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const profile = resolve(process.env.PERMGUARD_PROFILE || ".pw-profile");
resetExtensionCache(profile);

const URL = "https://discord.com/channels/@me/settings/authorized-apps";

const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: !process.env.HEADED,
  args: ["--disable-blink-features=AutomationControlled"],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.setViewportSize({ width: 1280, height: 1000 });
console.log("Navigating to", URL);
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(12000);
console.log("final:", page.url(), "title:", await page.title());

const info = await page.evaluate(() => {
  const login = /\/login/.test(location.href) || /welcome back/i.test(document.body.innerText || "");
  const authorized = /authorized\s+apps/i.test(document.body.innerText || "");
  const deauth = [...document.querySelectorAll("button")].filter(b =>
    /^deauthorize$/i.test((b.textContent || "").trim()),
  ).length;
  const apps = [];
  const skip = new Set(["deauthorize", "authorized apps"]);
  for (const btn of document.querySelectorAll("button")) {
    if (!/^deauthorize$/i.test((btn.textContent || "").trim())) continue;
    let row = btn.parentElement;
    for (let i = 0; i < 10 && row; i++) {
      const img = row.querySelector("img[alt]");
      const name = img?.getAttribute("alt")?.trim();
      if (name && name.length >= 2 && !skip.has(name.toLowerCase())) {
        apps.push(name);
        break;
      }
      const h = row.querySelector("h2,h3,h4,strong");
      const t = (h?.textContent || "").trim().split("\n")[0];
      if (t && t.length >= 2 && t.length <= 80 && !skip.has(t.toLowerCase())) {
        apps.push(t);
        break;
      }
      row = row.parentElement;
    }
  }
  return {
    login,
    authorized,
    deauthorizeButtons: deauth,
    apps,
    snippet: (document.body.innerText || "").slice(0, 800),
  };
});
console.log(JSON.stringify(info, null, 2));
await ctx.close();

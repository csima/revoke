import { chromium } from "@playwright/test";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { resetExtensionCache } from "./reset-cache.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const profile = resolve(process.env.PERMGUARD_PROFILE || ".pw-profile");
resetExtensionCache(profile);

const URLS = [
  "https://discord.com/app",
  "https://discord.com/channels/@me",
  "https://discord.com/channels/@me/settings/authorized-apps",
  "https://discord.com/settings/authorized-apps",
  "https://discord.com/users/@me/authorized-apps",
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
  await page.waitForTimeout(8000);
  console.log("final:", page.url(), "title:", await page.title());
  const info = await page.evaluate(() => {
    const u = location.href;
    const login = /login|register|oauth/i.test(u) || !!document.querySelector('input[name="email"], input[type="email"]');
    const h = [...document.querySelectorAll("h1,h2,h3,[role='heading']")].map(e => (e.textContent || "").trim()).filter(t => t.length < 80).slice(0, 12);
    const btns = [...document.querySelectorAll("button")].map(b => (b.textContent || "").trim()).filter(t => t.length < 40).slice(0, 15);
    const imgs = [...document.querySelectorAll("img[alt]")].map(i => i.getAttribute("alt")).filter(Boolean).slice(0, 15);
    return { login, headings: h, buttons: btns, imgAlts: imgs, snippet: (document.body.innerText || "").slice(0, 600) };
  });
  console.log(JSON.stringify(info, null, 1));
}

await ctx.close();

// Open the side panel against an EXISTING persistent profile (no sync) and dump
// whatever apps are already stored, plus a screenshot. Used to inspect the
// results of a prior live sync without spending another Gemini run.
//   PERMGUARD_PROFILE=.pw-profile node e2e/show-apps.mjs
import { chromium } from "@playwright/test";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { mkdirSync, writeFileSync } from "fs";
import { resetExtensionCache } from "./reset-cache.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ext = resolve(__dirname, "..", "dist");
const dummy = resolve(__dirname, "fixtures", "dummy-extension");
const profile = resolve(process.env.PERMGUARD_PROFILE || ".pw-profile");
resetExtensionCache(profile);
const shots = resolve(__dirname, ".shots");
mkdirSync(shots, { recursive: true });

const context = await chromium.launchPersistentContext(profile, {
  channel: process.env.PERMGUARD_CHANNEL || "chromium",
  headless: !process.env.HEADED,
  args: [
    `--disable-extensions-except=${ext},${dummy}`,
    `--load-extension=${ext},${dummy}`,
    "--disable-blink-features=AutomationControlled",
  ],
});

let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent("serviceworker");
// Both Revoke and the dummy register a background.js worker — find the one
// that actually serves sidepanel.html.
const candidateIds = new Set(context.serviceWorkers().map((w) => w.url().split("/")[2]));
let id = sw.url().split("/")[2];
const page = await context.newPage();
await page.setViewportSize({ width: 420, height: 900 });
for (const candidate of candidateIds) {
  const res = await page
    .goto(`chrome-extension://${candidate}/sidepanel.html`, { waitUntil: "domcontentloaded" })
    .catch(() => null);
  if (res && res.ok()) {
    id = candidate;
    break;
  }
}
await page.getByTestId("app-root").waitFor();
await page.getByTestId("app-row").first().waitFor({ timeout: 15000 }).catch(() => {});
await page.screenshot({ path: resolve(shots, "live-google-apps.png"), fullPage: true });

const data = await page.evaluate(
  () => new Promise((res) => chrome.storage.local.get("apps", (d) => res(d.apps || []))),
);
const byPlatform = {};
for (const a of data) (byPlatform[a.platform] ??= []).push({ name: a.name, riskLevel: a.riskLevel, scopes: a.scopes, accountEmail: a.accountEmail });
writeFileSync(resolve(shots, "live-google-result.json"), JSON.stringify(byPlatform, null, 2));
console.log(`Total apps stored: ${data.length}`);
for (const [p, list] of Object.entries(byPlatform)) console.log(`  ${p}: ${list.length}`);

await context.close();

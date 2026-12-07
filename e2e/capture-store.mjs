// Chrome Web Store / marketing screenshots with seeded demo data.
// Output: store-assets/*.png (1280×800) and store-assets/panel/*.png (420×760)
//
//   npm run build:release && npm run capture:store
import { chromium } from "@playwright/test";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { mkdtempSync, mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ext = resolve(__dirname, "..", "dist");
const dummy = resolve(__dirname, "fixtures", "dummy-extension");
const outDir = resolve(__dirname, "..", "store-assets");
const panelDir = resolve(outDir, "panel");
mkdirSync(panelDir, { recursive: true });

const DEMO_APPS = [
  { id: "google_mailtrack", platform: "google", name: "Inbox Tracker", externalId: "mailtrack", iconUrl: null, description: null, status: "active", scopes: ["Read your email", "Send email on your behalf", "Manage drafts"], riskLevel: "high", accountEmail: "you@gmail.com", authorizedDate: "2024-03-12", lastUsed: null, notes: null, tags: [], riskOverride: false, revokeUrl: "https://myaccount.google.com/connections", firstSeen: "2025-01-01T00:00:00.000Z", enrichedAt: "2025-06-01T00:00:00.000Z" },
  { id: "google_notion", platform: "google", name: "Notebook Sync", externalId: "notion", iconUrl: null, description: null, status: "active", scopes: ["See your personal info", "View your email address"], riskLevel: "medium", accountEmail: "you@gmail.com", authorizedDate: "2023-11-02", lastUsed: null, notes: null, tags: [], riskOverride: false, revokeUrl: "https://myaccount.google.com/connections", firstSeen: "2025-01-01T00:00:00.000Z", enrichedAt: "2025-06-01T00:00:00.000Z" },
  { id: "github_copilot", platform: "github", name: "Code Helper", externalId: "copilot", iconUrl: null, description: null, status: "active", scopes: ["Access private repositories", "Read org membership"], riskLevel: "high", accountEmail: null, authorizedDate: null, lastUsed: "2 days ago", notes: null, tags: [], riskOverride: false, revokeUrl: "https://github.com/settings/applications", firstSeen: "2025-01-01T00:00:00.000Z" },
  { id: "github_slack", platform: "github", name: "Team Chat", externalId: "slack", iconUrl: null, description: null, status: "active", scopes: ["Access user profile"], riskLevel: "low", accountEmail: null, authorizedDate: null, lastUsed: null, notes: null, tags: [], riskOverride: false, revokeUrl: "https://github.com/settings/applications", firstSeen: "2025-01-01T00:00:00.000Z" },
  { id: "linkedin_salesnav", platform: "linkedin", name: "Lead Finder", externalId: "salesnav", iconUrl: null, description: null, status: "active", scopes: ["Access LinkedIn profile", "View connections"], riskLevel: "medium", accountEmail: null, authorizedDate: null, lastUsed: null, notes: null, tags: [], riskOverride: false, revokeUrl: "https://www.linkedin.com/psettings/permitted-services", firstSeen: "2025-01-01T00:00:00.000Z" },
  { id: "facebook_spotify", platform: "facebook", name: "Tune Stream", externalId: "spotify", iconUrl: null, description: null, status: "active", scopes: ["Access friend list", "Access profile"], riskLevel: "medium", accountEmail: null, authorizedDate: null, lastUsed: "Last active Jan 2025", notes: null, tags: [], riskOverride: false, revokeUrl: "https://www.facebook.com/settings?tab=applications", firstSeen: "2025-01-01T00:00:00.000Z" },
  { id: "microsoft_teams", platform: "microsoft", name: "Meeting Rooms", externalId: "teams", iconUrl: null, description: null, status: "active", scopes: ["Sign in with Microsoft", "Read your profile"], riskLevel: "medium", accountEmail: null, authorizedDate: null, lastUsed: null, notes: null, tags: [], riskOverride: false, revokeUrl: "https://account.live.com/consent/Manage", firstSeen: "2025-01-01T00:00:00.000Z", enrichedAt: "2025-06-01T00:00:00.000Z" },
  { id: "x_tweetdeck", platform: "x", name: "Post Scheduler", externalId: "tweetdeck", iconUrl: null, description: null, status: "active", scopes: ["Access X account", "Post on your behalf"], riskLevel: "high", accountEmail: null, authorizedDate: null, lastUsed: null, notes: null, tags: [], riskOverride: false, revokeUrl: "https://x.com/settings/connected_apps", firstSeen: "2025-01-01T00:00:00.000Z" },
  { id: "discord_midjourney", platform: "discord", name: "Picture Bot", externalId: "midjourney", iconUrl: null, description: null, status: "active", scopes: ["Access Discord account"], riskLevel: "medium", accountEmail: null, authorizedDate: null, lastUsed: null, notes: null, tags: [], riskOverride: false, revokeUrl: "https://discord.com/channels/@me/settings/authorized-apps", firstSeen: "2025-01-01T00:00:00.000Z" },
  { id: "chrome_grammarly", platform: "chrome", name: "Grammar Helper", externalId: "grammarly", iconUrl: null, description: null, status: "active", scopes: ["Read and change all your data on all websites"], riskLevel: "high", accountEmail: null, authorizedDate: null, lastUsed: null, notes: null, tags: [], riskOverride: false, revokeUrl: null, installType: "normal", version: "14.1221.0", firstSeen: "2025-01-01T00:00:00.000Z" },
  { id: "google_oldgame", platform: "google", name: "Old Mobile Game", externalId: "oldgame", iconUrl: null, description: null, status: "active", scopes: ["Basic profile"], riskLevel: "low", accountEmail: "you@gmail.com", authorizedDate: "2019-06-01", lastUsed: null, notes: "Legacy — revoke?", tags: [], riskOverride: false, revokeUrl: "https://myaccount.google.com/connections", firstSeen: "2025-01-01T00:00:00.000Z", enrichedAt: "2025-06-01T00:00:00.000Z" },
];

const DEMO_AUDIT = [
  { id: 1, platform: "google", action: "sync", appName: "All Google apps", detail: "Synced 42 apps", timestamp: new Date(Date.now() - 3600000).toISOString() },
  { id: 2, platform: "github", action: "revoke", appName: "Workflow Connector", detail: "Revoked via GitHub settings", timestamp: new Date(Date.now() - 86400000).toISOString() },
  { id: 3, platform: "chrome", action: "revoke", appName: "Shady Extension", detail: "Uninstalled", timestamp: new Date(Date.now() - 172800000).toISOString() },
];

const STORE_FRAME_CSS = `
  html, body { min-height: 100%; }
  body {
    margin: 0;
    min-height: 800px;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 28px;
    background: linear-gradient(145deg, #f0f4f8 0%, #e8eef5 45%, #dfe8f2 100%);
  }
  #root {
    width: 400px !important;
    height: 744px !important;
    max-height: 744px;
    border-radius: 14px;
    overflow: hidden;
    box-shadow: 0 24px 64px rgba(15, 23, 42, 0.14), 0 0 0 1px rgba(15, 23, 42, 0.06);
  }
  [data-testid="app-root"] { height: 100% !important; }
`;

async function seedDemo(page) {
  await page.evaluate(async ({ apps, audit }) => {
    await chrome.storage.local.set({
      apps,
      auditLog: audit,
      enrichProgress: { google: { done: 28, total: 42 } },
      settings: { aiEnabled: true, geminiModel: "gemini-3.5-flash", bugReportEmail: "" },
    });
  }, { apps: DEMO_APPS, audit: DEMO_AUDIT });
}

async function shot(page, name, store = true) {
  await page.waitForTimeout(400);
  if (store) {
    await page.screenshot({ path: resolve(outDir, `${name}.png`) });
  }
  await page.setViewportSize({ width: 420, height: 760 });
  await page.evaluate(() => {
    document.body.style.background = "#fff";
    document.body.style.padding = "0";
    document.body.style.display = "block";
    const root = document.getElementById("root");
    if (root) {
      root.style.width = "100%";
      root.style.height = "100%";
      root.style.borderRadius = "0";
      root.style.boxShadow = "none";
    }
  });
  await page.screenshot({ path: resolve(panelDir, `${name}.png`) });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => {
    const s = document.getElementById("store-frame-style");
    if (s) s.disabled = false;
  });
}

const context = await chromium.launchPersistentContext(mkdtempSync(resolve(tmpdir(), "revoke-store-")), {
  channel: process.env.PERMGUARD_CHANNEL || "chromium",
  headless: true,
  args: [
    `--disable-extensions-except=${ext},${dummy}`,
    `--load-extension=${ext},${dummy}`,
    "--disable-blink-features=AutomationControlled",
  ],
});

let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent("serviceworker");
const worker = context.serviceWorkers().find((w) => w.url().includes("/background.js")) ?? sw;
const id = worker.url().split("/")[2];

const page = await context.newPage();
await page.setViewportSize({ width: 1280, height: 800 });
await page.goto(`chrome-extension://${id}/sidepanel.html`);
await page.getByTestId("app-root").waitFor();

await page.addStyleTag({ content: STORE_FRAME_CSS, id: "store-frame-style" });
await seedDemo(page);
await page.reload();
await page.getByTestId("app-root").waitFor();
await page.getByTestId("app-row").first().waitFor({ timeout: 10000 });

const captured = [];

await shot(page, "01-dashboard-unified");
captured.push("01-dashboard-unified — All platforms in one side panel");

await page.locator('[data-testid="stat-high-risk"]').waitFor();
await page.locator("select").first().selectOption("high");
await page.waitForTimeout(300);
await shot(page, "02-high-risk-filter");
captured.push("02-high-risk-filter — Focus on risky connections");

await page.locator("select").first().selectOption("all");
await page.getByTestId("app-row").filter({ hasText: "Inbox Tracker" }).click();
await page.getByTestId("detail-close").waitFor({ timeout: 5000 });
await page.getByText("Revoke Access").waitFor({ timeout: 5000 });
await shot(page, "03-app-detail-permissions");
captured.push("03-app-detail-permissions — Scopes and revoke in one place");
await page.getByTestId("detail-close").click();

await page.getByTestId("tab-settings").click();
await page.getByTestId("settings-api-key").waitFor();
await shot(page, "04-settings-optional-ai");
captured.push("04-settings-optional-ai — Works without AI; Gemini optional");

await page.getByTestId("tab-audit").click();
await page.waitForTimeout(300);
await shot(page, "05-audit-log");
captured.push("05-audit-log — History of syncs and revokes");

await page.getByTestId("tab-apps").click();
try {
  await page.getByTestId("sync-all").click();
  const syncOverlay = page.getByTestId("sync-overlay");
  await syncOverlay.waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(800);
  await shot(page, "06-sync-in-progress");
  captured.push("06-sync-in-progress — Multi-platform sync with per-row status");
  await page.getByTestId("sync-done").click({ timeout: 120000 });
} catch {
  console.warn("Skipped 06-sync-in-progress (sync overlay not captured in time)");
}

await page.reload();
await seedDemo(page);
await page.getByTestId("app-root").waitFor();
await page.getByTestId("app-row").first().waitFor();
await page.getByText(/Collecting permissions/i).waitFor({ timeout: 10000 });
await shot(page, "07-enrichment-progress");
captured.push("07-enrichment-progress — Background permission enrichment");

await page.locator("button").filter({ hasText: "Google" }).first().click();
await page.waitForTimeout(300);
await shot(page, "08-platform-filter-google");
captured.push("08-platform-filter-google — Sync or audit one provider");

const readme = `# Store screenshot captions

Generated by \`npm run capture:store\`. Upload **1280×800** PNGs from this folder to the Chrome Web Store.

| File | Suggested caption |
| --- | --- |
${captured.map((line) => {
  const [file, ...rest] = line.split(" — ");
  return `| ${file}.png | ${rest.join(" — ")} |`;
}).join("\n")}

Panel-only crops (420×760) are in \`panel/\` for blog posts or social.
`;

writeFileSync(resolve(outDir, "CAPTIONS.md"), readme);

console.log("\nStore assets written to:", outDir);
captured.forEach((c) => console.log(" ", c.split(" — ")[0] + ".png"));
console.log("\nSee store-assets/CAPTIONS.md for listing copy.");

await context.close();

// One-off: load the real extension, drive the side panel, and save screenshots
// proving the e2e flow works. Output: e2e/.shots/*.png
import { chromium } from "@playwright/test";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { mkdtempSync, mkdirSync } from "fs";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ext = resolve(__dirname, "..", "dist");
const dummy = resolve(__dirname, "fixtures", "dummy-extension");
const shots = resolve(__dirname, ".shots");
mkdirSync(shots, { recursive: true });

const context = await chromium.launchPersistentContext(mkdtempSync(resolve(tmpdir(), "revoke-shots-")), {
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
const worker = context.serviceWorkers().find((w) => w.url().includes("/background.js")) ?? sw;
const id = worker.url().split("/")[2];

const page = await context.newPage();
await page.setViewportSize({ width: 420, height: 760 });
await page.goto(`chrome-extension://${id}/sidepanel.html`);
await page.getByTestId("app-root").waitFor();

// 1) Empty state
await page.screenshot({ path: resolve(shots, "1-initial.png") });

// 2) Sync All -> chrome row resolves
await page.getByTestId("sync-all").click();
const chromeRow = page.getByTestId("sync-row-chrome");
await chromeRow.waitFor();
await page.waitForFunction(
  () => document.querySelector('[data-testid="sync-row-chrome"]')?.getAttribute("data-state") === "ok",
  null,
  { timeout: 30000 },
);
await page.screenshot({ path: resolve(shots, "2-sync-overlay.png") });
const syncedCount = await chromeRow.getAttribute("data-synced");

// 3) Reload -> synced apps list
await page.reload();
await page.getByTestId("app-root").waitFor();
await page.getByTestId("app-row").first().waitFor();
await page.screenshot({ path: resolve(shots, "3-apps-list.png") });
const appName = await page.getByTestId("app-row").first().getAttribute("data-app-name");

// 4) Settings tab
await page.getByTestId("tab-settings").click();
await page.getByTestId("settings-api-key").waitFor();
await page.screenshot({ path: resolve(shots, "4-settings.png") });
console.log(JSON.stringify({ chromeSynced: syncedCount, firstApp: appName, shots }));

await context.close();

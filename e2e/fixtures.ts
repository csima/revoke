import { test as base, chromium, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { resolve } from "path";
import { mkdtempSync, rmSync, existsSync } from "fs";
import { tmpdir } from "os";

// MV3 caches the service worker in the profile, so a rebuilt extension can run
// stale code. Drop the cached extension state (NOT cookies) before launching a
// persistent profile so the current dist always loads.
function clearStaleExtensionCache(profileDir: string): void {
  for (const sub of ["Service Worker", "Local Extension Settings", "Extension State"]) {
    const p = resolve(profileDir, "Default", sub);
    if (existsSync(p)) rmSync(p, { recursive: true, force: true });
  }
}

// Built extension under test (run `npm run build` first).
const PATH_TO_EXTENSION = resolve(__dirname, "..", "dist");
// Throwaway extension so chrome.management.getAll() has a deterministic app.
const PATH_TO_DUMMY = resolve(__dirname, "fixtures", "dummy-extension");

// Headed when HEADED=1 (great for watching/iterating live), headless otherwise.
const HEADED = !!process.env.HEADED;

// Browser build. We use bundled "chromium" (Chrome for Testing) because Chrome
// stable (137+) no longer honors --load-extension. The automation flag is hidden
// below so manual logins (Google etc.) into the persistent profile still work.
const CHANNEL = process.env.PERMGUARD_CHANNEL || "chromium";

// A persistent profile dir keeps logins (Google, GitHub, ...) across runs so you
// can authenticate once and then iterate live platform syncs. Falls back to a
// fresh throwaway profile per run when unset.
function resolveUserDataDir(): string {
  if (process.env.PERMGUARD_PROFILE) {
    return resolve(process.env.PERMGUARD_PROFILE);
  }
  return mkdtempSync(resolve(tmpdir(), "revoke-e2e-"));
}

export type RevokeFixtures = {
  /** Extra Chromium flags (the mock-platform suite points the browser at a local server). */
  extraArgs: string[];
  context: BrowserContext;
  extensionId: string;
  background: Worker;
  /** A page already navigated to the extension side panel UI. */
  sidePanel: Page;
};

export const test = base.extend<RevokeFixtures>({
  extraArgs: [[], { option: true }],

  context: async ({ extraArgs }, use) => {
    const userDataDir = resolveUserDataDir();
    // Only persistent profiles can go stale; fresh temp dirs are always clean.
    if (process.env.PERMGUARD_PROFILE) clearStaleExtensionCache(userDataDir);
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: CHANNEL,
      headless: !HEADED,
      args: [
        `--disable-extensions-except=${PATH_TO_EXTENSION},${PATH_TO_DUMMY}`,
        `--load-extension=${PATH_TO_EXTENSION},${PATH_TO_DUMMY}`,
        "--disable-blink-features=AutomationControlled",
        ...extraArgs,
      ],
    });
    await use(context);
    await context.close();
  },

  background: async ({ context }, use) => {
    // The MV3 service worker is how we discover the extension id.
    let [background] = context.serviceWorkers();
    if (!background) background = await context.waitForEvent("serviceworker");
    // The dummy extension also registers a worker — pick Revoke's.
    if (!background.url().includes("/background.js")) {
      background =
        context.serviceWorkers().find((w) => w.url().includes("/background.js")) ?? background;
    }
    await use(background);
  },

  extensionId: async ({ context, background }, use) => {
    // Revoke is the extension whose worker serves the side panel + background.
    // Resolve by checking which loaded extension exposes sidepanel.html.
    const ids = new Set(context.serviceWorkers().map((w) => w.url().split("/")[2]));
    ids.add(background.url().split("/")[2]);

    let extensionId = background.url().split("/")[2];
    for (const id of ids) {
      const probe = await context.newPage();
      const res = await probe
        .goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: "domcontentloaded" })
        .catch(() => null);
      await probe.close();
      if (res && res.ok()) {
        extensionId = id;
        break;
      }
    }
    await use(extensionId);
  },

  sidePanel: async ({ context, extensionId }, use) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 420, height: 760 });
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await page.getByTestId("app-root").waitFor();
    await use(page);
    await page.close();
  },
});

export const expect = test.expect;

// ── Storage helpers ───────────────────────────────────────────────────────────
// Run inside an extension page context, which has full chrome.storage access.

export async function getStorage<T = any>(page: Page, key?: string): Promise<T> {
  return page.evaluate((k) => {
    return new Promise((res) => chrome.storage.local.get(k ?? null, (d) => res(d as any)));
  }, key);
}

export async function setStorage(page: Page, items: Record<string, unknown>): Promise<void> {
  await page.evaluate((obj) => {
    return new Promise<void>((res) => chrome.storage.local.set(obj, () => res()));
  }, items);
}

export async function clearStorage(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((res) => chrome.storage.local.clear(() => res())));
}

/** Seed AI Navigator settings (used by opt-in live platform tests). */
export async function seedGeminiSettings(
  page: Page,
  opts: { apiKey: string; model?: string; aiEnabled?: boolean } = { apiKey: "" },
): Promise<void> {
  await setStorage(page, {
    settings: {
      geminiApiKey: opts.apiKey,
      geminiModel: opts.model ?? "gemini-3.5-flash",
      aiEnabled: opts.aiEnabled ?? true,
    },
  });
}

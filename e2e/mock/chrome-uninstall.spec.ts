import type { Page } from "@playwright/test";
import { test, expect, fresh, getStorage, setStorage, storedApps } from "./fixtures";
import type { AppEntry } from "../../src/lib/types";

// Chrome extensions are uninstalled from the side panel (where the user's click
// happens); the background only records the result, and only once Chrome agrees
// the extension is gone. Chrome's own uninstall dialog cannot be answered from
// a test, so chrome.management.uninstall is replaced in the panel page. The
// background's check against the real chrome.management is never replaced.

/** An id no installed extension has, so the real Chrome reports it as gone. */
const GONE_ID = "abcdefghijklmnopabcdefghijklmnop";

const record = (over: Partial<AppEntry> = {}): AppEntry => ({
  id: `chrome_${GONE_ID}`, platform: "chrome", name: "Tab Tidy", description: null, iconUrl: null,
  status: "active", scopes: ["Read your browsing history"], riskLevel: "high", accountEmail: null,
  authorizedDate: null, lastUsed: null, notes: "keep an eye on this", tags: [], riskOverride: false,
  revokeUrl: null, externalId: GONE_ID, ...over,
});

async function seed(page: Page, apps: AppEntry[]) {
  await fresh(page);
  await setStorage(page, { apps });
  await page.reload();
  await page.getByTestId("app-root").waitFor();
}

type Stub = { installed?: boolean; uninstall: "ok" | string };

/** Replace the panel's view of chrome.management; `uninstall` is "ok" or the error Chrome would raise. */
async function stubManagement(page: Page, stub: Stub) {
  await page.evaluate((s) => {
    const w = window as any;
    w.__uninstallCalls = [];
    if (s.installed) chrome.management.get = (async (id: string) => ({ id })) as any;
    chrome.management.uninstall = (async (id: string, opts: unknown) => {
      w.__uninstallCalls.push({ id, opts });
      if (s.uninstall !== "ok") throw new Error(s.uninstall);
    }) as any;
  }, stub);
}

const uninstallCalls = (page: Page) => page.evaluate(() => (window as any).__uninstallCalls as { id: string; opts: any }[]);

async function clickUninstall(page: Page, name: string) {
  const row = page.locator(`[data-testid="app-row"][data-platform="chrome"][data-app-name="${name}"]`);
  await row.click();
  await page.getByTestId("detail-revoke").click();
  // Chrome asks for itself, so Revoke's own confirmation dialog is not shown.
  await expect(page.getByTestId("revoke-confirm")).toHaveCount(0);
  await expect(page.getByTestId("revoke-overlay")).toHaveAttribute("data-all-done", "true", { timeout: 30_000 });
  return row;
}

const audit = async (page: Page) => (await getStorage<{ auditLog?: any[] }>(page, "auditLog")).auditLog || [];

test.describe("chrome extension uninstall from the side panel", () => {
  test("a confirmed uninstall is recorded once Chrome no longer lists the extension", async ({ sidePanel }) => {
    await seed(sidePanel, [record()]);
    await stubManagement(sidePanel, { installed: true, uninstall: "ok" });

    const row = await clickUninstall(sidePanel, "Tab Tidy");
    await expect(sidePanel.getByTestId(`revoke-row-chrome_${GONE_ID}`)).toHaveAttribute("data-status", "done");
    await sidePanel.getByTestId("revoke-done").click();
    await expect(row).toHaveAttribute("data-status", "revoked");

    // The panel asked Chrome, with Chrome's confirmation dialog, for exactly this extension.
    expect(await uninstallCalls(sidePanel)).toEqual([{ id: GONE_ID, opts: { showConfirmDialog: true } }]);
    const [stored] = await storedApps(sidePanel);
    expect(stored.status).toBe("revoked");
    expect(stored.notes).toBe("keep an eye on this");
    const log = await audit(sidePanel);
    expect(log.filter(e => e.action === "revoke" && e.appName === "Tab Tidy")).toHaveLength(1);
  });

  test("an uninstall Chrome did not carry out is not recorded", async ({ sidePanel }) => {
    // The fixture extension is really installed and stays installed: the
    // replaced uninstall claims success without removing anything.
    await fresh(sidePanel);
    await sidePanel.evaluate(() => chrome.runtime.sendMessage({ type: "SYNC_PLATFORM", platform: "chrome" }));
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();
    await stubManagement(sidePanel, { uninstall: "ok" });

    const row = await clickUninstall(sidePanel, "Revoke Test Fixture App");
    const jobRow = sidePanel.locator('[data-testid^="revoke-row-chrome_"]');
    await expect(jobRow).toHaveAttribute("data-status", "failed");
    await expect(jobRow).toContainText("still installed");
    await sidePanel.getByTestId("revoke-done").click();
    await expect(row).toHaveAttribute("data-status", "active");

    expect(await uninstallCalls(sidePanel)).toHaveLength(1);
    const stored = (await storedApps(sidePanel)).find(a => a.name === "Revoke Test Fixture App")!;
    expect(stored.status).toBe("active");
    expect((await audit(sidePanel)).filter(e => e.action === "revoke")).toHaveLength(0);
  });

  test("dismissing Chrome's dialog cancels and changes nothing", async ({ sidePanel }) => {
    await seed(sidePanel, [record()]);
    await stubManagement(sidePanel, { installed: true, uninstall: "User canceled uninstall" });

    const row = await clickUninstall(sidePanel, "Tab Tidy");
    const jobRow = sidePanel.getByTestId(`revoke-row-chrome_${GONE_ID}`);
    await expect(jobRow).toHaveAttribute("data-status", "failed");
    await expect(jobRow).toContainText("Uninstall cancelled.");
    await sidePanel.getByTestId("revoke-done").click();
    await expect(row).toHaveAttribute("data-status", "active");

    expect((await storedApps(sidePanel))[0].status).toBe("active");
    expect((await audit(sidePanel)).filter(e => e.action === "revoke")).toHaveLength(0);
  });

  test("an extension already removed in Chrome is recorded without asking Chrome again", async ({ sidePanel }) => {
    await seed(sidePanel, [record()]);
    await stubManagement(sidePanel, { uninstall: "ok" }); // chrome.management.get is the real one

    const row = await clickUninstall(sidePanel, "Tab Tidy");
    await expect(sidePanel.getByTestId(`revoke-row-chrome_${GONE_ID}`)).toHaveAttribute("data-status", "done");
    await sidePanel.getByTestId("revoke-done").click();
    await expect(row).toHaveAttribute("data-status", "revoked");

    expect(await uninstallCalls(sidePanel)).toEqual([]);
    expect((await storedApps(sidePanel))[0].status).toBe("revoked");
  });

  test("a policy block is handed to the background; any other failure opens Chrome's extensions page", async ({ sidePanel, context }) => {
    // Policy: the background takes over (here it finds the extension gone).
    await seed(sidePanel, [record()]);
    await stubManagement(sidePanel, { installed: true, uninstall: "This extension cannot be uninstalled because of an enterprise policy" });
    let row = await clickUninstall(sidePanel, "Tab Tidy");
    await expect(sidePanel.getByTestId(`revoke-row-chrome_${GONE_ID}`)).toHaveAttribute("data-status", "done");
    await sidePanel.getByTestId("revoke-done").click();
    await expect(row).toHaveAttribute("data-status", "revoked");
    expect(await uninstallCalls(sidePanel)).toHaveLength(1);

    // Anything else: nothing is recorded and the user is sent to chrome://extensions.
    await seed(sidePanel, [record()]);
    await stubManagement(sidePanel, { installed: true, uninstall: "Something unexpected" });
    const opened = context.waitForEvent("page", { timeout: 15_000 });
    row = await clickUninstall(sidePanel, "Tab Tidy");
    const jobRow = sidePanel.getByTestId(`revoke-row-chrome_${GONE_ID}`);
    await expect(jobRow).toHaveAttribute("data-status", "failed");
    await expect(jobRow.locator("[title]")).toHaveAttribute("title", /Something unexpected Opened Chrome Extensions/);
    await sidePanel.getByTestId("revoke-done").click();
    await expect(row).toHaveAttribute("data-status", "active");
    expect((await storedApps(sidePanel))[0].status).toBe("active");
    const tab = await opened;
    // Chrome drops the ?id= for an id it does not know, so only the page is checked.
    // The tab is announced before its address commits, so wait for it.
    await expect.poll(() => tab.url()).toMatch(/^chrome:\/\/extensions\//);
    await tab.close();
  });

  test("Revoke never offers to uninstall itself through Chrome", async ({ sidePanel }) => {
    const self = await sidePanel.evaluate(() => chrome.runtime.id);
    await seed(sidePanel, [record({ id: `chrome_${self}`, externalId: self, name: "Revoke" })]);
    await stubManagement(sidePanel, { installed: true, uninstall: "ok" });

    await clickUninstall(sidePanel, "Revoke");
    await expect(sidePanel.getByTestId(`revoke-row-chrome_${self}`)).toHaveAttribute("data-status", "failed");
    expect(await uninstallCalls(sidePanel)).toEqual([]);
    expect((await storedApps(sidePanel))[0].status).toBe("active");
  });
});

// The mock fixtures route every platform host to the local mock server, so
// a sync never touches the real internet.
import { test, expect, clearStorage } from "./mock/fixtures";

// This is the deterministic, offline "true e2e": clicking Sync in the real
// side panel drives the real background service worker, which calls the real
// chrome.management API. The loaded dummy fixture extension guarantees at least
// one app is found — no network or Gemini key required.
test.describe("chrome extension sync", () => {
  test("Sync discovers the loaded extension via chrome.management", async ({ sidePanel }) => {
    await clearStorage(sidePanel);
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();

    await sidePanel.getByTestId("sync-all").click();

    // Chrome is synced first and needs no network, so its row resolves quickly.
    const chromeRow = sidePanel.getByTestId("sync-row-chrome");
    await expect(chromeRow).toHaveAttribute("data-state", "ok", { timeout: 30_000 });

    const synced = Number(await chromeRow.getAttribute("data-synced"));
    expect(synced).toBeGreaterThanOrEqual(1);

    // Reload to leave the sync overlay and render the freshly stored apps.
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();

    const fixtureRow = sidePanel.locator(
      '[data-testid="app-row"][data-platform="chrome"][data-app-name="Revoke Test Fixture App"]',
    );
    await expect(fixtureRow).toBeVisible();
    // <all_urls> host permission => "Read/write all site data" => high risk.
    await expect(fixtureRow).toHaveAttribute("data-risk", "high");
    await expect(sidePanel.locator('[data-testid="group-high"] [data-testid="app-row"][data-app-name="Revoke Test Fixture App"]')).toHaveCount(1);

    // The sync is in the activity log.
    await sidePanel.getByTestId("tab-audit").click();
    await expect(sidePanel.locator('[data-testid="activity-row"][data-kind="sync"]').first()).toContainText("Synced Chrome");
  });
});

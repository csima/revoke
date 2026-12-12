import { test, expect } from "./fixtures";

test.describe("side panel smoke", () => {
  test("loads the side panel shell and switches tabs", async ({ sidePanel }) => {
    await expect(sidePanel.getByText("Revoke", { exact: true })).toBeVisible();
    await expect(sidePanel.getByTestId("apps-tracked")).toBeVisible();

    // The summary renders, and with nothing synced the list offers a sync.
    await expect(sidePanel.getByTestId("stat-total")).toBeVisible();
    await expect(sidePanel.getByTestId("stat-high-risk")).toBeVisible();
    await expect(sidePanel.getByTestId("empty-state")).toHaveAttribute("data-reason", "none");
    await expect(sidePanel.getByTestId("sync-all-empty")).toBeVisible();

    // Settings shows the AI fallback config and leads to the debug log.
    await sidePanel.getByTestId("tab-settings").click();
    await expect(sidePanel.getByTestId("settings-api-key")).toBeVisible();
    await sidePanel.getByTestId("tab-debug").click();
    await expect(sidePanel.getByTestId("debug-view")).toBeVisible();
    await sidePanel.getByTestId("debug-close").click();
    await expect(sidePanel.getByTestId("debug-view")).toHaveCount(0);

    // Activity renders, empty.
    await sidePanel.getByTestId("tab-audit").click();
    await expect(sidePanel.getByTestId("activity-empty")).toBeVisible();

    // Back to apps.
    await sidePanel.getByTestId("tab-apps").click();
    await expect(sidePanel.getByTestId("sync-all")).toBeVisible();
  });
});

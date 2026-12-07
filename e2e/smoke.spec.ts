import { test, expect } from "./fixtures";

test.describe("side panel smoke", () => {
  test("loads the side panel shell and switches tabs", async ({ sidePanel }) => {
    await expect(sidePanel.getByText("Revoke", { exact: true })).toBeVisible();
    await expect(sidePanel.getByTestId("apps-tracked")).toBeVisible();

    // Stat cards render.
    await expect(sidePanel.getByTestId("stat-total")).toBeVisible();
    await expect(sidePanel.getByTestId("stat-high-risk")).toBeVisible();

    // Settings tab reveals the AI Navigator config.
    await sidePanel.getByTestId("tab-settings").click();
    await expect(sidePanel.getByTestId("settings-api-key")).toBeVisible();

    // Audit tab renders without crashing.
    await sidePanel.getByTestId("tab-audit").click();
    await expect(sidePanel.getByTestId("app-root")).toBeVisible();

    // Back to apps.
    await sidePanel.getByTestId("tab-apps").click();
    await expect(sidePanel.getByTestId("sync-all")).toBeVisible();
  });
});

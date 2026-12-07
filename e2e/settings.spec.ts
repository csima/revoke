import { test, expect, clearStorage, getStorage } from "./fixtures";

test.describe("settings persistence", () => {
  test("saving the Gemini API key persists to chrome.storage.local", async ({ sidePanel }) => {
    await clearStorage(sidePanel);
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();

    await sidePanel.getByTestId("tab-settings").click();

    const key = "AIzaTEST_e2e_key_0123456789";
    await sidePanel.getByTestId("settings-api-key").fill(key);
    await sidePanel.getByTestId("settings-model").selectOption("gemini-2.5-flash");
    await sidePanel.getByTestId("settings-save").click();

    // UI confirms the save.
    await expect(sidePanel.getByTestId("settings-save")).toContainText("Saved");

    // Storage actually holds the value the background/UI will read on next sync.
    const { settings } = await getStorage<{ settings: any }>(sidePanel);
    expect(settings.geminiApiKey).toBe(key);
    expect(settings.geminiModel).toBe("gemini-2.5-flash");
  });
});

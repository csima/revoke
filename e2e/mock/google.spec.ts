import { test, expect, send, storedApps, fresh, byName, getStorage } from "./fixtures";
import type { RevokeResult, SyncResult } from "../../src/lib/types";

test.describe.configure({ timeout: 300_000 });

async function addGoogleAccount(page: import("@playwright/test").Page, email: string, index: number, note = "") {
  await page.getByTestId("accounts-add").click();
  await page.getByTestId("account-email").fill(email);
  await page.getByTestId("account-index").fill(String(index));
  if (note) await page.getByTestId("account-note").fill(note);
  await page.getByTestId("account-add").click();
  await expect(page.getByTestId("accounts-saved")).toBeVisible();
}

test.describe("settings", () => {
  test("saving the AI settings keeps configured accounts (and vice versa)", async ({ sidePanel }) => {
    await fresh(sidePanel);
    await sidePanel.getByTestId("tab-settings").click();

    await addGoogleAccount(sidePanel, "first@example.test", 0);
    await addGoogleAccount(sidePanel, "second@example.test", 1, "work");
    await expect(sidePanel.getByTestId("account-row")).toHaveCount(2);

    // Saving the API key section used to wipe the accounts.
    await sidePanel.getByTestId("settings-api-key").fill("AIzaTEST_e2e_key_0123456789");
    await sidePanel.getByTestId("settings-save").click();
    await expect(sidePanel.getByTestId("settings-save")).toContainText("Saved");

    let { settings } = await getStorage<{ settings: any }>(sidePanel, "settings");
    expect(settings.geminiApiKey).toBe("AIzaTEST_e2e_key_0123456789");
    expect(settings.accounts.google).toEqual([
      { email: "first@example.test", accountIndex: 0 },
      { email: "second@example.test", accountIndex: 1, note: "work" },
    ]);

    // And editing accounts keeps the API key.
    await sidePanel.getByTestId("account-remove").first().click();
    await expect(sidePanel.getByTestId("account-row")).toHaveCount(1);
    ({ settings } = await getStorage<{ settings: any }>(sidePanel, "settings"));
    expect(settings.geminiApiKey).toBe("AIzaTEST_e2e_key_0123456789");
    expect(settings.accounts.google).toHaveLength(1);

    // Survives a reload of the panel.
    await sidePanel.reload();
    await sidePanel.getByTestId("tab-settings").click();
    await expect(sidePanel.getByTestId("account-row")).toHaveCount(1);
    await expect(sidePanel.getByTestId("settings-api-key")).toHaveValue("AIzaTEST_e2e_key_0123456789");

    // Bad input is rejected with a message rather than saved.
    await sidePanel.getByTestId("accounts-add").click();
    await sidePanel.getByTestId("account-email").fill("dup@example.test");
    await sidePanel.getByTestId("account-index").fill("1");
    await sidePanel.getByTestId("account-add").click();
    await expect(sidePanel.getByTestId("account-error")).toContainText("already");
  });

  test("only Google offers multiple accounts", async ({ sidePanel }) => {
    await fresh(sidePanel);
    await sidePanel.getByTestId("tab-settings").click();
    const section = sidePanel.getByTestId("accounts-section");
    await expect(section).toContainText("Google accounts");
    await expect(section).toContainText("Other platforms only have one signed-in account");
  });
});

test.describe("google: multiple accounts", () => {
  test("syncs every configured account, enriches each from its own pages, and revokes on the right one", async ({ sidePanel, mock }) => {
    await fresh(sidePanel);

    // Default (no accounts configured): only the default account is read.
    let res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "google" });
    expect(res.error).toBeFalsy();
    expect(res.synced).toBe(2);
    let apps = (await storedApps(sidePanel)).filter(a => a.platform === "google");
    expect(apps.map(a => a.id).sort()).toEqual(["google_slack", "google_slack_importer"]);
    await send(sidePanel, { type: "UPDATE_APP", app: { id: "google_slack", notes: "default-account note" } });

    // Configure two accounts and sync again.
    await send(sidePanel, { type: "SAVE_SETTINGS", settings: { accounts: { google: [
      { email: "first@example.test", accountIndex: 0 },
      { email: "second@example.test", accountIndex: 1 },
    ] } } });
    res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "google" });
    expect(res.error).toBeFalsy();
    expect(res.synced).toBe(4);
    expect(mock.visited.some(u => u.includes("/u/1/connections"))).toBe(true);

    apps = (await storedApps(sidePanel)).filter(a => a.platform === "google");
    expect(apps.map(a => a.id).sort()).toEqual(["google_slack", "google_slack_importer", "google_u1_notion", "google_u1_slack"]);
    // Account 0 is the default account: same ids as before, so the note survived.
    expect(apps.find(a => a.id === "google_slack")!.notes).toBe("default-account note");
    expect(apps.find(a => a.id === "google_u1_slack")!.accountEmail).toBe("second@example.test");
    expect(apps.find(a => a.id === "google_slack")!.accountEmail).toBe("first@example.test");

    // Background enrichment reads each account's own detail pages.
    await expect.poll(async () => {
      const a = (await storedApps(sidePanel)).filter(x => x.platform === "google");
      return a.filter(x => x.enrichedAt).length;
    }, { timeout: 200_000, intervals: [3000] }).toBe(4);
    apps = (await storedApps(sidePanel)).filter(a => a.platform === "google");
    const slack0 = apps.find(a => a.id === "google_slack")!;
    const slack1 = apps.find(a => a.id === "google_u1_slack")!;
    expect(slack0.scopes).toContain("See and download all your Google Drive files");
    expect(slack0.authorizedDate).toBe("October 24, 2025");
    expect(slack1.scopes).toEqual(["Send email on your behalf"]);   // account 1's Slack, not account 0's
    expect(slack1.riskLevel).toBe("high");
    expect(slack1.authorizedDate).toBe("January 5, 2023");
    await expect.poll(async () => (await getStorage<any>(sidePanel, "enrichProgress")).enrichProgress ?? null, { timeout: 15_000 }).toBeNull();

    // Re-sync: enrichment and notes are still there (this used to be wiped).
    res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "google" });
    expect(res.synced).toBe(4);
    apps = (await storedApps(sidePanel)).filter(a => a.platform === "google");
    expect(apps.find(a => a.id === "google_u1_slack")!.scopes).toEqual(["Send email on your behalf"]);
    expect(apps.find(a => a.id === "google_u1_slack")!.riskLevel).toBe("high");
    expect(apps.find(a => a.id === "google_slack")!.enrichedAt).toBe(slack0.enrichedAt);
    expect(apps.find(a => a.id === "google_slack")!.notes).toBe("default-account note");

    // The UI says which account each row belongs to.
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();
    const row1 = sidePanel.locator('[data-testid="app-row"][data-app-id="google_u1_slack"]');
    await expect(row1.getByTestId("app-account")).toContainText("second@example.test");

    // Revoking "Slack" on the second account touches only that account, and
    // only "Slack" (not "Slack Importer").
    const result = await send<RevokeResult>(sidePanel, { type: "REVOKE_APP", app: slack1 });
    expect(result.ok, result.error).toBe(true);
    expect(mock.revoked).toEqual([{ platform: "google", name: "Slack", account: 1 }]);
    expect(mock.google[0].apps.map(a => a.name).sort()).toEqual(["Slack", "Slack Importer"]);
    expect(mock.google[1].apps.map(a => a.name)).toEqual(["Notion"]);
    apps = (await storedApps(sidePanel)).filter(a => a.platform === "google");
    expect(apps.find(a => a.id === "google_u1_slack")!.status).toBe("revoked");
    expect(apps.find(a => a.id === "google_slack")!.status).toBe("active");

    // Removing the second account from settings drops its apps on the next clean sync.
    await send(sidePanel, { type: "SAVE_SETTINGS", settings: { accounts: { google: [{ email: "first@example.test", accountIndex: 0 }] } } });
    res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "google" });
    apps = (await storedApps(sidePanel)).filter(a => a.platform === "google");
    expect(apps.map(a => a.id).sort()).toEqual(["google_slack", "google_slack_importer"]);
  });

  test("adding only a second account keeps syncing the default one (its apps and notes are not pruned)", async ({ sidePanel }) => {
    await fresh(sidePanel);
    await send(sidePanel, { type: "SYNC_PLATFORM", platform: "google" });
    await send(sidePanel, { type: "UPDATE_APP", app: { id: "google_slack", notes: "keep me" } });

    // Only the second account is listed in settings.
    await send(sidePanel, { type: "SAVE_SETTINGS", settings: { accounts: { google: [{ email: "second@example.test", accountIndex: 1 }] } } });
    const res = await send<SyncResult>(sidePanel, { type: "SYNC_PLATFORM", platform: "google" });
    expect(res.error).toBeFalsy();
    expect(res.synced).toBe(4);
    const apps = (await storedApps(sidePanel)).filter(a => a.platform === "google");
    expect(apps.map(a => a.id).sort()).toEqual(["google_slack", "google_slack_importer", "google_u1_notion", "google_u1_slack"]);
    expect(apps.find(a => a.id === "google_slack")!.notes).toBe("keep me");
  });
});

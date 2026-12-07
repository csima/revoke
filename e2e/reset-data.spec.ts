import { test, expect, setStorage, getStorage } from "./fixtures";

// This is a deterministic, offline test (no network, no Gemini key): we seed
// chrome.storage.local with representative discovered data plus config, then
// drive the real background service worker via a RESET_DATA message. The
// background must clear the discovered-data keys while preserving config.
test.describe("reset data", () => {
  test("RESET_DATA clears discovered data but preserves config", async ({ sidePanel }) => {
    // a) Seed representative discovered data + config to preserve.
    await setStorage(sidePanel, {
      apps: [
        {
          id: "google:fake-app-1",
          platform: "google",
          name: "Fake Connected App",
          risk: "high",
          scopes: ["https://www.googleapis.com/auth/drive"],
        },
      ],
      auditLog: [{ ts: 1, action: "discovered", app: "google:fake-app-1" }],
      debugLogs: [{ ts: 1, level: "info", msg: "seed debug log" }],
      navLog: [{ ts: 1, url: "https://example.com", note: "seed nav log" }],
      navStatus: { google: "done" },
      enrichProgress: { google: { done: 5, total: 10 } },
      // Config that must survive the reset.
      settings: { geminiKey: "AIzaTESTKEY", model: "gemini-2.0-flash" },
      accounts: { google: ["/u/0"] },
    });

    // b) Send RESET_DATA to the background and assert it acknowledges.
    const result = await sidePanel.evaluate(
      async () => chrome.runtime.sendMessage({ type: "RESET_DATA" }),
    );
    expect(result?.ok).toBe(true);

    // c) Discovered data is cleared; config is preserved.
    const after = await getStorage<{
      apps?: unknown[];
      auditLog?: unknown[];
      debugLogs?: unknown[];
      navLog?: unknown[];
      navStatus?: unknown;
      enrichProgress?: unknown;
      settings?: { geminiKey?: string; model?: string };
      accounts?: Record<string, unknown>;
    }>(sidePanel);

    // Discovered data: empty or undefined.
    expect(after.apps ?? []).toEqual([]);
    expect(after.auditLog ?? []).toEqual([]);
    expect(after.debugLogs ?? []).toEqual([]);
    expect(after.navLog ?? []).toEqual([]);
    expect(after.navStatus ?? undefined).toBeUndefined();
    expect(after.enrichProgress ?? undefined).toBeUndefined();

    // Config: untouched.
    expect(after.settings?.geminiKey).toBe("AIzaTESTKEY");
    expect(after.accounts).toBeDefined();
    expect(after.accounts).toEqual({ google: ["/u/0"] });
  });
});

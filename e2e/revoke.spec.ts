import { test, expect, seedGeminiSettings, getStorage } from "./fixtures";
import { readOracle } from "./oracles";
import { mkdirSync, writeFileSync } from "fs";
import { resolve } from "path";

// ── Revocation source-of-truth validation (DESTRUCTIVE) ───────────────────────
// Revokes a REAL app via the extension, then independently confirms on the real
// settings page that the app is actually gone. It NEVER runs unless you name an
// exact app to revoke, so nothing is removed by accident:
//
//   PERMGUARD_PROFILE=.pw-profile GEMINI_API_KEY=AIza... \
//   PERMGUARD_LIVE_PLATFORM=google PERMGUARD_REVOKE_APP="Some Throwaway App" \
//   npm run e2e:revoke
//
// Re-authorizing afterward is on you — pick something disposable.

const PLATFORM = process.env.PERMGUARD_LIVE_PLATFORM || "google";
const API_KEY = process.env.GEMINI_API_KEY || "";
const LIVE_ENABLED = !!process.env.PERMGUARD_LIVE;
const TARGET = process.env.PERMGUARD_REVOKE_APP || "";

test.describe("revocation vs source of truth", () => {
  test.skip(!LIVE_ENABLED, "Run via `npm run e2e:revoke`");
  test.skip(!API_KEY, "Set GEMINI_API_KEY (revocation uses AI navigation)");
  test.skip(!TARGET, "Set PERMGUARD_REVOKE_APP='Exact App Name' to authorize a destructive revoke");

  test(`revoking "${TARGET}" removes it from ${PLATFORM}`, async ({ context, sidePanel }) => {
    test.setTimeout(6 * 60_000);
    await seedGeminiSettings(sidePanel, {
      apiKey: API_KEY,
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
      aiEnabled: true,
    });

    const shots = resolve(__dirname, ".shots");
    mkdirSync(shots, { recursive: true });

    // 0) The app must exist in the extension's store (sync first if needed).
    let { apps } = await getStorage<{ apps: any[] }>(sidePanel, "apps");
    let target = (apps || []).find((a) => a.platform === PLATFORM && a.name === TARGET);
    if (!target) {
      await sidePanel.evaluate(
        async (platform) => chrome.runtime.sendMessage({ type: "SYNC_PLATFORM", platform }),
        PLATFORM,
      );
      ({ apps } = await getStorage<{ apps: any[] }>(sidePanel, "apps"));
      target = (apps || []).find((a) => a.platform === PLATFORM && a.name === TARGET);
    }
    expect(target, `"${TARGET}" not found in extension store for ${PLATFORM}`).toBeTruthy();

    // 1) Confirm it IS on the real page before revoking.
    const before = await readOracle(PLATFORM, await context.newPage());
    expect(before.names, `"${TARGET}" should be on the page before revoke`).toContain(TARGET);

    // 2) Revoke through the extension (real AI navigation + click).
    const result = await sidePanel.evaluate(
      async (app) => chrome.runtime.sendMessage({ type: "REVOKE_APP", app }),
      target,
    );
    await test.info().attach("revoke-result.json", {
      body: JSON.stringify(result, null, 2),
      contentType: "application/json",
    });
    expect(result?.ok, `revoke failed: ${result?.error}`).toBeTruthy();

    // 3) Independently confirm it's GONE from the real page.
    const afterPage = await context.newPage();
    const after = await readOracle(PLATFORM, afterPage);
    await afterPage.screenshot({ path: resolve(shots, `revoke-${PLATFORM}-after.png`), fullPage: true });

    writeFileSync(
      resolve(shots, `revoke-${PLATFORM}.json`),
      JSON.stringify(
        {
          target: TARGET,
          revokeResult: result,
          presentBefore: before.names.includes(TARGET),
          presentAfter: after.names.includes(TARGET),
          countBefore: before.names.length,
          countAfter: after.names.length,
        },
        null,
        2,
      ),
    );

    expect(after.names, `"${TARGET}" still on the page after revoke`).not.toContain(TARGET);
  });
});

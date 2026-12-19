import { test, expect, seedGeminiSettings, getStorage } from "./fixtures";
import { mkdirSync, writeFileSync } from "fs";
import { resolve } from "path";

// ── Opt-in live end-to-end against a REAL platform ────────────────────────────
// This exercises a sync on a real logged-in account, and only passes if the
// target platform is already authenticated in the profile. Without a Gemini key
// it runs the way Revoke does out of the box: the page reader only, no AI
// fallback, so a reader that cannot read the real page fails here. With
// GEMINI_API_KEY set, the AI fallback (Gemini vision) is enabled too.
//
// Iterate live like this:
//   1) Create a profile and log in once (headed), reused across runs:
//        REVOKE_PROFILE=.pw-profile HEADED=1 npm run e2e:profile
//      (log into Google/GitHub/etc in the opened window, then close it)
//   2) Run the live test against that profile:
//        REVOKE_PROFILE=.pw-profile REVOKE_LIVE_PLATFORM=github npm run e2e:live
//      (add GEMINI_API_KEY=AIza... to allow the AI fallback)
//
// Re-run step 2 as much as you want — the login persists in the profile dir.

const PLATFORM = process.env.REVOKE_LIVE_PLATFORM || "github";
const API_KEY = process.env.GEMINI_API_KEY || "";
// Explicit opt-in so a stray GEMINI_API_KEY in the shell never triggers the
// slow, network- and quota-consuming live run. `npm run e2e:live` sets this.
const LIVE_ENABLED = !!process.env.REVOKE_LIVE;

test.describe("live platform sync", () => {
  test.skip(!LIVE_ENABLED, "Run via `npm run e2e:live` (sets REVOKE_LIVE=1) to enable");

  test(`syncs real apps from ${PLATFORM}`, async ({ sidePanel }) => {
    test.setTimeout(5 * 60_000);

    await seedGeminiSettings(sidePanel, {
      apiKey: API_KEY,
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
      aiEnabled: !!API_KEY,
    });

    // Drive the real background sync pipeline for one platform.
    const result = await sidePanel.evaluate(async (platform) => {
      return await chrome.runtime.sendMessage({ type: "SYNC_PLATFORM", platform });
    }, PLATFORM);

    // Surface the live nav log to the Playwright report for debugging.
    const { navLog } = await getStorage<{ navLog: any[] }>(sidePanel, "navLog");
    await test.info().attach("nav-log.json", {
      body: JSON.stringify({ result, navLog }, null, 2),
      contentType: "application/json",
    });

    // What the reader saw, written before any assertion so a failed run still
    // leaves it behind (e2e/.shots is gitignored: it can hold real app names).
    const shots = resolve(__dirname, ".shots");
    mkdirSync(shots, { recursive: true });
    writeFileSync(
      resolve(shots, `live-${PLATFORM}-debug.json`),
      JSON.stringify({ synced: result?.synced, error: result?.error ?? null, needsLogin: !!result?.needsLogin, debug: result?.debug ?? null }, null, 2),
    );
    console.log(`[live] ${PLATFORM}: ${API_KEY ? "AI fallback on" : "page reader only"} -> e2e/.shots/live-${PLATFORM}-debug.json`);

    if (result?.needsLogin) {
      throw new Error(
        `${PLATFORM} reported needsLogin. Log in once using a persistent REVOKE_PROFILE, then re-run. loginUrl=${result.loginUrl}`,
      );
    }

    expect(result?.error, `sync error: ${result?.error}`).toBeFalsy();
    expect(result?.synced, "expected at least one app synced").toBeGreaterThan(0);

    // ── Visual + data proof of what was synced ────────────────────────────────
    const { apps } = await getStorage<{ apps: any[] }>(sidePanel, "apps");
    const platformApps = (apps || []).filter((a: any) => a.platform === PLATFORM);

    writeFileSync(
      resolve(shots, `live-${PLATFORM}-result.json`),
      JSON.stringify(
        {
          platform: PLATFORM,
          synced: result.synced,
          accountEmail: platformApps[0]?.accountEmail ?? null,
          apps: platformApps.map((a: any) => ({ name: a.name, riskLevel: a.riskLevel, scopes: a.scopes })),
        },
        null,
        2,
      ),
    );

    // Render the synced apps in the real side panel and screenshot them.
    await sidePanel.reload();
    await sidePanel.getByTestId("app-root").waitFor();
    await sidePanel.getByTestId("app-row").first().waitFor({ timeout: 15_000 });
    await sidePanel.screenshot({ path: resolve(shots, `live-${PLATFORM}-apps.png`) });

    console.log(`[live] ${PLATFORM}: synced ${result.synced} apps -> e2e/.shots/live-${PLATFORM}-*`);
  });
});

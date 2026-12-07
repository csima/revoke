import { test, expect, seedGeminiSettings, getStorage } from "./fixtures";
import { readOracle, diffFindings, settingsUrl } from "./oracles";
import { mkdirSync, writeFileSync } from "fs";
import { resolve } from "path";

// ── Findings-vs-reality validation ────────────────────────────────────────────
// 1) sync a platform with the extension (real AI nav + extraction)
// 2) independently read the SAME settings page (DOM, no AI) as the source of truth
// 3) assert the counts and the actual app names match
//
//   PERMGUARD_PROFILE=.pw-profile GEMINI_API_KEY=AIza... \
//   PERMGUARD_LIVE_PLATFORM=google npm run e2e:validate
//
// Set PERMGUARD_VALIDATE_SYNC=0 to skip the (slow) sync and validate whatever the
// extension already has stored against the live page.

const PLATFORM = process.env.PERMGUARD_LIVE_PLATFORM || "google";
const API_KEY = process.env.GEMINI_API_KEY || "";
const LIVE_ENABLED = !!process.env.PERMGUARD_LIVE;
const DO_SYNC = process.env.PERMGUARD_VALIDATE_SYNC !== "0";

test.describe("findings vs source of truth", () => {
  test.skip(!LIVE_ENABLED, "Run via `npm run e2e:validate` (sets PERMGUARD_LIVE=1) to enable");
  test.skip(!API_KEY && DO_SYNC, "Set GEMINI_API_KEY to run the sync step (or PERMGUARD_VALIDATE_SYNC=0)");

  test(`extension findings match ${PLATFORM} page`, async ({ context, sidePanel }) => {
    test.setTimeout(6 * 60_000);

    const shotsEarly = resolve(__dirname, ".shots");
    mkdirSync(shotsEarly, { recursive: true });

    // 1) Sync with the extension.
    if (DO_SYNC) {
      await seedGeminiSettings(sidePanel, {
        apiKey: API_KEY,
        model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
        aiEnabled: true,
      });
      // Clear the nav log so passes-*.json reflects only this run.
      await sidePanel.evaluate(() => new Promise<void>((r) => chrome.storage.local.set({ navLog: [] }, () => r())));
      const result = await sidePanel.evaluate(
        async (platform) => chrome.runtime.sendMessage({ type: "SYNC_PLATFORM", platform }),
        PLATFORM,
      );
      if (result?.needsLogin) {
        throw new Error(`${PLATFORM} needs login — refresh the profile via npm run e2e:profile`);
      }
      expect(result?.error, `sync error: ${result?.error}`).toBeFalsy();
    }

    // 2) Read the extension's stored findings.
    const { apps } = await getStorage<{ apps: any[] }>(sidePanel, "apps");
    const extensionNames = (apps || []).filter((a) => a.platform === PLATFORM).map((a) => a.name);

    // 3) Independently read the real page (no AI) as source of truth.
    const oraclePage = await context.newPage();
    await oraclePage.setViewportSize({ width: 1280, height: 1000 });
    const oracle = await readOracle(PLATFORM, oraclePage);

    const diff = diffFindings(oracle, extensionNames);

    // Persist proof artifacts.
    const shots = resolve(__dirname, ".shots");
    mkdirSync(shots, { recursive: true });

    // Dump the per-pass extraction geometry for debugging coverage.
    const { navLog } = await getStorage<{ navLog: any[] }>(sidePanel, "navLog");
    const passes = (navLog || []).filter((e) => e.phase === "extract_pass");
    writeFileSync(resolve(shots, `passes-${PLATFORM}.json`), JSON.stringify(passes, null, 2));
    writeFileSync(
      resolve(shots, `validate-${PLATFORM}.json`),
      JSON.stringify({ platform: PLATFORM, url: settingsUrl(PLATFORM), ...diff, oracleNames: oracle.names }, null, 2),
    );
    await oraclePage.screenshot({ path: resolve(shots, `validate-${PLATFORM}-truth.png`), fullPage: true });
    await test.info().attach(`diff-${PLATFORM}.json`, {
      body: JSON.stringify(diff, null, 2),
      contentType: "application/json",
    });

    console.log(
      `[validate] ${PLATFORM}: page=${oracle.pageTotal ?? "?"} oracle=${diff.oracleCount} ` +
        `extension=${diff.extensionCount} matched=${diff.matched} ` +
        `missing=${diff.missingInExtension.length} extra=${diff.extraInExtension.length}`,
    );
    if (diff.missingInExtension.length) console.log("  MISSING in extension:", diff.missingInExtension.join(", "));
    if (diff.extraInExtension.length) console.log("  EXTRA in extension:", diff.extraInExtension.join(", "));

    // The page must have apps for the check to be meaningful.
    expect(oracle.names.length, "oracle found no apps — selector or login issue").toBeGreaterThan(0);
    // If the page advertises a total, the oracle should have read (nearly) all of it.
    if (oracle.pageTotal) {
      expect(diff.oracleCount).toBeGreaterThanOrEqual(Math.floor(oracle.pageTotal * 0.9));
    }
    // Findings must match reality: nothing missing, nothing fabricated.
    expect(diff.missingInExtension, "apps on the page the extension missed").toEqual([]);
    expect(diff.extraInExtension, "apps the extension reported that aren't on the page").toEqual([]);
  });
});

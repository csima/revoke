import { defineConfig } from "@playwright/test";

// Revoke is a Chrome MV3 extension, so every test drives a real Chromium
// instance with the unpacked extension loaded (see e2e/fixtures.ts). That means:
//   - a single worker (one browser, persistent context, no cross-test bleed)
//   - the extension is rebuilt before the run unless SKIP_BUILD=1
//   - HEADED=1 shows the browser, ideal for live iteration
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0, // a retry would hide a flaky revoke; fix the flake instead
  reporter: process.env.CI ? "list" : [["list"], ["html", { open: "never" }]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 15_000,
  },
});

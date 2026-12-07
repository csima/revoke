// Opens a headed browser with Revoke loaded against a PERSISTENT profile so
// you can log into Google / GitHub / LinkedIn / Facebook / Microsoft exactly
// once. The session is stored in the profile dir and reused by the live tests.
//
//   PERMGUARD_PROFILE=.pw-profile node e2e/open-profile.mjs
//
// Log in to each platform in the window, then close the browser. Re-run live
// tests with the same PERMGUARD_PROFILE to reuse those sessions.
//
// Uses "Chrome for Testing" (channel "chromium") because Chrome stable (137+)
// no longer honors --load-extension, so it's the only build Playwright can load
// an unpacked extension into. Google login still works here as long as the
// automation flag is hidden (below). Override the build with PERMGUARD_CHANNEL.
import { chromium } from "@playwright/test";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { resetExtensionCache } from "./reset-cache.mjs";
import { execSync } from "child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ext = resolve(__dirname, "..", "dist");
const dummy = resolve(__dirname, "fixtures", "dummy-extension");
const profile = resolve(process.env.PERMGUARD_PROFILE || ".pw-profile");
const channel = process.env.PERMGUARD_CHANNEL || "chromium";

// Quit any zombie Chrome for Testing still holding this profile (avoids the
// "Something went wrong when opening your profile" dialog on relaunch).
try {
  execSync(`node "${resolve(__dirname, "repair-profile.mjs")}"`, {
    env: { ...process.env, PERMGUARD_PROFILE: profile },
    stdio: "inherit",
  });
} catch { /* repair is best-effort */ }

resetExtensionCache(profile); // ensure the latest build loads (keeps login)

const context = await chromium.launchPersistentContext(profile, {
  channel,
  headless: false,
  // Hiding the automation flag is what stops Google's "this browser may not be
  // secure" block during a manual login.
  args: [
    `--disable-extensions-except=${ext},${dummy}`,
    `--load-extension=${ext},${dummy}`,
    "--disable-blink-features=AutomationControlled",
  ],
});

let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent("serviceworker");
const worker =
  context.serviceWorkers().find((w) => w.url().includes("/background.js")) ?? sw;
const extensionId = worker.url().split("/")[2];

// Platform sign-in pages — open the one you need (Google opened by default).
const LOGIN_URLS = {
  google: "https://accounts.google.com/signin",
  github: "https://github.com/login",
  linkedin: "https://www.linkedin.com/login",
  facebook: "https://www.facebook.com/login",
  microsoft: "https://login.microsoftonline.com/",
  x: "https://x.com/i/flow/login?redirect_after_login=%2Fsettings%2Fconnected_apps",
  discord:
    "https://discord.com/login?redirect_to=%2Fchannels%40me%2Fsettings%2Fauthorized-apps",
};

// Tab 1: the Revoke side panel UI.
const panel = context.pages()[0] ?? (await context.newPage());
await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

// Tab 2: a sign-in page so you can authenticate immediately.
const startPlatform = process.env.PERMGUARD_LIVE_PLATFORM || "google";
const login = await context.newPage();
await login.goto(LOGIN_URLS[startPlatform] || LOGIN_URLS.google);

console.log(`\nRevoke loaded in Chrome for Testing. Profile: ${profile}`);
console.log("This is a SEPARATE test browser — not your daily Chrome.");
console.log("Sign in here for e2e tests, or sign in to Discord in your normal Chrome and use Sync there.");
console.log("When finished, quit with Cmd+Q (or close ALL windows), not force-kill.\n");
console.log("Sign-in pages (open in new tabs as needed):");
for (const [name, url] of Object.entries(LOGIN_URLS)) console.log(`  ${name.padEnd(10)} ${url}`);
console.log("");

const shutdown = async () => {
  try {
    await context.close();
  } catch { /* already closed */ }
  process.exit(0);
};
process.on("SIGINT", () => { void shutdown(); });
process.on("SIGTERM", () => { void shutdown(); });

await context.waitForEvent("close", { timeout: 0 });
await shutdown();

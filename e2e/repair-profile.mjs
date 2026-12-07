// Release a stuck Playwright persistent profile so Chrome stops showing
// "Something went wrong when opening your profile".
//
//   PERMGUARD_PROFILE=.pw-profile node e2e/repair-profile.mjs
//
// Safe to run before e2e:profile or when a prior browser was force-killed.
import { execSync } from "child_process";
import { existsSync, rmSync, unlinkSync, readFileSync, writeFileSync } from "fs";
import { resolve } from "path";

const profile = resolve(process.env.PERMGUARD_PROFILE || ".pw-profile");

function removeIfExists(p) {
  try {
    if (existsSync(p)) {
      rmSync(p, { force: true });
      return true;
    }
  } catch {
    // symlink or busy — try unlink
    try {
      unlinkSync(p);
      return true;
    } catch { /* ignore */ }
  }
  return false;
}

function clearProfileLocks(profileDir) {
  const removed = [];
  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie", "LOCK"]) {
    const p = resolve(profileDir, name);
    if (removeIfExists(p)) removed.push(name);
  }
  return removed;
}

function killChromeUsingProfile(profileDir) {
  try {
    // macOS: quit Chrome for Testing processes bound to this user-data-dir.
    const out = execSync(
      `ps ax -o pid=,command= | grep -F "${profileDir}" | grep -v grep || true`,
      { encoding: "utf8" },
    );
    const pids = [...out.matchAll(/^\s*(\d+)/gm)].map(m => m[1]);
    for (const pid of pids) {
      try {
        process.kill(Number(pid), "SIGTERM");
      } catch { /* already gone */ }
    }
    if (pids.length) {
      // Brief grace period for clean shutdown.
      execSync("sleep 1");
      for (const pid of pids) {
        try {
          process.kill(Number(pid), 0);
          process.kill(Number(pid), "SIGKILL");
        } catch { /* gone */ }
      }
    }
    return pids;
  } catch {
    return [];
  }
}

function clearProfileErrorFlag(profileDir) {
  const prefsPath = resolve(profileDir, "Default", "Preferences");
  if (!existsSync(prefsPath)) return false;
  try {
    const prefs = JSON.parse(readFileSync(prefsPath, "utf8"));
    let changed = false;
    if (prefs.profile?.exit_type) {
      delete prefs.profile.exit_type;
      changed = true;
    }
    if (prefs.profile?.crashed) {
      prefs.profile.crashed = false;
      changed = true;
    }
    if (changed) {
      writeFileSync(prefsPath, JSON.stringify(prefs));
      return true;
    }
  } catch { /* non-fatal */ }
  return false;
}

if (!existsSync(profile)) {
  console.log(`Profile dir does not exist yet: ${profile}`);
  process.exit(0);
}

console.log(`Repairing profile: ${profile}`);
const killed = killChromeUsingProfile(profile);
if (killed.length) console.log(`Stopped ${killed.length} Chrome process(es) using this profile.`);

const locks = clearProfileLocks(profile);
if (locks.length) console.log(`Removed lock file(s): ${locks.join(", ")}`);
else console.log("No lock files found.");

if (clearProfileErrorFlag(profile)) {
  console.log("Cleared profile crash flag in Preferences.");
}

console.log("\nDone. You can run:  PERMGUARD_LIVE_PLATFORM=discord npm run e2e:profile");

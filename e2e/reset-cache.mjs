// Clears a persistent profile's CACHED extension state (service worker bytecode,
// extension-local storage) while preserving the login cookies. MV3 caches the
// service worker in the user-data-dir, so a rebuilt unpacked extension can keep
// running stale code; wiping these dirs forces Chrome to load the current dist.
//
// Used automatically by the e2e fixtures before each persistent-profile launch,
// and runnable directly:  PERMGUARD_PROFILE=.pw-profile node e2e/reset-cache.mjs
import { rmSync, existsSync } from "fs";
import { resolve } from "path";

// Dirs safe to drop (NOT Cookies / Network — those hold the login).
const STALE_DIRS = ["Service Worker", "Local Extension Settings", "Extension State"];

export function releaseProfileLocks(profileDir) {
  const removed = [];
  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie", "LOCK"]) {
    const p = resolve(profileDir, name);
    if (!existsSync(p)) continue;
    try {
      rmSync(p, { force: true });
      removed.push(name);
    } catch { /* busy */ }
  }
  return removed;
}

export function resetExtensionCache(profileDir) {
  let cleared = 0;
  for (const sub of STALE_DIRS) {
    const p = resolve(profileDir, "Default", sub);
    if (existsSync(p)) {
      rmSync(p, { recursive: true, force: true });
      cleared++;
    }
  }
  return cleared;
}

// CLI entry.
if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = resolve(process.env.PERMGUARD_PROFILE || ".pw-profile");
  const n = resetExtensionCache(dir);
  console.log(`Reset extension cache in ${dir} (${n} dir(s) removed; cookies preserved).`);
}

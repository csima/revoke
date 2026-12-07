import { execFileSync } from "child_process";
import { resolve } from "path";
import { existsSync } from "fs";

// Rebuild the extension before the suite so tests always exercise current code.
// Set SKIP_BUILD=1 to reuse an existing dist/ — pair with `npm run dev` (watch
// mode) for the fastest live-iteration loop.
export default function globalSetup() {
  if (process.env.SKIP_BUILD) {
    console.log("[e2e] SKIP_BUILD set — using existing dist/");
    return;
  }
  const root = resolve(__dirname, "..");
  const viteBin = resolve(root, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(viteBin)) {
    throw new Error(`Cannot find vite at ${viteBin} — run npm install`);
  }
  console.log("[e2e] Building extension (set SKIP_BUILD=1 to skip)...");
  // Use the same Node binary running Playwright to dodge any broken PATH node.
  // Build exactly what ships (RELEASE=1: minified, real version) — page
  // functions are injected via toString(), so minification is part of what is
  // under test — and leave the committed dist/ byte-identical.
  execFileSync(process.execPath, [viteBin, "build"], { cwd: root, stdio: "inherit", env: { ...process.env, RELEASE: "1" } });
}

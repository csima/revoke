// Build a Chrome Web Store upload zip from dist/ (run after npm run build:release).
import { createWriteStream, readFileSync, existsSync, mkdirSync, rmSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { execSync } from "child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const dist = resolve(root, "dist");
const manifestPath = resolve(dist, "manifest.json");

if (!existsSync(manifestPath)) {
  console.error("dist/manifest.json missing — run: npm run build:release");
  process.exit(1);
}

const version = JSON.parse(readFileSync(manifestPath, "utf8")).version || "0.0.0";
const releasesDir = resolve(root, "releases");
mkdirSync(releasesDir, { recursive: true });
const out = resolve(releasesDir, `revoke-${version}.zip`);

// Remove any prior archive first: `zip` updates an existing zip in place and
// never drops entries for files that no longer exist on disk, so stale paths
// (e.g. an empty src/ from a pre-flatten build) would linger in the upload.
if (existsSync(out)) rmSync(out);

// Zip contents of dist/, not the dist folder itself (CWS requirement).
execSync(`cd "${dist}" && zip -r -X "${out}" .`, { stdio: "inherit" });

console.log(`\nStore package: ${out}`);
console.log("Upload this zip in the Chrome Web Store Developer Dashboard.");

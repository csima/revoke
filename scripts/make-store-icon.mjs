// Generate a polished 128x128 Chrome Web Store listing icon:
// the existing teal lock glyph (recolored white via a mask, so it stays
// pixel-identical to the toolbar icon) on a teal rounded tile with padding.
// Rendered at 4x in headless Chromium and downscaled for clean antialiasing.
import { chromium } from "@playwright/test";
import { readFileSync, mkdirSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { execSync } from "child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const lockB64 = readFileSync(resolve(root, "public/icons/icon128.png")).toString("base64");
const lockUri = `data:image/png;base64,${lockB64}`;

const html = `<!doctype html><html><head><style>
  * { margin: 0; padding: 0; }
  html, body { width: 128px; height: 128px; background: transparent; }
  .tile {
    width: 128px; height: 128px; border-radius: 28px;
    background: linear-gradient(135deg, #18C2B0 0%, #0E9A8B 100%);
    display: flex; align-items: center; justify-content: center;
  }
  .lock {
    width: 74px; height: 74px; background: #ffffff;
    -webkit-mask: url(${lockUri}) no-repeat center / contain;
    mask: url(${lockUri}) no-repeat center / contain;
  }
</style></head><body><div class="tile"><div class="lock"></div></div></body></html>`;

const outDir = resolve(root, "store-assets");
mkdirSync(outDir, { recursive: true });
const out = resolve(outDir, "store-icon-128.png");

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 128, height: 128 }, deviceScaleFactor: 4 });
await page.setContent(html, { waitUntil: "networkidle" });
await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 128, height: 128 }, omitBackground: true });
await browser.close();

// Downscale the 512px render to a crisp 128x128.
execSync(`sips -z 128 128 "${out}" >/dev/null`);
console.log(`Wrote ${out}`);

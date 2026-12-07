// Generate Chrome Web Store promotional tiles:
//   - small promo tile   440 x 280
//   - marquee promo tile 1400 x 560
// Branded to match store-icon-128.png: teal gradient, the white lock glyph
// (masked from the existing icon so it stays pixel-consistent), the Revoke
// wordmark, and a tagline. Rendered at 2x in headless Chromium and downscaled.
import { chromium } from "@playwright/test";
import { readFileSync, mkdirSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { execSync } from "child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const lockB64 = readFileSync(resolve(root, "public/icons/icon128.png")).toString("base64");
const lockUri = `data:image/png;base64,${lockB64}`;

const outDir = resolve(root, "store-assets");
mkdirSync(outDir, { recursive: true });

// Each tile is a self-contained layout sized to its exact canvas. The lock and
// text scale per-tile so proportions read well at both sizes.
function tileHtml({ w, h, lock, title, tagline, gap, pad, titleSize, tagSize, radius }) {
  return `<!doctype html><html><head><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: ${w}px; height: ${h}px; }
    .tile {
      width: ${w}px; height: ${h}px; overflow: hidden;
      background: linear-gradient(135deg, #18C2B0 0%, #0E9A8B 100%);
      display: flex; align-items: center; justify-content: center; gap: ${gap}px;
      padding: ${pad}px;
      font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    .badge {
      flex: 0 0 auto; width: ${lock + 36}px; height: ${lock + 36}px;
      border-radius: ${radius}px; background: rgba(255,255,255,0.14);
      display: flex; align-items: center; justify-content: center;
    }
    .lock {
      width: ${lock}px; height: ${lock}px; background: #ffffff;
      -webkit-mask: url(${lockUri}) no-repeat center / contain;
      mask: url(${lockUri}) no-repeat center / contain;
    }
    .text { display: flex; flex-direction: column; }
    .title { color: #ffffff; font-size: ${titleSize}px; font-weight: 800; letter-spacing: -0.5px; line-height: 1; }
    .tag { color: rgba(255,255,255,0.92); font-size: ${tagSize}px; font-weight: 500; line-height: 1.3; margin-top: ${Math.round(titleSize * 0.32)}px; max-width: ${Math.round(w * 0.5)}px; }
  </style></head><body>
    <div class="tile">
      <div class="badge"><div class="lock"></div></div>
      <div class="text"><div class="title">${title}</div><div class="tag">${tagline}</div></div>
    </div>
  </body></html>`;
}

const tiles = [
  {
    name: "promo-small-440x280.png", w: 440, h: 280,
    lock: 84, title: "Revoke", tagline: "Audit &amp; revoke third-party app access",
    gap: 22, pad: 28, titleSize: 40, tagSize: 16, radius: 26,
  },
  {
    name: "promo-marquee-1400x560.png", w: 1400, h: 560,
    lock: 200, title: "Revoke", tagline: "See who can access your accounts — and revoke it in one click.",
    gap: 56, pad: 90, titleSize: 104, tagSize: 38, radius: 60,
  },
];

const browser = await chromium.launch();
for (const t of tiles) {
  const page = await browser.newPage({ viewport: { width: t.w, height: t.h }, deviceScaleFactor: 2 });
  await page.setContent(tileHtml(t), { waitUntil: "networkidle" });
  const out = resolve(outDir, t.name);
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: t.w, height: t.h } });
  await page.close();
  execSync(`sips -z ${t.h} ${t.w} "${out}" >/dev/null`); // downscale 2x render to exact size
  console.log(`Wrote ${out}`);
}
await browser.close();

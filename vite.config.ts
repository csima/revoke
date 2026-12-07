import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";
import { renameSync, existsSync, readFileSync, writeFileSync, rmdirSync } from "fs";

// Vite emits the HTML input at its path relative to project root
// (src/sidepanel.html -> dist/src/sidepanel.html). The MV3 manifest, however,
// expects the side panel at dist/sidepanel.html. Move it back to the root so
// `side_panel.default_path: "sidepanel.html"` resolves after a fresh build.
function flattenSidepanelHtml(): Plugin {
  return {
    name: "flatten-sidepanel-html",
    closeBundle() {
      const from = resolve(__dirname, "dist/src/sidepanel.html");
      const to = resolve(__dirname, "dist/sidepanel.html");
      if (existsSync(from)) {
        renameSync(from, to);
        try {
          rmdirSync(resolve(__dirname, "dist/src"));
        } catch { /* not empty */ }
      }
    },
  };
}

// MV3 caches the service worker inside the user-data-dir, so loading a rebuilt
// unpacked extension into an existing profile can keep running stale code. Stamp
// a unique, monotonically increasing build version into dist/manifest.json so
// Chrome treats each build as an update and reloads the worker.
const isRelease = process.env.RELEASE === "1";

function stampBuildVersion(): Plugin {
  return {
    name: "stamp-build-version",
    closeBundle() {
      // Release/store builds keep the semver from public/manifest.json.
      if (isRelease) return;
      const manifestPath = resolve(__dirname, "dist/manifest.json");
      if (!existsSync(manifestPath)) return;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const base = String(manifest.version || "1.0.0").split(".").slice(0, 2).join(".") || "1.0";
      const secs = Math.floor(Date.now() / 1000);
      const hi = Math.floor(secs / 65535) % 65535;
      const lo = secs % 65535;
      manifest.version = `${base}.${hi}.${lo}`;
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    },
  };
}

export default defineConfig({
  plugins: [react(), flattenSidepanelHtml(), stampBuildVersion()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, "src/sidepanel.html"),
        background: resolve(__dirname, "src/background.ts"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name].[ext]",
      },
    },
    target: "esnext",
    minify: isRelease ? "esbuild" : false,
  },
  resolve: {
    alias: { "@": resolve(__dirname, "src") },
  },
});

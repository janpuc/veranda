import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

function swPrecachePlugin(): Plugin {
  return {
    name: "veranda-sw-precache",
    closeBundle() {
      const distDir = path.resolve(__dirname, "dist");
      const swPath = path.join(distDir, "sw.js");
      const assetsDir = path.join(distDir, "assets");
      if (!fs.existsSync(swPath) || !fs.existsSync(assetsDir)) return;

      const assets = fs
        .readdirSync(assetsDir)
        .filter((f) => f.endsWith(".js") || f.endsWith(".css") || f.endsWith(".woff2"))
        .sort()
        .map((f) => `./assets/${f}`);

      const hash = crypto.createHash("sha256").update(assets.join("|")).digest("hex").slice(0, 10);
      let sw = fs.readFileSync(swPath, "utf8");
      sw = sw.replace("__BUILD_HASH__", hash);
      sw = sw.replace("__PRECACHE_ASSETS__", JSON.stringify(assets));
      fs.writeFileSync(swPath, sw, "utf8");
    },
  };
}

function stripLegacyWoffPlugin(): Plugin {
  return {
    name: "veranda-strip-legacy-woff",
    enforce: "pre",
    transform(code, id) {
      const cleanId = id.split("?")[0];
      if (cleanId.includes("@fontsource") && cleanId.endsWith(".css")) {
        return code.replace(/,\s*url\([^)]+\.woff\)\s*format\(['"]woff['"]\)/g, "");
      }
      return null;
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [stripLegacyWoffPlugin(), swPrecachePlugin()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 4096,
    rollupOptions: {
      input: {
        main: "index.html",
      },
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8080",
      "/auth": "http://localhost:8080",
      "/healthz": "http://localhost:8080",
    },
  },
});

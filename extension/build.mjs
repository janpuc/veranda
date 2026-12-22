import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderIconPNG } from "./icon.mjs";

const extDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(extDir, "..");
const webDist = path.join(rootDir, "web", "dist");

if (!fs.existsSync(webDist)) {
  console.error("web/dist does not exist. Run web build first.");
  process.exit(1);
}

for (const target of ["chromium", "firefox", "safari"]) {
  const outDir = path.join(extDir, target);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  copyDir(webDist, outDir, new Set(["sw.js", "manifest.json"]));
  fs.copyFileSync(
    path.join(extDir, `manifest.${target}.json`),
    path.join(outDir, "manifest.json")
  );
  for (const extra of ["background.js", "options.html", "options.js", "rules.json", "go.html", "go.js"]) {
    fs.copyFileSync(path.join(extDir, extra), path.join(outDir, extra));
  }

  // Strip PWA manifest and OpenSearch link tags from extension index.html
  const idxPath = path.join(outDir, "index.html");
  if (fs.existsSync(idxPath)) {
    let html = fs.readFileSync(idxPath, "utf8");
    html = html.replace(/\s*<link rel="manifest"[^>]*>\n?/g, "\n");
    html = html.replace(/\s*<link rel="search"[^>]*>\n?/g, "\n");
    fs.writeFileSync(idxPath, html, "utf8");
  }

  const iconsDir = path.join(outDir, "icons");
  fs.mkdirSync(iconsDir, { recursive: true });
  const sizes = target === "safari" ? [48, 128, 256, 512] : [48, 128];
  for (const sz of sizes) {
    fs.writeFileSync(path.join(iconsDir, `icon-${sz}.png`), renderIconPNG(sz));
  }
  console.log(`Built extension/${target}`);
}

function copyDir(src, dst, skipNames) {
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(dstPath, { recursive: true });
      copyDir(srcPath, dstPath, new Set());
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

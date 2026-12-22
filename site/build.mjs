import fs from "node:fs";
import path from "node:path";
import { renderIconPNG } from "../extension/icon.mjs";

const root = path.resolve(import.meta.dirname, "..");
const srcDir = path.join(root, "site", "src");
const distDir = path.join(root, "site", "dist");
const imagesSrc = path.join(root, "docs", "images");
const iconSrc = path.join(root, "web", "public", "icons", "veranda.svg");

fs.rmSync(distDir, { recursive: true, force: true });
fs.cpSync(srcDir, distDir, { recursive: true });

// Reuse single-source-of-truth screenshots and brand icon without duplicating binaries in git
const distImages = path.join(distDir, "assets", "images");
fs.mkdirSync(distImages, { recursive: true });
for (const file of fs.readdirSync(imagesSrc)) {
  if (file.endsWith(".webp") || file.endsWith(".png")) {
    fs.copyFileSync(path.join(imagesSrc, file), path.join(distImages, file));
  }
}
fs.copyFileSync(iconSrc, path.join(distDir, "assets", "veranda.svg"));
fs.writeFileSync(path.join(distDir, "assets", "icon-48.png"), renderIconPNG(48));

// Prevent GitHub Pages Jekyll processing
fs.writeFileSync(path.join(distDir, ".nojekyll"), "");
console.log("Built site/dist");

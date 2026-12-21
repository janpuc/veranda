import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const extDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(extDir, "..");
const webDist = path.join(rootDir, "web", "dist");

if (!fs.existsSync(webDist)) {
  console.error("web/dist does not exist. Run web build first.");
  process.exit(1);
}

for (const target of ["chromium", "firefox"]) {
  const outDir = path.join(extDir, target);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  copyDir(webDist, outDir, new Set(["sw.js", "manifest.json"]));
  fs.copyFileSync(
    path.join(extDir, `manifest.${target}.json`),
    path.join(outDir, "manifest.json")
  );
  for (const extra of ["background.js", "options.html", "options.js"]) {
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
  fs.writeFileSync(path.join(iconsDir, "icon-48.png"), renderIconPNG(48));
  fs.writeFileSync(path.join(iconsDir, "icon-128.png"), renderIconPNG(128));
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

// Pure-Node PNG encoder for a crisp atmospheric Veranda icon (no external deps)
function renderIconPNG(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      const inBounds = insideRoundedRect(x, y, size, size, radius);
      if (!inBounds) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const nx = x / size;
      const ny = y / size;

      // Sky gradient
      let r = Math.round(23 + ny * 38);
      let g = Math.round(39 + ny * 46);
      let b = Math.round(64 + ny * 46);

      // Soft twilight moon
      const dx = nx - 0.5;
      const dy = ny - 0.41;
      if (dx * dx + dy * dy < 0.023) {
        r = 224;
        g = 234;
        b = 244;
      }

      // Mountain ridge silhouette
      const ridgeY = 0.64 - 0.14 * Math.exp(-Math.pow((nx - 0.54) / 0.18, 2)) - 0.08 * Math.exp(-Math.pow((nx - 0.22) / 0.14, 2));
      if (ny > ridgeY) {
        r = 14;
        g = 23;
        b = 36;
      }
      if (ny > 0.76 + 0.02 * Math.sin(nx * 6.28)) {
        r = 8;
        g = 14;
        b = 22;
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, w, h, r) {
  const cx = x < r ? r : x > w - 1 - r ? w - 1 - r : x;
  const cy = y < r ? r : y > h - 1 - r ? h - 1 - r : y;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = crc32(Buffer.concat([typeBuf, data]));
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

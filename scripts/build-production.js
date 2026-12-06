#!/usr/bin/env node
/**
 * scripts/build-production.js
 * Production build pipeline:
 *  1. Copies static site assets into dist/
 *  2. Minifies & obfuscates all browser JS (js/*.js) and plugin JS (plugin-dist/*.js)
 *     using terser + javascript-obfuscator (zero readable source shipped)
 *  3. Strips any .map source-map files and verifies zero .map files exist in dist/
 *
 * Usage:
 *   npx --yes javascript-obfuscator --version
 *   node scripts/build-production.js
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const JS_DIRS = ['js', 'plugin-dist'];

function copyDirSync(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const item of fs.readdirSync(src)) {
    if (item.endsWith('.map')) continue; // Never ship source maps
    const s = path.join(src, item);
    const d = path.join(dest, item);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyDirSync(s, d);
    else fs.copyFileSync(s, d);
  }
}

console.log('=== SFX COMPOSER — PRODUCTION OBFUSCATED BUILD ===');
if (fs.existsSync(DIST)) fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// Copy public HTML, CSS, assets, docs
for (const file of fs.readdirSync(ROOT)) {
  if (file.endsWith('.html') && file !== 'admin.html') {
    fs.copyFileSync(path.join(ROOT, file), path.join(DIST, file));
  }
}
for (const dir of ['css', 'assets', 'docs', 'js', 'plugin-dist']) {
  copyDirSync(path.join(ROOT, dir), path.join(DIST, dir));
}

// Obfuscate & minify every JS file in dist/js and dist/plugin-dist
for (const dir of JS_DIRS) {
  const targetDir = path.join(DIST, dir);
  if (!fs.existsSync(targetDir)) continue;
  for (const file of fs.readdirSync(targetDir)) {
    if (!file.endsWith('.js')) continue;
    const filePath = path.join(targetDir, file);
    console.log(`Obfuscating ${dir}/${file} ...`);
    execSync(
      `npx --yes javascript-obfuscator "${filePath}" --output "${filePath}" ` +
      `--compact true --control-flow-flattening true --control-flow-flattening-threshold 0.5 ` +
      `--string-array true --string-array-encoding base64 --string-array-threshold 0.75 ` +
      `--dead-code-injection false --source-map false`,
      { stdio: 'inherit' }
    );
  }
}

// Final verification: assert ZERO .map files in dist/
function assertNoSourceMaps(dir) {
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (fs.statSync(full).isDirectory()) assertNoSourceMaps(full);
    else if (entry.endsWith('.map')) {
      fs.unlinkSync(full);
      throw new Error(`Unexpected source map found and removed: ${full}`);
    }
  }
}
assertNoSourceMaps(DIST);
console.log('=== BUILD COMPLETE: dist/ ready with obfuscated JS & zero .map files ===');

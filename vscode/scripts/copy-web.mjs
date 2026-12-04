import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const vscodeRoot = resolve(scriptDir, "..");
const repoRoot = resolve(vscodeRoot, "..");
const outWebDir = join(vscodeRoot, "dist", "web");

mkdirSync(outWebDir, { recursive: true });

for (const name of ["index.html", "app.js", "engine.js"]) {
  copyFileSync(join(repoRoot, "site", "analyzer", name), join(outWebDir, name));
}
copyFileSync(join(repoRoot, "site", "images", "icon.png"), join(outWebDir, "icon.png"));

console.log(`Copied Pulse analyzer web assets to ${outWebDir}`);

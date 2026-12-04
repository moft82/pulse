import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(scriptDir, "..");
const repoRoot = resolve(cliRoot, "..");
const outWebDir = join(cliRoot, "dist", "web");

mkdirSync(outWebDir, { recursive: true });

for (const name of ["index.html", "app.js", "engine.js"]) {
  copyFileSync(join(repoRoot, "site", "analyzer", name), join(outWebDir, name));
}
copyFileSync(join(repoRoot, "site", "images", "icon.png"), join(outWebDir, "icon.png"));

const binPath = join(cliRoot, "dist", "cli.js");
if (existsSync(binPath)) {
  chmodSync(binPath, 0o755);
}

console.log(`Copied Pulse analyzer web assets to ${outWebDir}`);

import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FAMILIES, type Family } from "../shared/model";
import { readJson } from "./json-file";
import { dataDir, paseoHome } from "./paths";

export interface Command {
  command: string;
  prefix: string[];
}

const CONFIG_KEYS: Record<Family, readonly string[]> = {
  claude: ["claude"],
  codex: ["codex"],
  agy: ["antigravity", "agy"],
  grok: ["grok"],
};

const DEFAULT_BIN: Record<Family, string> = {
  claude: "claude",
  codex: "codex",
  agy: "agy",
  grok: "grok",
};

const CACHE_MS = 60_000;
let cache: { at: number; value: Record<string, Command> } | null = null;
let linkedCliPaths: Record<string, string> = {};

export function setLinkedCliPaths(paths: Record<string, string>): void {
  linkedCliPaths = { ...paths };
}

export function clearProviderCommandCache(): void {
  cache = null;
}

export async function readConfiguredProviderCommand(provider: Family): Promise<Command | null> {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const value: Record<string, Command> = {};
    try {
      const config = (await readJson(join(paseoHome(), "config.json"))) as
        | { agents?: { providers?: Record<string, { command?: unknown }> } }
        | undefined;
      for (const family of FAMILIES) {
        for (const key of CONFIG_KEYS[family]) {
          const command = config?.agents?.providers?.[key]?.command;
          if (Array.isArray(command) && typeof command[0] === "string" && command.every((part) => typeof part === "string")) {
            value[family] = { command: command[0], prefix: command.slice(1) as string[] };
            break;
          }
        }
      }
    } catch {
      // Unreadable config: fall back to linked paths / PATH lookups.
    }
    cache = { at: Date.now(), value };
  }
  return cache.value[provider] ?? null;
}

export async function providerCommand(provider: Family): Promise<Command> {
  const configured = await readConfiguredProviderCommand(provider);
  if (configured) return configured;
  const linked = linkedCliPaths[provider];
  if (typeof linked === "string" && linked.trim()) {
    return { command: linked.trim(), prefix: [] };
  }
  return { command: DEFAULT_BIN[provider], prefix: [] };
}

let browserShim: Promise<string | null> | null = null;

export function browserCaptureScript(): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  browserShim ??= (async () => {
    const directory = join(dataDir(), "bin");
    const path = join(directory, "capture-url");
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(
        path,
        '#!/bin/sh\n[ -n "$PASEO_ACCOUNTS_BROWSER_OUT" ] && printf \'%s\\n\' "$1" > "$PASEO_ACCOUNTS_BROWSER_OUT"\nexit 0\n',
        { mode: 0o700 },
      );
      await chmod(path, 0o700);
      return path;
    } catch (error) {
      console.warn("[paseo-pulse] could not create browser shim", error instanceof Error ? error.message : error);
      return null;
    }
  })();
  return browserShim;
}

let quietOpen: Promise<string | null> | null = null;

export function quietBrowserDir(): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  quietOpen ??= (async () => {
    const directory = join(dataDir(), "bin", "quiet-open");
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      for (const name of ["open", "xdg-open"]) {
        await writeFile(join(directory, name), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
        await chmod(join(directory, name), 0o700);
      }
      return directory;
    } catch (error) {
      console.warn("[paseo-pulse] could not create quiet browser dir", error instanceof Error ? error.message : error);
      return null;
    }
  })();
  return quietOpen;
}

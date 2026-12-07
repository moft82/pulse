import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  CLI_TOOL_BIN,
  CLI_TOOL_DOCS,
  CLI_TOOL_IDS,
  CLI_TOOL_LABEL,
  type CliEnvironmentSummary,
  type CliInstallJob,
  type CliInstallMethodId,
  type CliInstallOption,
  type CliJobAction,
  type CliToolId,
  type CliToolStatus,
} from "../shared/cli-tools";
import { FAMILIES, type Family } from "../shared/model";
import {
  clearProviderCommandCache,
  readConfiguredProviderCommand,
  setLinkedCliPaths,
  type Command,
} from "./binaries";
import { run, stripAnsi, type RunResult } from "./process";

const PROBE_TIMEOUT_MS = 8_000;
const UPDATE_CHECK_TTL_MS = 15 * 60_000;
const UPDATE_FETCH_TIMEOUT_MS = 4_000;
const GROK_CHECK_TIMEOUT_MS = 6_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_MAX_LOG_LINES = 80;
const DEFAULT_MAX_JOBS = 20;
const MAX_VERSION_LEN = 80;

const SEMVER_RE = /\b(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;

const NPM_LATEST_URL: Partial<Record<CliToolId, string>> = {
  claude: "https://registry.npmjs.org/@anthropic-ai/claude-code/latest",
  codex: "https://registry.npmjs.org/@openai/codex/latest",
  ocx: "https://registry.npmjs.org/@bitkyc08/opencodex/latest",
};

export function extractSemver(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = SEMVER_RE.exec(stripAnsi(raw));
  if (!match) return null;
  return match[4] ? `${match[1]}.${match[2]}.${match[3]}-${match[4]}` : `${match[1]}.${match[2]}.${match[3]}`;
}

interface ParsedSemver {
  nums: [number, number, number];
  pre: string[];
}

function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  const clean = extractSemver(raw);
  if (!clean) return null;
  const dash = clean.indexOf("-");
  const core = dash >= 0 ? clean.slice(0, dash) : clean;
  const preStr = dash >= 0 ? clean.slice(dash + 1) : "";
  const parts = core.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return {
    nums: [parts[0]!, parts[1]!, parts[2]!],
    pre: preStr ? preStr.split(".") : [],
  };
}

/** Returns true if `latestRaw` > `currentRaw`, false if <=, or null if either cannot be parsed. */
export function isNewerSemver(
  latestRaw: string | null | undefined,
  currentRaw: string | null | undefined,
): boolean | null {
  const lat = parseSemver(latestRaw);
  const cur = parseSemver(currentRaw);
  if (!lat || !cur) return null;
  for (let i = 0; i < 3; i += 1) {
    if (lat.nums[i]! !== cur.nums[i]!) return lat.nums[i]! > cur.nums[i]!;
  }
  if (lat.pre.length === 0 && cur.pre.length === 0) return false;
  if (lat.pre.length === 0) return true;
  if (cur.pre.length === 0) return false;
  const maxLen = Math.max(lat.pre.length, cur.pre.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = lat.pre[i];
    const b = cur.pre[i];
    if (a === undefined) return false;
    if (b === undefined) return true;
    const aNum = /^\d+$/.test(a);
    const bNum = /^\d+$/.test(b);
    if (aNum && bNum) {
      const diff = Number.parseInt(a, 10) - Number.parseInt(b, 10);
      if (diff !== 0) return diff > 0;
    } else if (a !== b) {
      return a > b;
    }
  }
  return false;
}

async function defaultFetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export type ProbeRunner = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) => Promise<RunResult>;

export type InstallerSpawner = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => ChildProcess;

export interface CliManagerOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  getLinkedPaths?: () => Record<string, string>;
  saveLinkedPath?: (toolId: CliToolId, resolvedPath: string | null) => Promise<void>;
  onToolReady?: (toolId: CliToolId) => Promise<void>;
  getConfiguredCommand?: (family: Family) => Promise<Command | null>;
  clearConfigCache?: () => void;
  isExecutable?: (filePath: string) => Promise<boolean>;
  readRealPath?: (filePath: string) => Promise<string | null>;
  listSubdirs?: (dir: string) => Promise<string[]>;
  runProbe?: ProbeRunner;
  spawnInstaller?: InstallerSpawner;
  fetchJson?: (url: string, timeoutMs: number) => Promise<unknown>;
  installTimeoutMs?: number;
  maxLogLines?: number;
  maxJobHistory?: number;
}

interface PackageManagerBins {
  npmPath: string | null;
  brewPath: string | null;
  curlPath: string | null;
}

interface InternalJob {
  view: CliInstallJob;
  child: ChildProcess | null;
  cancelRequested: boolean;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
}

function isFamilyId(toolId: CliToolId): toolId is Family {
  return (FAMILIES as readonly string[]).includes(toolId);
}

function pathDelimiter(platform: NodeJS.Platform): string {
  return platform === "win32" ? ";" : delimiter;
}

export function getEnvPathValue(env: NodeJS.ProcessEnv): string {
  return env.PATH ?? env.Path ?? env.path ?? "";
}

export function splitPathDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const raw = getEnvPathValue(env);
  const sep = pathDelimiter(platform);
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const part of raw.split(sep)) {
    const clean = part.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    dirs.push(clean);
  }
  return dirs;
}

export function buildAugmentedEnv(
  baseEnv: NodeJS.ProcessEnv,
  prependDirs: readonly string[],
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv };
  const sep = pathDelimiter(platform);
  const existing = splitPathDirs(baseEnv, platform);
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const d of [...prependDirs, ...existing]) {
    const clean = d.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    merged.push(clean);
  }
  const joined = merged.join(sep);
  next.PATH = joined;
  if ("Path" in next) next.Path = joined;
  return next;
}

function compareSemverDesc(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

async function defaultListSubdirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function defaultIsExecutable(filePath: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    await access(filePath, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function collectExtraSearchDirs(
  homeDir: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  listSubdirs: (dir: string) => Promise<string[]> = defaultListSubdirs,
): Promise<string[]> {
  const dirs: string[] = [];
  if (platform === "win32") {
    if (env.APPDATA) dirs.push(join(env.APPDATA, "npm"));
    dirs.push(join(homeDir, ".local", "bin"));
    if (env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, "Volta", "bin"));
    dirs.push(join(homeDir, ".bun", "bin"));
  } else {
    dirs.push(
      join(homeDir, ".local", "bin"),
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      join(homeDir, ".npm-global", "bin"),
      join(homeDir, ".npm", "bin"),
      join(homeDir, ".volta", "bin"),
      join(homeDir, ".bun", "bin"),
      join(homeDir, ".asdf", "shims"),
      join(homeDir, ".mise", "shims"),
      join(homeDir, ".local", "share", "mise", "shims"),
    );
    const nvmVersions = (await listSubdirs(join(homeDir, ".nvm", "versions", "node")))
      .sort(compareSemverDesc)
      .slice(0, 5);
    for (const v of nvmVersions) {
      dirs.push(join(homeDir, ".nvm", "versions", "node", v, "bin"));
    }
    const fnmVersions = (await listSubdirs(join(homeDir, ".fnm", "node-versions")))
      .sort(compareSemverDesc)
      .slice(0, 5);
    for (const v of fnmVersions) {
      dirs.push(join(homeDir, ".fnm", "node-versions", v, "installation", "bin"));
    }
  }
  const seen = new Set<string>();
  return dirs.filter((d) => {
    if (!d || seen.has(d)) return false;
    seen.add(d);
    return true;
  });
}

function candidateFilenames(binName: string, platform: NodeJS.Platform): string[] {
  if (platform !== "win32") return [binName];
  if (/\.(cmd|exe|bat)$/i.test(binName)) return [binName];
  return [`${binName}.cmd`, `${binName}.exe`, `${binName}.bat`, binName];
}

async function findBinaryInDirs(
  binName: string,
  dirs: readonly string[],
  platform: NodeJS.Platform,
  isExec: (p: string) => Promise<boolean>,
): Promise<string | null> {
  if (!binName) return null;
  if (binName.includes("/") || binName.includes("\\")) {
    return (await isExec(binName)) ? binName : null;
  }
  const names = candidateFilenames(binName, platform);
  for (const dir of dirs) {
    for (const name of names) {
      const full = join(dir, name);
      if (await isExec(full)) return full;
    }
  }
  return null;
}

export function extractVersionLine(stdout: string, stderr: string): string | null {
  const combined = stripAnsi(`${stdout}\n${stderr}`);
  for (const rawLine of combined.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    return line.length > MAX_VERSION_LEN ? `${line.slice(0, MAX_VERSION_LEN - 1)}…` : line;
  }
  return null;
}

export function buildInstallOptions(
  toolId: CliToolId,
  platform: NodeJS.Platform,
  bins: { npm: boolean; brew: boolean },
): CliInstallOption[] {
  switch (toolId) {
    case "claude": {
      const opts: CliInstallOption[] = [];
      if (platform === "darwin" && bins.brew) {
        opts.push({
          method: "brew_cask",
          label: "Homebrew Cask (macOS)",
          command: "brew install --cask claude-code",
          executable: true,
          recommended: true,
          note: null,
        });
      }
      if (bins.npm) {
        opts.push({
          method: "npm",
          label: "npm Global Package",
          command: "npm install -g @anthropic-ai/claude-code",
          executable: true,
          recommended: !(platform === "darwin" && bins.brew),
          note: null,
        });
      }
      opts.push({
        method: "manual",
        label: platform === "win32" ? "Official PowerShell Installer" : "Official Native Installer (Copy & Run)",
        command:
          platform === "win32"
            ? "irm https://claude.ai/install.ps1 | iex"
            : "curl -fsSL https://claude.ai/install.sh | bash",
        executable: false,
        recommended: !bins.npm && !(platform === "darwin" && bins.brew),
        note: "Shell installers run interactively in your terminal rather than directly from the daemon.",
      });
      return opts;
    }
    case "codex": {
      const opts: CliInstallOption[] = [];
      if (bins.npm) {
        opts.push({
          method: "npm",
          label: "npm Global Package",
          command: "npm install -g @openai/codex",
          executable: true,
          recommended: true,
          note: null,
        });
      }
      if (platform === "darwin" && bins.brew) {
        opts.push({
          method: "brew_cask",
          label: "Homebrew Cask (macOS)",
          command: "brew install --cask codex",
          executable: true,
          recommended: !bins.npm,
          note: null,
        });
      }
      if (opts.length === 0) {
        opts.push({
          method: "manual",
          label: "Install via npm (Manual)",
          command: "npm install -g @openai/codex",
          executable: false,
          recommended: true,
          note: "Install Node.js/npm or Homebrew on this machine first, then run the command above.",
        });
      }
      return opts;
    }
    case "ocx": {
      if (bins.npm) {
        return [
          {
            method: "npm",
            label: "npm Global Package",
            command: "npm install -g @bitkyc08/opencodex",
            executable: true,
            recommended: true,
            note: "Provides `ocx` proxy & `~/.opencodex/usage.jsonl` telemetry.",
          },
        ];
      }
      return [
        {
          method: "manual",
          label: "Install via npm (Manual)",
          command: "npm install -g @bitkyc08/opencodex",
          executable: false,
          recommended: true,
          note: "Node.js / npm was not detected on this host. Install Node.js first, then run this command.",
        },
      ];
    }
    case "agy":
      return [
        {
          method: "manual",
          label: "Official Antigravity CLI Setup",
          command: "agy --version",
          executable: false,
          recommended: true,
          note: "Install Antigravity from antigravity.google (and link `~/.local/bin/agy`), then click Re-scan.",
        },
      ];
    case "grok":
      return [
        {
          method: "manual",
          label: "Official Grok CLI Setup",
          command: "grok --version",
          executable: false,
          recommended: true,
          note: "Follow official xAI docs to install the `grok` binary into your PATH, then click Re-scan.",
        },
      ];
  }
}

export function resolveInstallCommand(
  toolId: CliToolId,
  method: CliInstallMethodId,
  platform: NodeJS.Platform,
  pkgBins: { npmPath: string | null; brewPath: string | null },
): { command: string; args: string[]; display: string } {
  if (method === "manual") {
    throw new Error(`Install method "manual" cannot be executed directly by the daemon.`);
  }
  if (toolId === "agy" || toolId === "grok") {
    throw new Error(`${CLI_TOOL_LABEL[toolId]} supports guided/manual installation only.`);
  }
  if (toolId === "claude") {
    if (method === "brew_cask") {
      if (platform !== "darwin" || !pkgBins.brewPath) {
        throw new Error("Homebrew Cask install is only available on macOS with brew installed.");
      }
      return {
        command: pkgBins.brewPath,
        args: ["install", "--cask", "claude-code"],
        display: "brew install --cask claude-code",
      };
    }
    if (method === "npm") {
      if (!pkgBins.npmPath) throw new Error("npm was not found on this machine.");
      return {
        command: pkgBins.npmPath,
        args: ["install", "-g", "@anthropic-ai/claude-code"],
        display: "npm install -g @anthropic-ai/claude-code",
      };
    }
  }
  if (toolId === "codex") {
    if (method === "npm") {
      if (!pkgBins.npmPath) throw new Error("npm was not found on this machine.");
      return {
        command: pkgBins.npmPath,
        args: ["install", "-g", "@openai/codex"],
        display: "npm install -g @openai/codex",
      };
    }
    if (method === "brew_cask") {
      if (platform !== "darwin" || !pkgBins.brewPath) {
        throw new Error("Homebrew Cask install is only available on macOS with brew installed.");
      }
      return {
        command: pkgBins.brewPath,
        args: ["install", "--cask", "codex"],
        display: "brew install --cask codex",
      };
    }
  }
  if (toolId === "ocx" && method === "npm") {
    if (!pkgBins.npmPath) throw new Error("npm was not found on this machine.");
    return {
      command: pkgBins.npmPath,
      args: ["install", "-g", "@bitkyc08/opencodex"],
      display: "npm install -g @bitkyc08/opencodex",
    };
  }
  throw new Error(`Unsupported install method "${method}" for ${CLI_TOOL_LABEL[toolId]}.`);
}

export function buildUpdateOptions(
  toolId: CliToolId,
  platform: NodeJS.Platform,
  bins: { npm: boolean; brew: boolean },
  resolvedPath: string | null,
  realTargetPath: string | null = resolvedPath,
): CliInstallOption[] {
  if (!resolvedPath) return [];
  const targetNorm = (realTargetPath ?? resolvedPath).replace(/\\/g, "/");

  switch (toolId) {
    case "claude": {
      const isNpm = targetNorm.includes("/node_modules/@anthropic-ai/claude-code");
      const isBrew = targetNorm.includes("/Caskroom/claude-code");
      const opts: CliInstallOption[] = [
        {
          method: "self_update",
          label: "Claude Built-in Updater",
          command: "claude update",
          executable: true,
          recommended: !isNpm && !isBrew,
          note: "Runs Claude Code's built-in updater (`claude update`).",
        },
      ];
      if (bins.npm) {
        opts.push({
          method: "npm",
          label: "npm Global Update",
          command: "npm install -g @anthropic-ai/claude-code@latest",
          executable: true,
          recommended: isNpm,
          note: null,
        });
      }
      if (platform === "darwin" && bins.brew) {
        opts.push({
          method: "brew_cask",
          label: "Homebrew Cask Upgrade",
          command: "brew upgrade --cask claude-code",
          executable: true,
          recommended: isBrew,
          note: null,
        });
      }
      return opts.sort((a, b) => Number(b.recommended) - Number(a.recommended));
    }
    case "codex": {
      const isNpm = targetNorm.includes("/node_modules/@openai/codex");
      const isBrew = targetNorm.includes("/Caskroom/codex");
      const opts: CliInstallOption[] = [
        {
          method: "self_update",
          label: "Codex Built-in Updater",
          command: "codex update",
          executable: true,
          recommended: !isNpm && !isBrew,
          note: "Runs Codex CLI's built-in updater (`codex update`).",
        },
      ];
      if (bins.npm) {
        opts.push({
          method: "npm",
          label: "npm Global Update",
          command: "npm install -g @openai/codex@latest",
          executable: true,
          recommended: isNpm,
          note: null,
        });
      }
      if (platform === "darwin" && bins.brew) {
        opts.push({
          method: "brew_cask",
          label: "Homebrew Cask Upgrade",
          command: "brew upgrade --cask codex",
          executable: true,
          recommended: isBrew,
          note: null,
        });
      }
      return opts.sort((a, b) => Number(b.recommended) - Number(a.recommended));
    }
    case "agy":
      return [
        {
          method: "self_update",
          label: "Antigravity Built-in Updater",
          command: "agy update",
          executable: true,
          recommended: true,
          note: "Runs `agy update` directly on your local binary.",
        },
      ];
    case "grok":
      return [
        {
          method: "self_update",
          label: "Grok Built-in Updater",
          command: "grok update",
          executable: true,
          recommended: true,
          note: "Runs `grok update` directly on your local binary.",
        },
      ];
    case "ocx":
      if (bins.npm) {
        return [
          {
            method: "npm",
            label: "npm Global Update",
            command: "npm install -g @bitkyc08/opencodex@latest",
            executable: true,
            recommended: true,
            note: null,
          },
        ];
      }
      return [
        {
          method: "manual",
          label: "Update via npm (Manual)",
          command: "npm install -g @bitkyc08/opencodex@latest",
          executable: false,
          recommended: true,
          note: "npm was not detected on this machine.",
        },
      ];
  }
}

export function resolveUpdateCommand(
  toolId: CliToolId,
  method: CliInstallMethodId,
  platform: NodeJS.Platform,
  pkgBins: { npmPath: string | null; brewPath: string | null },
  resolvedPath: string | null,
): { command: string; args: string[]; display: string } {
  if (method === "manual") {
    throw new Error(`Update method "manual" cannot be executed directly by the daemon.`);
  }
  if (method === "self_update") {
    if (toolId === "ocx") {
      throw new Error(`${CLI_TOOL_LABEL.ocx} updates via npm rather than a built-in self-updater.`);
    }
    const cleanBin = resolvedPath?.trim();
    if (!cleanBin || /[\r\n\0]/.test(cleanBin)) {
      throw new Error(`${CLI_TOOL_LABEL[toolId]} binary path was not found; install it first.`);
    }
    return {
      command: cleanBin,
      args: ["update"],
      display: `${CLI_TOOL_BIN[toolId]} update`,
    };
  }
  if (toolId === "agy" || toolId === "grok") {
    throw new Error(`${CLI_TOOL_LABEL[toolId]} only supports built-in self-update (\`${CLI_TOOL_BIN[toolId]} update\`).`);
  }
  if (toolId === "claude") {
    if (method === "npm") {
      if (!pkgBins.npmPath) throw new Error("npm was not found on this machine.");
      return {
        command: pkgBins.npmPath,
        args: ["install", "-g", "@anthropic-ai/claude-code@latest"],
        display: "npm install -g @anthropic-ai/claude-code@latest",
      };
    }
    if (method === "brew_cask") {
      if (platform !== "darwin" || !pkgBins.brewPath) {
        throw new Error("Homebrew Cask upgrade is only available on macOS with brew installed.");
      }
      return {
        command: pkgBins.brewPath,
        args: ["upgrade", "--cask", "claude-code"],
        display: "brew upgrade --cask claude-code",
      };
    }
  }
  if (toolId === "codex") {
    if (method === "npm") {
      if (!pkgBins.npmPath) throw new Error("npm was not found on this machine.");
      return {
        command: pkgBins.npmPath,
        args: ["install", "-g", "@openai/codex@latest"],
        display: "npm install -g @openai/codex@latest",
      };
    }
    if (method === "brew_cask") {
      if (platform !== "darwin" || !pkgBins.brewPath) {
        throw new Error("Homebrew Cask upgrade is only available on macOS with brew installed.");
      }
      return {
        command: pkgBins.brewPath,
        args: ["upgrade", "--cask", "codex"],
        display: "brew upgrade --cask codex",
      };
    }
  }
  if (toolId === "ocx" && method === "npm") {
    if (!pkgBins.npmPath) throw new Error("npm was not found on this machine.");
    return {
      command: pkgBins.npmPath,
      args: ["install", "-g", "@bitkyc08/opencodex@latest"],
      display: "npm install -g @bitkyc08/opencodex@latest",
    };
  }
  throw new Error(`Unsupported update method "${method}" for ${CLI_TOOL_LABEL[toolId]}.`);
}

function summarizeFailure(result: RunResult, fallback: string): string {
  const detail = extractVersionLine(result.stderr, result.stdout);
  if (result.timedOut) return "Version check timed out";
  return detail ?? fallback;
}

/**
 * Host CLI Doctor & Whitelisted Installer for Pulse:
 * - Scans daemon PATH and standard local/nvm/homebrew/volta/npm directories
 * - Detects Ready, Outside-PATH (one-click linkable), and Missing CLIs (`claude`, `codex`, `agy`, `grok`, `ocx`)
 * - Executes ONLY static allowlisted npm/Homebrew installs when explicitly confirmed
 */
export class CliManager {
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly homeDir: string;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly getLinkedPaths: () => Record<string, string>;
  private readonly saveLinkedPath: (toolId: CliToolId, resolvedPath: string | null) => Promise<void>;
  private readonly onToolReady: (toolId: CliToolId) => Promise<void>;
  private readonly getConfiguredCommand: (family: Family) => Promise<Command | null>;
  private readonly clearConfigCache: () => void;
  private readonly isExec: (filePath: string) => Promise<boolean>;
  private readonly readRealPath: (filePath: string) => Promise<string | null>;
  private readonly listSubdirs: (dir: string) => Promise<string[]>;
  private readonly runProbe: ProbeRunner;
  private readonly spawnInstaller: InstallerSpawner;
  private readonly fetchJson: (url: string, timeoutMs: number) => Promise<unknown>;
  private readonly installTimeoutMs: number;
  private readonly maxLogLines: number;
  private readonly maxJobHistory: number;

  private readonly jobs = new Map<string, InternalJob>();
  private readonly updateCheckCache = new Map<
    CliToolId,
    { at: number; currentVersion: string | null; result: { latestVersion: string | null; updateAvailable: boolean | null } }
  >();
  private summary: CliEnvironmentSummary;
  private pkgBins: PackageManagerBins = { npmPath: null, brewPath: null, curlPath: null };
  private cachedSearchDirs: string[] = [];

  constructor(options: CliManagerOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.homeDir = options.homeDir ?? homedir();
    this.baseEnv = options.env ?? process.env;
    this.getLinkedPaths = options.getLinkedPaths ?? (() => ({}));
    this.saveLinkedPath = options.saveLinkedPath ?? (async () => undefined);
    this.onToolReady = options.onToolReady ?? (async () => undefined);
    this.getConfiguredCommand = options.getConfiguredCommand ?? readConfiguredProviderCommand;
    this.clearConfigCache = options.clearConfigCache ?? clearProviderCommandCache;
    this.isExec = options.isExecutable ?? ((p) => defaultIsExecutable(p, this.platform));
    this.readRealPath = options.readRealPath ?? ((p) => realpath(p).catch(() => null));
    this.listSubdirs = options.listSubdirs ?? defaultListSubdirs;
    this.runProbe = options.runProbe ?? ((cmd, args, env, timeoutMs) => run(cmd, args, { env, timeoutMs }));
    this.spawnInstaller =
      options.spawnInstaller ??
      ((cmd, args, env) => spawn(cmd, [...args], { env, stdio: ["ignore", "pipe", "pipe"] }));
    this.fetchJson = options.fetchJson ?? defaultFetchJson;
    this.installTimeoutMs = options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;
    this.maxLogLines = options.maxLogLines ?? DEFAULT_MAX_LOG_LINES;
    this.maxJobHistory = options.maxJobHistory ?? DEFAULT_MAX_JOBS;

    this.summary = {
      platform: this.platform,
      arch: this.arch,
      packageManagers: { npm: false, brew: false, curl: false },
      tools: [],
      jobs: [],
      scannedAt: null,
    };
  }

  currentSummary(): CliEnvironmentSummary {
    return {
      ...this.summary,
      jobs: this.listJobs(),
    };
  }

  /**
   * Resolves the preferred executable and augmented PATH environment for a managed CLI tool
   * (so shebang scripts like `#!/usr/bin/env node` find `node` under minimal daemon PATHs).
   */
  resolveToolExecution(toolId: CliToolId): { command: string; env: NodeJS.ProcessEnv; found: boolean } {
    const linked = this.getLinkedPaths()[toolId]?.trim();
    const scanned = this.summary.tools.find((t) => t.id === toolId);
    let command: string;
    let found: boolean;
    if (linked) {
      command = linked;
      found = true;
    } else if (scanned && (scanned.status === "ready" || scanned.status === "outside_path") && scanned.resolvedPath) {
      command = scanned.resolvedPath;
      found = true;
    } else if (scanned && scanned.status === "missing") {
      command = CLI_TOOL_BIN[toolId];
      found = false;
    } else {
      command = CLI_TOOL_BIN[toolId];
      found = true;
    }
    const prepend = [
      isAbsolute(command) ? dirname(command) : "",
      dirname(process.execPath),
      ...this.cachedSearchDirs,
    ].filter(Boolean);
    return {
      command,
      env: buildAugmentedEnv(this.baseEnv, prepend, this.platform),
      found,
    };
  }

  private listJobs(): CliInstallJob[] {
    return [...this.jobs.values()]
      .map((j) => ({ ...j.view, logs: [...j.view.logs] }))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  private pruneJobs(): void {
    const ordered = [...this.jobs.values()].sort((a, b) => b.view.startedAt.localeCompare(a.view.startedAt));
    for (let i = this.maxJobHistory; i < ordered.length; i += 1) {
      const job = ordered[i]!;
      if (job.view.status !== "running") {
        this.jobs.delete(job.view.id);
      }
    }
  }

  async scan(options: { forceUpdateCheck?: boolean } = {}): Promise<CliEnvironmentSummary> {
    this.clearConfigCache();
    const pathDirs = splitPathDirs(this.baseEnv, this.platform);
    const extraAll = await collectExtraSearchDirs(this.homeDir, this.platform, this.baseEnv, this.listSubdirs);
    const pathSet = new Set(pathDirs);
    const extraDirs = extraAll.filter((d) => !pathSet.has(d));
    const allDirs = [...pathDirs, ...extraDirs];
    this.cachedSearchDirs = allDirs;

    const [npmPath, brewPath, curlPath] = await Promise.all([
      findBinaryInDirs("npm", allDirs, this.platform, this.isExec),
      this.platform === "win32"
        ? Promise.resolve<string | null>(null)
        : findBinaryInDirs("brew", allDirs, this.platform, this.isExec),
      findBinaryInDirs("curl", allDirs, this.platform, this.isExec),
    ]);
    this.pkgBins = { npmPath, brewPath, curlPath };

    const installFlags = {
      npm: Boolean(npmPath),
      brew: Boolean(brewPath),
    };
    const linkedMap = this.getLinkedPaths();
    const checkedAt = new Date().toISOString();

    const tools = await Promise.all(
      CLI_TOOL_IDS.map((toolId) =>
        this.probeTool(toolId, {
          pathDirs,
          extraDirs,
          allDirs,
          linkedPath: linkedMap[toolId],
          installFlags,
          checkedAt,
          forceUpdateCheck: Boolean(options.forceUpdateCheck),
        }),
      ),
    );

    this.summary = {
      platform: this.platform,
      arch: this.arch,
      packageManagers: {
        npm: Boolean(npmPath),
        brew: Boolean(brewPath),
        curl: Boolean(curlPath),
      },
      tools,
      jobs: this.listJobs(),
      scannedAt: checkedAt,
    };
    return this.currentSummary();
  }

  private async probeTool(
    toolId: CliToolId,
    ctx: {
      pathDirs: readonly string[];
      extraDirs: readonly string[];
      allDirs: readonly string[];
      linkedPath: string | undefined;
      installFlags: { npm: boolean; brew: boolean };
      checkedAt: string;
      forceUpdateCheck: boolean;
    },
  ): Promise<CliToolStatus> {
    const base = await this.detectToolBase(toolId, ctx);
    if (base.status === "missing") {
      return {
        ...base,
        updateOptions: [],
        latestVersion: null,
        updateAvailable: null,
      };
    }

    const checkEnv = base.resolvedPath
      ? buildAugmentedEnv(this.baseEnv, [dirname(base.resolvedPath), ...ctx.allDirs], this.platform)
      : buildAugmentedEnv(this.baseEnv, ctx.allDirs, this.platform);

    const [realTarget, updateCheck] = await Promise.all([
      base.resolvedPath ? this.readRealPath(base.resolvedPath).catch(() => null) : Promise.resolve(null),
      this.checkToolUpdate(
        toolId,
        base.version,
        base.resolvedPath,
        checkEnv,
        ctx.forceUpdateCheck,
      ),
    ]);

    return {
      ...base,
      updateOptions: buildUpdateOptions(toolId, this.platform, ctx.installFlags, base.resolvedPath, realTarget),
      latestVersion: updateCheck.latestVersion,
      updateAvailable: updateCheck.updateAvailable,
    };
  }

  private async checkToolUpdate(
    toolId: CliToolId,
    currentVersion: string | null,
    resolvedPath: string | null,
    checkEnv: NodeJS.ProcessEnv,
    force: boolean,
  ): Promise<{ latestVersion: string | null; updateAvailable: boolean | null }> {
    const now = Date.now();
    const cached = this.updateCheckCache.get(toolId);
    if (!force && cached && now - cached.at < UPDATE_CHECK_TTL_MS && cached.currentVersion === currentVersion) {
      return cached.result;
    }

    try {
      let result: { latestVersion: string | null; updateAvailable: boolean | null } = {
        latestVersion: null,
        updateAvailable: null,
      };
      const npmUrl = NPM_LATEST_URL[toolId];
      if (npmUrl) {
        const raw = (await this.fetchJson(npmUrl, UPDATE_FETCH_TIMEOUT_MS)) as { version?: unknown } | null;
        const latestVersion = typeof raw?.version === "string" ? extractSemver(raw.version) ?? raw.version : null;
        result = {
          latestVersion,
          updateAvailable: isNewerSemver(latestVersion, currentVersion),
        };
      } else if (toolId === "grok" && resolvedPath) {
        const probe = await this.runProbe(
          resolvedPath,
          ["update", "--check", "--json"],
          checkEnv,
          GROK_CHECK_TIMEOUT_MS,
        );
        if (probe.code === 0) {
          const text = stripAnsi(probe.stdout).trim();
          const jsonLine = text.split("\n").find((l) => l.trim().startsWith("{")) ?? text;
          const parsed = JSON.parse(jsonLine) as {
            latestVersion?: unknown;
            updateAvailable?: unknown;
          };
          const latestVersion =
            typeof parsed.latestVersion === "string"
              ? extractSemver(parsed.latestVersion) ?? parsed.latestVersion
              : null;
          const updateAvailable =
            typeof parsed.updateAvailable === "boolean"
              ? parsed.updateAvailable
              : isNewerSemver(latestVersion, currentVersion);
          result = { latestVersion, updateAvailable };
        }
      }

      if (result.latestVersion !== null || result.updateAvailable !== null) {
        this.updateCheckCache.set(toolId, { at: now, currentVersion, result });
      }
      return result;
    } catch {
      return { latestVersion: null, updateAvailable: null };
    }
  }

  private async detectToolBase(
    toolId: CliToolId,
    ctx: {
      pathDirs: readonly string[];
      extraDirs: readonly string[];
      allDirs: readonly string[];
      linkedPath: string | undefined;
      installFlags: { npm: boolean; brew: boolean };
      checkedAt: string;
    },
  ): Promise<Omit<CliToolStatus, "updateOptions" | "latestVersion" | "updateAvailable">> {
    const binName = CLI_TOOL_BIN[toolId];
    const docsUrl = CLI_TOOL_DOCS[toolId];
    const label = CLI_TOOL_LABEL[toolId];
    const installOptions = buildInstallOptions(toolId, this.platform, ctx.installFlags);
    const augEnv = buildAugmentedEnv(this.baseEnv, ctx.allDirs, this.platform);

    // 1. Paseo config.json explicit command override (4 agent provider families)
    if (isFamilyId(toolId)) {
      const configured = await this.getConfiguredCommand(toolId).catch(() => null);
      if (configured) {
        const resolved = await findBinaryInDirs(configured.command, ctx.pathDirs, this.platform, this.isExec);
        const target = resolved ?? configured.command;
        let res = await this.runProbe(target, [...configured.prefix, "--version"], this.baseEnv, PROBE_TIMEOUT_MS);
        let needsAugPath = false;
        if (res.code !== 0) {
          const extraResolved =
            resolved ?? (await findBinaryInDirs(configured.command, ctx.allDirs, this.platform, this.isExec));
          if (extraResolved) {
            const augRes = await this.runProbe(
              extraResolved,
              [...configured.prefix, "--version"],
              augEnv,
              PROBE_TIMEOUT_MS,
            );
            if (augRes.code === 0) {
              res = augRes;
              needsAugPath = true;
            }
          }
        }
        if (res.code === 0) {
          return {
            id: toolId,
            label,
            binaryName: binName,
            status: needsAugPath ? "outside_path" : "ready",
            source: "config",
            resolvedPath: resolved ?? configured.command,
            version: extractVersionLine(res.stdout, res.stderr),
            detail: needsAugPath ? "Configured in Paseo config, requires extended PATH" : null,
            docsUrl,
            installOptions,
            checkedAt: ctx.checkedAt,
          };
        }
      }
    }

    // 2. Pulse-linked explicit path override
    const trimmedLink = ctx.linkedPath?.trim();
    if (trimmedLink && isAbsolute(trimmedLink) && (await this.isExec(trimmedLink))) {
      let res = await this.runProbe(trimmedLink, ["--version"], this.baseEnv, PROBE_TIMEOUT_MS);
      if (res.code !== 0) {
        const linkEnv = buildAugmentedEnv(this.baseEnv, [dirname(trimmedLink), ...ctx.allDirs], this.platform);
        res = await this.runProbe(trimmedLink, ["--version"], linkEnv, PROBE_TIMEOUT_MS);
      }
      if (res.code === 0) {
        return {
          id: toolId,
          label,
          binaryName: binName,
          status: "ready",
          source: "linked",
          resolvedPath: trimmedLink,
          version: extractVersionLine(res.stdout, res.stderr),
          detail: null,
          docsUrl,
          installOptions,
          checkedAt: ctx.checkedAt,
        };
      }
    }

    // 3. Daemon PATH lookup
    const pathBin = await findBinaryInDirs(binName, ctx.pathDirs, this.platform, this.isExec);
    if (pathBin) {
      let res = await this.runProbe(pathBin, ["--version"], this.baseEnv, PROBE_TIMEOUT_MS);
      if (res.code !== 0) {
        res = await this.runProbe(pathBin, ["--version"], augEnv, PROBE_TIMEOUT_MS);
      }
      if (res.code === 0) {
        return {
          id: toolId,
          label,
          binaryName: binName,
          status: "ready",
          source: "path",
          resolvedPath: pathBin,
          version: extractVersionLine(res.stdout, res.stderr),
          detail: null,
          docsUrl,
          installOptions,
          checkedAt: ctx.checkedAt,
        };
      }
    }

    // 4. Extra installation directories outside daemon PATH
    const discoveredBin = await findBinaryInDirs(binName, ctx.extraDirs, this.platform, this.isExec);
    if (discoveredBin) {
      const discEnv = buildAugmentedEnv(this.baseEnv, [dirname(discoveredBin), ...ctx.allDirs], this.platform);
      const res = await this.runProbe(discoveredBin, ["--version"], discEnv, PROBE_TIMEOUT_MS);
      if (res.code === 0) {
        return {
          id: toolId,
          label,
          binaryName: binName,
          status: "outside_path",
          source: "discovered",
          resolvedPath: discoveredBin,
          version: extractVersionLine(res.stdout, res.stderr),
          detail: `Found at ${discoveredBin} outside daemon PATH`,
          docsUrl,
          installOptions,
          checkedAt: ctx.checkedAt,
        };
      }
      return {
        id: toolId,
        label,
        binaryName: binName,
        status: "missing",
        source: "none",
        resolvedPath: discoveredBin,
        version: null,
        detail: summarizeFailure(res, `Failed to execute ${discoveredBin} --version`),
        docsUrl,
        installOptions,
        checkedAt: ctx.checkedAt,
      };
    }

    // 5. Not found
    return {
      id: toolId,
      label,
      binaryName: binName,
      status: "missing",
      source: "none",
      resolvedPath: null,
      version: null,
      detail: `${binName} not found in daemon PATH or common install folders`,
      docsUrl,
      installOptions,
      checkedAt: ctx.checkedAt,
    };
  }

  async linkPath(toolId: CliToolId, candidatePath: string | null): Promise<CliEnvironmentSummary> {
    if (candidatePath === null) {
      await this.saveLinkedPath(toolId, null);
      const next = { ...this.getLinkedPaths() };
      delete next[toolId];
      setLinkedCliPaths(next);
      return this.scan();
    }

    const clean = candidatePath.trim();
    if (!clean || !isAbsolute(clean) || /[\r\n\0]/.test(clean)) {
      throw new Error("CLI path must be a valid single-line absolute executable path.");
    }
    if (!(await this.isExec(clean))) {
      throw new Error(`File is missing or not executable: ${clean}`);
    }

    const probeEnv = buildAugmentedEnv(
      this.baseEnv,
      [dirname(clean), ...this.cachedSearchDirs],
      this.platform,
    );
    const res = await this.runProbe(clean, ["--version"], probeEnv, PROBE_TIMEOUT_MS);
    if (res.code !== 0) {
      throw new Error(summarizeFailure(res, `Verification failed: ${clean} --version exited with ${res.code}`));
    }

    await this.saveLinkedPath(toolId, clean);
    setLinkedCliPaths({ ...this.getLinkedPaths(), [toolId]: clean });
    const summary = await this.scan();
    await this.onToolReady(toolId).catch(() => undefined);
    return summary;
  }

  async startInstall(toolId: CliToolId, method: CliInstallMethodId): Promise<CliInstallJob> {
    if (!this.summary.scannedAt) {
      await this.scan();
    }
    this.assertNoActiveJob(toolId);
    const spec = resolveInstallCommand(toolId, method, this.platform, {
      npmPath: this.pkgBins.npmPath,
      brewPath: this.pkgBins.brewPath,
    });
    return this.runJob(toolId, "install", method, spec);
  }

  async startUpdate(toolId: CliToolId, method: CliInstallMethodId): Promise<CliInstallJob> {
    if (!this.summary.scannedAt) {
      await this.scan();
    }
    this.assertNoActiveJob(toolId);
    const tool = this.summary.tools.find((t) => t.id === toolId);
    const resolvedPath = tool && tool.status !== "missing" ? tool.resolvedPath : null;
    const spec = resolveUpdateCommand(
      toolId,
      method,
      this.platform,
      { npmPath: this.pkgBins.npmPath, brewPath: this.pkgBins.brewPath },
      resolvedPath,
    );
    return this.runJob(toolId, "update", method, spec);
  }

  private assertNoActiveJob(toolId: CliToolId): void {
    for (const existing of this.jobs.values()) {
      if (existing.view.toolId === toolId && existing.view.status === "running") {
        throw new Error(`${CLI_TOOL_LABEL[toolId]} operation is already running.`);
      }
    }
  }

  private runJob(
    toolId: CliToolId,
    action: CliJobAction,
    method: CliInstallMethodId,
    spec: { command: string; args: readonly string[]; display: string },
  ): CliInstallJob {
    const jobId = `cli-${randomUUID().slice(0, 12)}`;
    const startedAt = new Date().toISOString();
    const internal: InternalJob = {
      view: {
        id: jobId,
        toolId,
        action,
        method,
        commandDisplay: spec.display,
        status: "running",
        startedAt,
        finishedAt: null,
        exitCode: null,
        logs: [`$ ${spec.display}`],
        error: null,
      },
      child: null,
      cancelRequested: false,
      timeoutTimer: null,
    };

    const prependDirs = [dirname(spec.command), ...this.cachedSearchDirs];
    const installEnv = buildAugmentedEnv(this.baseEnv, prependDirs, this.platform);

    let child: ChildProcess;
    try {
      child = this.spawnInstaller(spec.command, spec.args, installEnv);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      internal.view.status = "failed";
      internal.view.finishedAt = new Date().toISOString();
      internal.view.error = msg;
      internal.view.logs.push(`Error: ${msg}`);
      this.jobs.set(jobId, internal);
      this.pruneJobs();
      return { ...internal.view, logs: [...internal.view.logs] };
    }

    internal.child = child;
    this.jobs.set(jobId, internal);
    this.pruneJobs();

    const decoders = {
      stdout: new StringDecoder("utf8"),
      stderr: new StringDecoder("utf8"),
    };
    const partials = { stdout: "", stderr: "" };

    const pushLogLines = (raw: string) => {
      const clean = stripAnsi(raw);
      for (const line of clean.split("\n")) {
        const trimmed = line.trimEnd();
        if (!trimmed) continue;
        internal.view.logs.push(trimmed.slice(0, 240));
        if (internal.view.logs.length > this.maxLogLines) {
          internal.view.logs.shift();
        }
      }
    };

    const onChunk = (stream: "stdout" | "stderr", chunk: Buffer) => {
      const text = partials[stream] + decoders[stream].write(chunk);
      const parts = text.split(/\r\n|\n|\r/);
      partials[stream] = parts.pop() ?? "";
      if (parts.length > 0) pushLogLines(parts.join("\n"));
    };

    child.stdout?.on("data", (chunk: Buffer) => onChunk("stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => onChunk("stderr", chunk));
    child.on("error", (err) => {
      pushLogLines(`Process error: ${err.message}`);
      if (internal.view.error === null) internal.view.error = err.message;
    });

    const actionLabel = action === "update" ? "Update" : "Installation";
    internal.timeoutTimer = setTimeout(() => {
      if (internal.view.status !== "running") return;
      internal.view.error = `${actionLabel} timed out.`;
      pushLogLines(`Error: ${actionLabel} timed out.`);
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      killTimer.unref?.();
    }, this.installTimeoutMs);
    internal.timeoutTimer.unref?.();

    child.on("close", (code) => {
      if (internal.timeoutTimer) {
        clearTimeout(internal.timeoutTimer);
        internal.timeoutTimer = null;
      }
      internal.child = null;
      const tailOut = partials.stdout + decoders.stdout.end();
      const tailErr = partials.stderr + decoders.stderr.end();
      if (tailOut) pushLogLines(tailOut);
      if (tailErr) pushLogLines(tailErr);

      internal.view.exitCode = code;
      internal.view.finishedAt = new Date().toISOString();

      if (internal.cancelRequested) {
        internal.view.status = "canceled";
        internal.view.error = "Canceled by user";
        return;
      }

      if (code === 0) {
        void this.finalizeSuccessfulInstall(internal, pushLogLines);
      } else {
        internal.view.status = "failed";
        if (!internal.view.error) {
          internal.view.error = `${actionLabel} exited with code ${code ?? "null"}`;
        }
      }
    });

    return { ...internal.view, logs: [...internal.view.logs] };
  }

  private async finalizeSuccessfulInstall(
    job: InternalJob,
    pushLogLines: (text: string) => void,
  ): Promise<void> {
    const { toolId } = job.view;
    try {
      const scanned = await this.scan({ forceUpdateCheck: true });
      const tool = scanned.tools.find((t) => t.id === toolId);
      if (tool?.status === "outside_path" && tool.resolvedPath) {
        await this.linkPath(toolId, tool.resolvedPath);
        pushLogLines(`Linked installed binary at ${tool.resolvedPath}`);
      } else if (tool?.status === "ready") {
        await this.onToolReady(toolId).catch(() => undefined);
      }
    } catch (err) {
      pushLogLines(`Post-install verification note: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (!job.cancelRequested) {
        job.view.status = "succeeded";
        job.view.finishedAt = new Date().toISOString();
      }
    }
  }

  cancelInstall(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job || job.view.status !== "running") return false;
    job.cancelRequested = true;
    job.view.status = "canceled";
    job.view.finishedAt = new Date().toISOString();
    job.view.error = "Canceled by user";
    if (job.timeoutTimer) {
      clearTimeout(job.timeoutTimer);
      job.timeoutTimer = null;
    }
    if (job.child) {
      job.child.kill("SIGTERM");
      const killTimer = setTimeout(() => job.child?.kill("SIGKILL"), 2_000);
      killTimer.unref?.();
    }
    return true;
  }

  cancelAll(): void {
    for (const job of this.jobs.values()) {
      if (job.view.status === "running") {
        this.cancelInstall(job.view.id);
      }
    }
  }
}

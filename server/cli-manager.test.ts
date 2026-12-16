import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { setLinkedCliPaths, clearProviderCommandCache, providerCommand } from "./binaries";
import {
  buildInstallOptions,
  buildUpdateOptions,
  CliManager,
  extractSemver,
  isNewerSemver,
  resolveInstallCommand,
  resolveUpdateCommand,
} from "./cli-manager";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { formatVersionNumber, pickExecutableInstallOption, pickExecutableUpdateOption } from "../shared/cli-tools";
import { providerIconSvg, resolveProviderIconId, type ProviderIconId } from "../shared/provider-icons";
import { StateStore } from "./state";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 1_500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("Timed out waiting for async CliManager job completion");
}

function createFakeChild() {
  const emitter = new EventEmitter() as ChildProcess & {
    stdout: PassThrough;
    stderr: PassThrough;
    killedSignal: string | null;
  };
  emitter.stdout = new PassThrough();
  emitter.stderr = new PassThrough();
  emitter.killedSignal = null;
  emitter.kill = ((signal?: NodeJS.Signals | number) => {
    emitter.killedSignal = String(signal ?? "SIGTERM");
    emitter.emit("close", null);
    return true;
  }) as ChildProcess["kill"];
  return emitter;
}

afterEach(async () => {
  setLinkedCliPaths({});
  clearProviderCommandCache();
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("CliManager detection, allowlist, linking & installation", () => {
  it("enforces priority config > linked > path > outside_path > missing with augmented PATH", async () => {
    const execSet = new Set<string>([
      "/custom/claude-cfg",
      "/Users/tester/.local/bin/codex",
      "/usr/local/bin/agy",
      "/opt/homebrew/bin/ocx",
      "/opt/homebrew/bin/npm",
      "/opt/homebrew/bin/brew",
    ]);
    let linkedPaths: Record<string, string> = {
      codex: "/Users/tester/.local/bin/codex",
    };

    const probes: Array<{ cmd: string; pathEnv: string }> = [];
    const manager = new CliManager({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/tester",
      env: { PATH: "/usr/bin:/usr/local/bin" },
      getLinkedPaths: () => linkedPaths,
      saveLinkedPath: async (id, p) => {
        if (p === null) delete linkedPaths[id];
        else linkedPaths[id] = p;
      },
      getConfiguredCommand: async (family) =>
        family === "claude" ? { command: "/custom/claude-cfg", prefix: [] } : null,
      fetchJson: async () => null,
      isExecutable: async (p) => execSet.has(p),
      listSubdirs: async () => [],
      runProbe: async (cmd, _args, env) => {
        const pathVal = env.PATH ?? "";
        probes.push({ cmd, pathEnv: pathVal });
        if (cmd === "/custom/claude-cfg") return { code: 0, stdout: "2.1.0 (Claude Code)", stderr: "", timedOut: false };
        if (cmd === "/Users/tester/.local/bin/codex") return { code: 0, stdout: "codex-cli 0.63.0", stderr: "", timedOut: false };
        if (cmd === "/usr/local/bin/agy") return { code: 0, stdout: "agy 1.2.3", stderr: "", timedOut: false };
        // Simulate Node shim needing /opt/homebrew/bin in augmented PATH
        if (cmd === "/opt/homebrew/bin/ocx") {
          return pathVal.includes("/opt/homebrew/bin")
            ? { code: 0, stdout: "\u001b[32mocx 2.100.8\u001b[0m", stderr: "", timedOut: false }
            : { code: 127, stdout: "", stderr: "env: node: No such file or directory", timedOut: false };
        }
        return { code: 127, stdout: "", stderr: "not found", timedOut: false };
      },
    });

    const summary = await manager.scan();
    expect(summary.packageManagers).toEqual({ npm: true, brew: true, curl: false });

    const byId = Object.fromEntries(summary.tools.map((t) => [t.id, t]));
    expect(byId.claude?.status).toBe("ready");
    expect(byId.claude?.source).toBe("config");
    expect(byId.claude?.version).toBe("2.1.0 (Claude Code)");

    expect(byId.codex?.status).toBe("ready");
    expect(byId.codex?.source).toBe("linked");

    expect(byId.agy?.status).toBe("ready");
    expect(byId.agy?.source).toBe("path");
    expect(byId.agy?.resolvedPath).toBe("/usr/local/bin/agy");

    expect(byId.ocx?.status).toBe("outside_path");
    expect(byId.ocx?.source).toBe("discovered");
    expect(byId.ocx?.version).toBe("ocx 2.100.8");

    expect(byId.grok?.status).toBe("missing");
    expect(byId.grok?.source).toBe("none");
    expect(probes.some((p) => p.cmd === "/opt/homebrew/bin/ocx" && p.pathEnv.includes("/opt/homebrew/bin"))).toBe(true);
  });

  it("builds safe platform recipes with brew casks for all 4 core CLIs and marks npm/curl/non-darwin installers manual-only", () => {
    const macBoth = buildInstallOptions("claude", "darwin", { npm: true, brew: true });
    expect(macBoth.find((o) => o.method === "brew_cask")?.executable).toBe(true);
    expect(macBoth.find((o) => o.method === "brew_cask")?.recommended).toBe(true);
    expect(macBoth.find((o) => o.method === "npm")?.executable).toBe(false);
    expect(macBoth.find((o) => o.method === "manual")?.executable).toBe(false);
    expect(macBoth.find((o) => o.method === "manual")?.command).toContain("curl");

    const linuxCodex = buildInstallOptions("codex", "linux", { npm: true, brew: false });
    expect(linuxCodex).toHaveLength(2);
    expect(linuxCodex[0]).toMatchObject({
      method: "manual",
      executable: false,
      recommended: true,
      command: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    });
    expect(linuxCodex[1]).toMatchObject({ method: "npm", executable: false, command: "npm install -g @openai/codex" });

    const macOcx = buildInstallOptions("ocx", "darwin", { npm: true, brew: true });
    expect(macOcx).toHaveLength(1);
    expect(macOcx[0]).toMatchObject({ method: "npm", executable: false, command: "npm install -g @bitkyc08/opencodex" });

    const winClaude = buildInstallOptions("claude", "win32", { npm: false, brew: false });
    expect(winClaude[0]).toMatchObject({
      method: "manual",
      executable: false,
      recommended: true,
      command: "irm https://claude.ai/install.ps1 | iex",
    });
    expect(buildInstallOptions("codex", "win32", { npm: false, brew: false })[0]).toMatchObject({
      method: "manual",
      executable: false,
      recommended: true,
      command: "irm https://chatgpt.com/codex/install.ps1 | iex",
    });
    expect(buildInstallOptions("agy", "win32", { npm: false, brew: false })[0]).toMatchObject({
      method: "manual",
      executable: false,
      recommended: true,
      command: "irm https://antigravity.google/cli/install.ps1 | iex",
    });
    expect(buildInstallOptions("grok", "win32", { npm: false, brew: false })[0]).toMatchObject({
      method: "manual",
      executable: false,
      recommended: true,
      command: "irm https://grok.com/product/build/install.ps1 | iex",
    });

    const macAgy = buildInstallOptions("agy", "darwin", { npm: true, brew: true });
    expect(macAgy[0]).toMatchObject({
      method: "brew_cask",
      command: "brew install --cask antigravity-cli",
      executable: true,
      recommended: true,
    });
    expect(macAgy[1]).toMatchObject({
      method: "manual",
      executable: false,
      command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    });

    const macGrok = buildInstallOptions("grok", "darwin", { npm: true, brew: true });
    expect(macGrok[0]).toMatchObject({
      method: "brew_cask",
      command: "brew install --cask grok-build",
      executable: true,
      recommended: true,
    });
    expect(macGrok[1]).toMatchObject({
      method: "manual",
      executable: false,
      command: "curl -fsSL https://grok.com/product/build/install.sh | bash",
    });

    const noBrewAgy = buildInstallOptions("agy", "darwin", { npm: true, brew: false });
    expect(noBrewAgy.every((o) => o.executable === false)).toBe(true);
    expect(noBrewAgy[0]).toMatchObject({
      method: "manual",
      recommended: true,
      command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    });

    const linuxGrok = buildInstallOptions("grok", "linux", { npm: true, brew: false });
    expect(linuxGrok.every((o) => o.executable === false)).toBe(true);
    expect(linuxGrok[0]).toMatchObject({
      method: "manual",
      recommended: true,
      command: "curl -fsSL https://grok.com/product/build/install.sh | bash",
    });

    expect(
      resolveInstallCommand("agy", "brew_cask", "darwin", { npmPath: null, brewPath: "/opt/homebrew/bin/brew" }),
    ).toEqual({
      command: "/opt/homebrew/bin/brew",
      args: ["install", "--cask", "antigravity-cli"],
      display: "brew install --cask antigravity-cli",
    });
    expect(
      resolveInstallCommand("grok", "brew_cask", "darwin", { npmPath: null, brewPath: "/opt/homebrew/bin/brew" }),
    ).toEqual({
      command: "/opt/homebrew/bin/brew",
      args: ["install", "--cask", "grok-build"],
      display: "brew install --cask grok-build",
    });

    expect(() => resolveInstallCommand("claude", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: "/opt/homebrew/bin/brew" })).toThrow();
    expect(() => resolveInstallCommand("codex", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: "/opt/homebrew/bin/brew" })).toThrow();
    expect(() => resolveInstallCommand("ocx", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: "/opt/homebrew/bin/brew" })).toThrow();
    expect(() => resolveInstallCommand("agy", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: "/opt/homebrew/bin/brew" })).toThrow();
    expect(() => resolveInstallCommand("grok", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: "/opt/homebrew/bin/brew" })).toThrow();
    expect(() => resolveInstallCommand("ocx", "brew_cask", "darwin", { npmPath: "/usr/bin/npm", brewPath: "/opt/homebrew/bin/brew" })).toThrow();
    expect(() => resolveInstallCommand("claude", "brew_cask", "linux", { npmPath: "/usr/bin/npm", brewPath: "/opt/homebrew/bin/brew" })).toThrow();
    expect(() => resolveInstallCommand("agy", "brew_cask", "linux", { npmPath: null, brewPath: "/usr/bin/brew" })).toThrow();
    expect(() => resolveInstallCommand("grok", "brew_cask", "darwin", { npmPath: null, brewPath: null })).toThrow();
    expect(() => resolveInstallCommand("claude", "manual", "darwin", { npmPath: "/usr/bin/npm", brewPath: "/opt/homebrew/bin/brew" })).toThrow();
  });

  it("spawns brew install --cask for agy and grok and marks them ready after exit 0", async () => {
    const execSet = new Set<string>(["/opt/homebrew/bin/brew"]);
    const spawned: Array<{ cmd: string; args: readonly string[] }> = [];
    const children: ReturnType<typeof createFakeChild>[] = [];

    const manager = new CliManager({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/dev",
      env: { PATH: "/opt/homebrew/bin:/usr/bin" },
      getConfiguredCommand: async () => null,
      isExecutable: async (p) => execSet.has(p),
      listSubdirs: async () => [],
      fetchJson: async () => null,
      runProbe: async (cmd, args) => {
        if (cmd === "/opt/homebrew/bin/agy") return { code: 0, stdout: "1.5.32", stderr: "", timedOut: false };
        if (cmd === "/opt/homebrew/bin/grok") {
          if (args[0] === "update") return { code: 0, stdout: JSON.stringify({ updateAvailable: false }), stderr: "", timedOut: false };
          return { code: 0, stdout: "grok 2.0.21", stderr: "", timedOut: false };
        }
        return { code: 127, stdout: "", stderr: "missing", timedOut: false };
      },
      spawnInstaller: (cmd, args) => {
        spawned.push({ cmd, args });
        const c = createFakeChild();
        children.push(c);
        return c;
      },
    });

    await manager.scan();
    const agyJob = await manager.startInstall("agy", "brew_cask");
    const grokJob = await manager.startInstall("grok", "brew_cask");
    expect(spawned).toEqual([
      { cmd: "/opt/homebrew/bin/brew", args: ["install", "--cask", "antigravity-cli"] },
      { cmd: "/opt/homebrew/bin/brew", args: ["install", "--cask", "grok-build"] },
    ]);

    execSet.add("/opt/homebrew/bin/agy");
    execSet.add("/opt/homebrew/bin/grok");
    children[0]!.emit("close", 0);
    children[1]!.emit("close", 0);

    await waitForCondition(
      () =>
        manager.currentSummary().jobs.find((j) => j.id === agyJob.id)?.status === "succeeded" &&
        manager.currentSummary().jobs.find((j) => j.id === grokJob.id)?.status === "succeeded",
    );

    const summary = manager.currentSummary();
    expect(summary.tools.find((t) => t.id === "agy")?.status).toBe("ready");
    expect(summary.tools.find((t) => t.id === "grok")?.status).toBe("ready");
  });

  it("handles approved brew install lifecycle, strips ANSI logs, auto-links outside-PATH binaries, and triggers onToolReady", async () => {
    const execSet = new Set<string>(["/opt/homebrew/bin/brew"]);
    const linkedPaths: Record<string, string> = {};
    const readyCalls: string[] = [];
    const spawned: Array<{ cmd: string; args: readonly string[] }> = [];
    let child: ReturnType<typeof createFakeChild> | null = null;

    const manager = new CliManager({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/dev",
      env: { PATH: "/usr/bin:/bin" },
      getLinkedPaths: () => linkedPaths,
      saveLinkedPath: async (id, p) => {
        if (p === null) delete linkedPaths[id];
        else linkedPaths[id] = p;
      },
      onToolReady: async (id) => {
        readyCalls.push(id);
      },
      getConfiguredCommand: async () => null,
      fetchJson: async () => null,
      isExecutable: async (p) => execSet.has(p),
      readRealPath: async (p) => p,
      listSubdirs: async () => [],
      runProbe: async (cmd) => {
        if (cmd === "/opt/homebrew/bin/claude") {
          return { code: 0, stdout: "2.1.337 (Claude Code)", stderr: "", timedOut: false };
        }
        return { code: 127, stdout: "", stderr: "missing", timedOut: false };
      },
      spawnInstaller: (cmd, args) => {
        spawned.push({ cmd, args });
        child = createFakeChild();
        return child;
      },
    });

    await manager.scan();
    const job = await manager.startInstall("claude", "brew_cask");
    expect(job.status).toBe("running");
    expect(spawned).toEqual([{ cmd: "/opt/homebrew/bin/brew", args: ["install", "--cask", "claude-code"] }]);

    // Reject concurrent duplicate install for same tool
    await expect(manager.startInstall("claude", "brew_cask")).rejects.toThrow();

    child!.stdout.write("\u001b[36minstalling claude-code...\u001b[0m\n");
    child!.stderr.write("==> Moving Generic Artifact 'claude' to '/opt/homebrew/bin/claude'\n");
    // Binary is placed outside daemon PATH
    execSet.add("/opt/homebrew/bin/claude");
    child!.emit("close", 0);

    await waitForCondition(
      () => manager.currentSummary().jobs.find((j) => j.id === job.id)?.status === "succeeded",
    );

    const summary = manager.currentSummary();
    const finishedJob = summary.jobs.find((j) => j.id === job.id);
    expect(finishedJob?.status).toBe("succeeded");
    expect(finishedJob?.logs.some((l) => l.includes("installing claude-code") && !l.includes("\u001b"))).toBe(true);
    expect(linkedPaths.claude).toBe("/opt/homebrew/bin/claude");
    expect(summary.tools.find((t) => t.id === "claude")?.status).toBe("ready");
    expect(summary.tools.find((t) => t.id === "claude")?.source).toBe("linked");
    expect(readyCalls).toContain("claude");
  });

  it("supports failure and cancel lifecycles cleanly", async () => {
    const children: ReturnType<typeof createFakeChild>[] = [];
    const manager = new CliManager({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/dev",
      env: { PATH: "/usr/bin" },
      getConfiguredCommand: async () => null,
      isExecutable: async (p) => p === "/opt/homebrew/bin/brew",
      listSubdirs: async () => [],
      runProbe: async () => ({ code: 127, stdout: "", stderr: "missing", timedOut: false }),
      spawnInstaller: () => {
        const c = createFakeChild();
        children.push(c);
        return c;
      },
    });

    const failJob = await manager.startInstall("codex", "brew_cask");
    children[0]!.stderr.write("EACCES permission denied\n");
    children[0]!.emit("close", 1);
    const afterFail = manager.currentSummary().jobs.find((j) => j.id === failJob.id);
    expect(afterFail?.status).toBe("failed");
    expect(afterFail?.exitCode).toBe(1);
    expect(afterFail?.logs.some((l) => l.includes("EACCES"))).toBe(true);

    const cancelJob = await manager.startInstall("claude", "brew_cask");
    expect(manager.cancelInstall(cancelJob.id)).toBe(true);
    const afterCancel = manager.currentSummary().jobs.find((j) => j.id === cancelJob.id);
    expect(afterCancel?.status).toBe("canceled");
    expect(children[1]!.killedSignal).toBe("SIGTERM");
  });

  it("validates linkPath, persists cliPaths in StateStore, and resolves providerCommand priority", async () => {
    const dir = await makeTempDir("pulse-cli-state-");
    const store = new StateStore(() => join(dir, "state.json"));
    const linked: Record<string, string> = {};

    const manager = new CliManager({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/dev",
      env: { PATH: "/usr/bin" },
      getLinkedPaths: () => linked,
      saveLinkedPath: async (id, p) => {
        await store.update((draft) => {
          if (p === null) {
            delete draft.cliPaths[id];
            delete linked[id];
          } else {
            draft.cliPaths[id] = p;
            linked[id] = p;
          }
        });
      },
      getConfiguredCommand: async () => null,
      isExecutable: async (p) => p === "/opt/homebrew/bin/claude",
      listSubdirs: async () => [],
      fetchJson: async () => null,
      runProbe: async (cmd) =>
        cmd === "/opt/homebrew/bin/claude"
          ? { code: 0, stdout: "2.1.332 (Claude Code)", stderr: "", timedOut: false }
          : { code: 127, stdout: "", stderr: "not found", timedOut: false },
    });

    // Reject relative/invalid/missing paths
    await expect(manager.linkPath("claude", "relative/claude")).rejects.toThrow();
    await expect(manager.linkPath("claude", "/opt/homebrew/bin/missing")).rejects.toThrow();
    await expect(manager.linkPath("claude", "/opt/homebrew/bin/claude\nrm -rf /")).rejects.toThrow();

    // Link valid discovered path
    const linkedSummary = await manager.linkPath("claude", "/opt/homebrew/bin/claude");
    expect(linkedSummary.tools.find((t) => t.id === "claude")?.status).toBe("ready");
    expect(linkedSummary.tools.find((t) => t.id === "claude")?.source).toBe("linked");

    const saved = await store.read();
    expect(saved.cliPaths.claude).toBe("/opt/homebrew/bin/claude");
    expect((await providerCommand("claude")).command).toBe("/opt/homebrew/bin/claude");

    // Unlink cleanly
    const unlinkedSummary = await manager.linkPath("claude", null);
    expect(unlinkedSummary.tools.find((t) => t.id === "claude")?.status).toBe("outside_path");
    expect((await store.read()).cliPaths.claude).toBeUndefined();
    expect((await providerCommand("claude")).command).toBe("claude");
  });

  it("builds smart update options based on install origin and enforces resolveUpdateCommand allowlist", () => {
    expect(buildUpdateOptions("claude", "darwin", { npm: true, brew: true }, null)).toEqual([]);

    const standaloneClaude = buildUpdateOptions(
      "claude",
      "darwin",
      { npm: true, brew: true },
      "/Users/me/.local/bin/claude",
      "/Users/me/.local/share/claude/versions/2.1.332",
    );
    expect(standaloneClaude[0]).toMatchObject({ method: "self_update", recommended: true, executable: true });

    const npmClaude = buildUpdateOptions(
      "claude",
      "darwin",
      { npm: true, brew: true },
      "/opt/homebrew/bin/claude",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js",
    );
    expect(npmClaude[0]).toMatchObject({
      method: "npm",
      recommended: true,
      executable: false,
      command: "npm install -g @anthropic-ai/claude-code@latest",
    });

    const npmCodex = buildUpdateOptions(
      "codex",
      "darwin",
      { npm: true, brew: true },
      "/opt/homebrew/bin/codex",
      "/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js",
    );
    expect(npmCodex[0]).toMatchObject({
      method: "npm",
      recommended: true,
      executable: false,
      command: "npm install -g @openai/codex@latest",
    });

    const brewCodex = buildUpdateOptions(
      "codex",
      "darwin",
      { npm: true, brew: true },
      "/opt/homebrew/bin/codex",
      "/opt/homebrew/Caskroom/codex/0.172.0/codex",
    );
    expect(brewCodex[0]).toMatchObject({ method: "brew_cask", recommended: true, executable: true, command: "brew upgrade --cask codex" });

    expect(buildUpdateOptions("agy", "darwin", { npm: true, brew: true }, "/Users/me/.local/bin/agy")[0]).toMatchObject({
      method: "self_update",
      command: "agy update",
      executable: true,
      recommended: true,
    });
    expect(
      buildUpdateOptions(
        "agy",
        "darwin",
        { npm: true, brew: true },
        "/opt/homebrew/bin/agy",
        "/opt/homebrew/bin/agy",
      )[0],
    ).toMatchObject({
      method: "brew_cask",
      command: "brew upgrade --cask antigravity-cli",
      executable: true,
      recommended: true,
    });
    expect(buildUpdateOptions("grok", "darwin", { npm: true, brew: true }, "/Users/me/.local/bin/grok")[0]).toMatchObject({
      method: "self_update",
      command: "grok update",
      executable: true,
      recommended: true,
    });
    expect(
      buildUpdateOptions(
        "grok",
        "darwin",
        { npm: true, brew: true },
        "/opt/homebrew/bin/grok",
        "/opt/homebrew/Caskroom/grok-build/2.0.21/agent-host",
      )[0],
    ).toMatchObject({
      method: "brew_cask",
      command: "brew upgrade --cask grok-build",
      executable: true,
      recommended: true,
    });
    expect(buildUpdateOptions("ocx", "darwin", { npm: true, brew: false }, "/opt/homebrew/bin/ocx")[0]).toMatchObject({
      method: "npm",
      command: "npm install -g @bitkyc08/opencodex@latest",
      executable: false,
    });

    expect(
      resolveUpdateCommand("agy", "brew_cask", "darwin", { npmPath: null, brewPath: "/opt/homebrew/bin/brew" }, "/opt/homebrew/bin/agy"),
    ).toEqual({
      command: "/opt/homebrew/bin/brew",
      args: ["upgrade", "--cask", "antigravity-cli"],
      display: "brew upgrade --cask antigravity-cli",
    });
    expect(
      resolveUpdateCommand("grok", "brew_cask", "darwin", { npmPath: null, brewPath: "/opt/homebrew/bin/brew" }, "/opt/homebrew/bin/grok"),
    ).toEqual({
      command: "/opt/homebrew/bin/brew",
      args: ["upgrade", "--cask", "grok-build"],
      display: "brew upgrade --cask grok-build",
    });

    expect(() =>
      resolveUpdateCommand("claude", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: null }, "/opt/homebrew/bin/claude"),
    ).toThrow();
    expect(() =>
      resolveUpdateCommand("codex", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: null }, "/opt/homebrew/bin/codex"),
    ).toThrow();
    expect(() =>
      resolveUpdateCommand("ocx", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: null }, "/opt/homebrew/bin/ocx"),
    ).toThrow();
    expect(() =>
      resolveUpdateCommand("ocx", "self_update", "darwin", { npmPath: "/usr/bin/npm", brewPath: null }, "/opt/homebrew/bin/ocx"),
    ).toThrow();
    expect(() =>
      resolveUpdateCommand("agy", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: null }, "/Users/me/.local/bin/agy"),
    ).toThrow();
    expect(() =>
      resolveUpdateCommand("grok", "npm", "darwin", { npmPath: "/usr/bin/npm", brewPath: null }, "/Users/me/.local/bin/grok"),
    ).toThrow();
    expect(() =>
      resolveUpdateCommand("claude", "self_update", "darwin", { npmPath: null, brewPath: null }, null),
    ).toThrow();
    expect(() =>
      resolveUpdateCommand("claude", "manual", "darwin", { npmPath: "/usr/bin/npm", brewPath: null }, "/usr/bin/claude"),
    ).toThrow();
  });

  it("executes approved CLI updates (self_update and brew_cask), rejects npm updates, and refreshes version on exit 0", async () => {
    let claudeVersion = "2.1.330 (Claude Code)";
    let codexVersion = "codex-cli 0.173.0";
    const execSet = new Set<string>([
      "/Users/dev/.local/bin/claude",
      "/opt/homebrew/bin/codex",
      "/opt/homebrew/bin/ocx",
      "/opt/homebrew/bin/brew",
    ]);
    const spawned: Array<{ cmd: string; args: readonly string[] }> = [];
    const children: ReturnType<typeof createFakeChild>[] = [];

    const manager = new CliManager({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/dev",
      env: { PATH: "/Users/dev/.local/bin:/opt/homebrew/bin:/usr/bin" },
      getConfiguredCommand: async () => null,
      isExecutable: async (p) => execSet.has(p),
      readRealPath: async (p) => {
        if (p === "/Users/dev/.local/bin/claude") return "/Users/dev/.local/share/claude/versions/2.1.330";
        if (p === "/opt/homebrew/bin/codex") return "/opt/homebrew/Caskroom/codex/0.173.0/codex";
        return "/opt/homebrew/lib/node_modules/@bitkyc08/opencodex/bin/ocx.mjs";
      },
      listSubdirs: async () => [],
      fetchJson: async (url) => {
        if (url.includes("@bitkyc08/opencodex")) return { version: "2.100.8" };
        if (url.includes("@anthropic-ai/claude-code")) return { version: "2.1.332" };
        if (url.includes("@openai/codex")) return { version: "0.174.0" };
        return null;
      },
      runProbe: async (cmd) => {
        if (cmd === "/Users/dev/.local/bin/claude") return { code: 0, stdout: claudeVersion, stderr: "", timedOut: false };
        if (cmd === "/opt/homebrew/bin/codex") return { code: 0, stdout: codexVersion, stderr: "", timedOut: false };
        if (cmd === "/opt/homebrew/bin/ocx") return { code: 0, stdout: "opencodex 2.100.7", stderr: "", timedOut: false };
        return { code: 127, stdout: "", stderr: "not found", timedOut: false };
      },
      spawnInstaller: (cmd, args) => {
        spawned.push({ cmd, args });
        const c = createFakeChild();
        children.push(c);
        return c;
      },
    });

    await manager.scan();
    await expect(manager.startUpdate("ocx", "npm")).rejects.toThrow();

    const claudeJob = await manager.startUpdate("claude", "self_update");
    expect(claudeJob.action).toBe("update");
    expect(spawned[0]).toEqual({ cmd: "/Users/dev/.local/bin/claude", args: ["update"] });

    children[0]!.stdout.write("\u001b[32mUpdated to 2.1.332\u001b[0m\n");
    claudeVersion = "2.1.332 (Claude Code)";
    children[0]!.emit("close", 0);

    const codexJob = await manager.startUpdate("codex", "brew_cask");
    expect(codexJob.action).toBe("update");
    expect(spawned[1]).toEqual({ cmd: "/opt/homebrew/bin/brew", args: ["upgrade", "--cask", "codex"] });
    codexVersion = "codex-cli 0.174.0";
    children[1]!.stdout.write("Upgraded codex to 0.174.0\n");
    children[1]!.emit("close", 0);

    await waitForCondition(
      () =>
        manager.currentSummary().jobs.find((j) => j.id === claudeJob.id)?.status === "succeeded" &&
        manager.currentSummary().jobs.find((j) => j.id === codexJob.id)?.status === "succeeded",
    );

    const summary = manager.currentSummary();
    expect(summary.tools.find((t) => t.id === "claude")?.version).toBe("2.1.332 (Claude Code)");
    expect(summary.tools.find((t) => t.id === "claude")?.updateAvailable).toBe(false);
    expect(summary.tools.find((t) => t.id === "codex")?.version).toBe("codex-cli 0.174.0");
    expect(summary.tools.find((t) => t.id === "codex")?.updateAvailable).toBe(false);
    const doneClaudeJob = summary.jobs.find((j) => j.id === claudeJob.id);
    expect(doneClaudeJob?.action).toBe("update");
    expect(doneClaudeJob?.status).toBe("succeeded");
    expect(doneClaudeJob?.logs.some((l) => l.includes("Updated to 2.1.332") && !l.includes("\u001b"))).toBe(true);
  });

  it("extracts semver cleanly and detects which CLIs actually need updates", async () => {
    expect(extractSemver("2.1.337 (Claude Code)")).toBe("2.1.337");
    expect(extractSemver("codex-cli 0.174.0")).toBe("0.174.0");
    expect(extractSemver("grok 1.0.104 (c886b8920efa)")).toBe("1.0.104");
    expect(isNewerSemver("2.100.15", "opencodex 2.100.8")).toBe(true);
    expect(isNewerSemver("2.1.337", "2.1.337 (Claude Code)")).toBe(false);
    expect(isNewerSemver("1.0.0", "1.0.0-alpha.1")).toBe(true);
    expect(isNewerSemver("1.0.0-alpha.1", "1.0.0")).toBe(false);
    expect(isNewerSemver("invalid", "1.0.0")).toBeNull();

    let agyLocal = "1.5.25";
    let ocxLocal = "opencodex 2.100.8";
    let failNpm = false;
    let grokCheckFails = false;
    const execSet = new Set<string>([
      "/Users/dev/.local/bin/claude",
      "/Users/dev/.local/bin/codex",
      "/Users/dev/.local/bin/agy",
      "/Users/dev/.local/bin/grok",
      "/opt/homebrew/bin/ocx",
      "/opt/homebrew/bin/npm",
    ]);

    const manager = new CliManager({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/dev",
      env: { PATH: "/Users/dev/.local/bin:/opt/homebrew/bin:/usr/bin" },
      getConfiguredCommand: async () => null,
      isExecutable: async (p) => execSet.has(p),
      readRealPath: async (p) => p,
      listSubdirs: async () => [],
      fetchJson: async (url) => {
        if (failNpm) throw new Error("network down");
        if (url.includes("@anthropic-ai/claude-code")) return { version: "2.1.337" };
        if (url.includes("@openai/codex")) return { version: "0.174.0" };
        if (url.includes("@bitkyc08/opencodex")) return { version: "2.100.15" };
        if (url.includes("formulae.brew.sh/api/cask/antigravity-cli.json")) {
          return { version: "1.5.32,6473668667244544" };
        }
        if (url.includes("formulae.brew.sh/api/cask/grok-build.json")) {
          return { version: "2.0.21" };
        }
        return null;
      },
      runProbe: async (cmd, args) => {
        if (cmd === "/Users/dev/.local/bin/claude") return { code: 0, stdout: "2.1.337 (Claude Code)", stderr: "", timedOut: false };
        if (cmd === "/Users/dev/.local/bin/codex") return { code: 0, stdout: "codex-cli 0.174.0", stderr: "", timedOut: false };
        if (cmd === "/Users/dev/.local/bin/agy") return { code: 0, stdout: agyLocal, stderr: "", timedOut: false };
        if (cmd === "/opt/homebrew/bin/ocx") return { code: 0, stdout: ocxLocal, stderr: "", timedOut: false };
        if (cmd === "/Users/dev/.local/bin/grok") {
          if (args[0] === "update" && args[1] === "--check") {
            if (grokCheckFails) {
              return { code: 1, stdout: "", stderr: "unavailable", timedOut: false };
            }
            return {
              code: 0,
              stdout: JSON.stringify({ currentVersion: "1.0.104", latestVersion: "1.0.104", updateAvailable: false }),
              stderr: "",
              timedOut: false,
            };
          }
          return { code: 0, stdout: "grok 1.0.104 (c886b8920efa)", stderr: "", timedOut: false };
        }
        return { code: 127, stdout: "", stderr: "missing", timedOut: false };
      },
    });

    const first = await manager.scan();
    const byId = Object.fromEntries(first.tools.map((t) => [t.id, t]));
    expect(byId.claude?.updateAvailable).toBe(false);
    expect(byId.codex?.updateAvailable).toBe(false);
    expect(byId.grok?.updateAvailable).toBe(false);
    expect(byId.agy?.updateAvailable).toBe(true);
    expect(byId.agy?.latestVersion).toBe("1.5.32");
    expect(byId.ocx?.updateAvailable).toBe(true);
    expect(byId.ocx?.latestVersion).toBe("2.100.15");

    // When grok update --check fails, fall back cleanly to Homebrew Cask JSON API
    grokCheckFails = true;
    const grokFallback = await manager.scan({ forceUpdateCheck: true });
    const grokTool = grokFallback.tools.find((t) => t.id === "grok");
    expect(grokTool?.updateAvailable).toBe(true);
    expect(grokTool?.latestVersion).toBe("2.0.21");

    // Simulate network failure cleanly falling back to null (non-fatal)
    failNpm = true;
    agyLocal = "1.5.32";
    ocxLocal = "opencodex 2.100.15";
    const offline = await manager.scan({ forceUpdateCheck: true });
    expect(offline.tools.find((t) => t.id === "ocx")?.updateAvailable).toBeNull();
    expect(offline.tools.find((t) => t.id === "agy")?.updateAvailable).toBeNull();
    expect(offline.tools.find((t) => t.id === "grok")?.updateAvailable).toBeNull();

    // When network recovers after upgrading ocx & agy, updateAvailable turns false
    failNpm = false;
    grokCheckFails = false;
    const updated = await manager.scan({ forceUpdateCheck: true });
    expect(updated.tools.find((t) => t.id === "ocx")?.updateAvailable).toBe(false);
    expect(updated.tools.find((t) => t.id === "agy")?.updateAvailable).toBe(false);
  });

  it("extracts numeric-only CLI version strings and picks executable updates", () => {
    expect(formatVersionNumber("2.1.347 (Claude Code)")).toBe("2.1.347");
    expect(formatVersionNumber("codex-cli 0.177.4")).toBe("0.177.4");
    expect(formatVersionNumber("1.5.31")).toBe("1.5.31");
    expect(formatVersionNumber("grok 1.0.112 (87734434fd21) [stable]")).toBe("1.0.112");
    expect(formatVersionNumber("opencodex 2.100.15")).toBe("2.100.15");
    expect(formatVersionNumber("v0.4.0")).toBe("0.4.0");
    expect(formatVersionNumber("2.100.15-beta.1")).toBe("2.100.15-beta.1");
    expect(formatVersionNumber(null)).toBeNull();
    expect(formatVersionNumber("   ")).toBeNull();

    expect(
      pickExecutableInstallOption({
        installOptions: [
          { method: "manual", label: "manual", command: "curl ...", recommended: false, executable: false, note: null },
          { method: "npm", label: "npm", command: "npm i -g foo", recommended: false, executable: false, note: null },
          { method: "brew_cask", label: "brew", command: "brew install --cask grok-build", recommended: true, executable: true, note: null },
        ],
      })?.method,
    ).toBe("brew_cask");

    expect(
      pickExecutableInstallOption({
        installOptions: [
          { method: "npm", label: "npm", command: "npm i -g @bitkyc08/opencodex", recommended: true, executable: false, note: null },
        ],
      }),
    ).toBeNull();

    expect(
      pickExecutableUpdateOption({
        updateOptions: [
          { method: "npm", label: "npm", command: "npm i -g foo", recommended: false, executable: false, note: null },
          { method: "brew_cask", label: "brew", command: "brew upgrade", recommended: false, executable: true, note: null },
          { method: "self_update", label: "self", command: "foo update", recommended: true, executable: true, note: null },
        ],
      })?.method,
    ).toBe("self_update");

    expect(
      pickExecutableUpdateOption({
        updateOptions: [
          { method: "npm", label: "npm", command: "npm i -g @bitkyc08/opencodex", recommended: true, executable: false, note: null },
        ],
      }),
    ).toBeNull();
  });

  it("resolves provider brand icons and produces Paseo-valid SVGs", () => {
    expect(resolveProviderIconId("claude")).toBe("claude");
    expect(resolveProviderIconId("Anthropic")).toBe("claude");
    expect(resolveProviderIconId("codex")).toBe("codex");
    expect(resolveProviderIconId("OpenAI")).toBe("codex");
    expect(resolveProviderIconId("agy")).toBe("agy");
    expect(resolveProviderIconId("Antigravity")).toBe("agy");
    expect(resolveProviderIconId("google-gemini")).toBe("agy");
    expect(resolveProviderIconId("grok")).toBe("grok");
    expect(resolveProviderIconId("xAI")).toBe("grok");
    expect(resolveProviderIconId("ocx")).toBe("ocx");
    expect(resolveProviderIconId("OpenCodex")).toBe("ocx");
    expect(resolveProviderIconId("unknown-vendor")).toBeNull();

    const ids: ProviderIconId[] = ["claude", "codex", "agy", "grok", "ocx"];
    for (const id of ids) {
      const svg = providerIconSvg(id, { cutoutColor: "#111827", uid: "test:1" });
      expect(findSvgIconProblem(svg)).toBeNull();
    }

    // Reject unsafe cutout injection and keep valid SVG structure
    const ocxSafe = providerIconSvg("ocx", { cutoutColor: 'red" onclick="alert(1)' });
    expect(ocxSafe).toContain('fill="#0f1115"');
    expect(findSvgIconProblem(ocxSafe)).toBeNull();
  });
});

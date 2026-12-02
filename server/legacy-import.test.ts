import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeJsonAtomic } from "./json-file";
import { importLegacyStateInto, loadLegacyUsageReadings } from "./legacy-import";
import { emptyState, newAccount } from "./state";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("legacy import from jgreys/paseo-accounts", () => {
  it("imports managed Claude/Codex accounts preserving home paths, adopts main labels, and skips policy-blocked or unsupported families", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-legacy-import-"));
    tempDirs.push(dir);
    const claudeHome = join(dir, "homes", "claude-info");
    const codexHome = join(dir, "homes", "codex-rnd");
    const agyHome = join(dir, "homes", "agy-extra");
    await mkdir(claudeHome, { recursive: true });
    await mkdir(codexHome, { recursive: true });
    await mkdir(agyHome, { recursive: true });

    await writeJsonAtomic(join(dir, "state.json"), {
      version: 1,
      accounts: [
        { id: "claude-main", family: "claude", kind: "main", home: null, label: "rnd", autoLabel: true, plan: "ultra", signedIn: true, createdAt: "2026-11-01T00:00:00Z" },
        { id: "claude-info", family: "claude", kind: "managed", home: claudeHome, label: "info", autoLabel: true, plan: "ultra", signedIn: true, createdAt: "2026-11-01T00:00:00Z" },
        { id: "codex-main", family: "codex", kind: "main", home: null, label: "info", autoLabel: true, plan: "pro", signedIn: true, createdAt: "2026-11-01T00:00:00Z" },
        { id: "codex-rnd", family: "codex", kind: "managed", home: codexHome, label: "rnd", autoLabel: true, plan: "pro", signedIn: true, createdAt: "2026-11-01T00:00:00Z" },
        { id: "agy-extra", family: "agy", kind: "managed", home: agyHome, label: "Agy 2", autoLabel: false, signedIn: true, createdAt: "2026-11-01T00:00:00Z" },
        { id: "kimi-1", family: "kimi", kind: "managed", home: claudeHome, label: "Kimi", autoLabel: false, signedIn: true, createdAt: "2026-11-01T00:00:00Z" },
      ],
      defaults: { claude: "claude-info" },
      folders: [{ path: "/work/client", accountId: "claude-info" }],
    });

    await writeJsonAtomic(join(dir, "usage.json"), {
      "claude-info": {
        fetchedAt: "2026-12-01T00:00:00Z",
        windows: [{ id: "five_hour", label: "5-hour", usedPercent: 34, resetsAt: null }],
        error: null,
        cached: false,
        resets: null,
        extra: null,
      },
    });

    const draft = emptyState();
    draft.accounts.push(
      newAccount({ id: "claude-main", family: "claude", kind: "main", home: null }),
      newAccount({ id: "codex-main", family: "codex", kind: "main", home: null }),
    );

    const first = await importLegacyStateInto(draft, { legacyDir: dir });
    expect(first.importedAccounts).toEqual(["claude-info", "codex-rnd"]);
    expect(first.updatedMainAccounts).toEqual(["claude-main", "codex-main"]);
    expect(first.importedFolders).toBe(1);

    expect(draft.accounts.find((a) => a.id === "claude-main")?.label).toBe("rnd");
    expect(draft.accounts.find((a) => a.id === "claude-info")?.home).toBe(claudeHome);
    expect(draft.accounts.find((a) => a.id === "codex-main")?.label).toBe("info");
    expect(draft.accounts.find((a) => a.id === "codex-rnd")?.home).toBe(codexHome);
    expect(draft.accounts.find((a) => a.id === "agy-extra")).toBeUndefined();
    expect(draft.defaults.claude).toBe("claude-info");
    expect(draft.folders).toEqual([{ path: "/work/client", accountId: "claude-info" }]);

    // Idempotency: if the user later removes claude-info, a second import must NOT resurrect it.
    draft.accounts = draft.accounts.filter((a) => a.id !== "claude-info");
    const second = await importLegacyStateInto(draft, { legacyDir: dir });
    expect(second.importedAccounts).toEqual([]);
    expect(draft.accounts.find((a) => a.id === "claude-info")).toBeUndefined();

    // Legacy usage readings load cleanly.
    const readings = await loadLegacyUsageReadings(dir);
    expect(readings.get("claude-info")?.windows[0]?.usedPercent).toBe(34);
  });
});

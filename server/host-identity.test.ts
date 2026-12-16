import { describe, expect, it } from "vitest";
import { formatHostIdentity } from "../shared/format";
import { StateViewSchema } from "../shared/model";
import { currentHostInfo } from "./machine";

describe("Host identity reporting and formatting", () => {
  it("normalizes OS platform, hostname fallback, and userInfo errors in currentHostInfo", () => {
    expect(currentHostInfo("darwin", "arm64", "MacBook-Pro.local", () => "alice")).toEqual({
      hostname: "MacBook-Pro.local",
      platform: "darwin",
      arch: "arm64",
      username: "alice",
    });
    expect(currentHostInfo("linux", "x64", "gpu-dev-01", () => "worker")).toEqual({
      hostname: "gpu-dev-01",
      platform: "linux",
      arch: "x64",
      username: "worker",
    });
    expect(currentHostInfo("win32", "x64", "DEV-WIN", () => "dev")).toEqual({
      hostname: "DEV-WIN",
      platform: "win32",
      arch: "x64",
      username: "dev",
    });
    expect(
      currentHostInfo("freebsd", "amd64", "   ", () => {
        throw new Error("no passwd entry");
      }),
    ).toEqual({
      hostname: "unknown-host",
      platform: "other",
      arch: "amd64",
      username: null,
    });
  });

  it("formats host labels and hostnames cleanly without redundant duplication", () => {
    expect(
      formatHostIdentity({
        hostLabel: "MacBook Pro",
        hostInfo: { hostname: "MacBook-Pro.local", platform: "darwin", arch: "arm64", username: "dev" },
      }),
    ).toEqual({
      primary: "MacBook Pro",
      meta: "macOS",
      full: "MacBook Pro · macOS",
    });

    expect(
      formatHostIdentity({
        hostLabel: "회사 서버",
        hostInfo: { hostname: "gpu-dev-01", platform: "linux", arch: "x64", username: "dev" },
      }),
    ).toEqual({
      primary: "회사 서버",
      meta: "gpu-dev-01 · Linux",
      full: "회사 서버 · gpu-dev-01 · Linux",
    });

    expect(formatHostIdentity({ hostLabel: "Local", hostInfo: null })).toEqual({
      primary: "Local",
      meta: null,
      full: "Local",
    });

    expect(
      formatHostIdentity({
        hostLabel: "   ",
        hostInfo: { hostname: "build-box.local", platform: "darwin", arch: "arm64", username: null },
      }),
    ).toEqual({
      primary: "build-box",
      meta: "macOS",
      full: "build-box · macOS",
    });
  });

  it("defaults hostInfo to null for legacy StateView snapshots and accepts populated hostInfo", () => {
    const base = {
      accounts: [],
      agents: [],
      logins: [],
      providers: {},
      canReopen: false,
      showComposerPill: true,
      warnings: [],
    };
    const legacy = StateViewSchema.parse(base);
    expect(legacy.hostInfo).toBeNull();

    const populated = StateViewSchema.parse({
      ...base,
      hostInfo: { hostname: "gpu-dev-01", platform: "linux", arch: "x64", username: "ops" },
    });
    expect(populated.hostInfo).toEqual({
      hostname: "gpu-dev-01",
      platform: "linux",
      arch: "x64",
      username: "ops",
    });
  });
});

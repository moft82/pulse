import { existsSync } from "node:fs";
import { arch as osArch, hostname as osHostname, userInfo as osUserInfo } from "node:os";
import type { HostInfo } from "../shared/model";

export function canSignInWithBrowser(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): boolean {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return false;
  if (platform === "darwin" || platform === "win32") return true;
  if (exists("/.dockerenv") || exists("/run/.containerenv")) return false;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** Collects host OS and hostname metadata so multi-host Paseo clients identify this machine. */
export function currentHostInfo(
  platform: string = process.platform,
  arch: string = osArch(),
  hostName: string = osHostname(),
  readUser: () => string | null = () => osUserInfo().username,
): HostInfo {
  const normalizedPlatform: HostInfo["platform"] =
    platform === "darwin" || platform === "linux" || platform === "win32" ? platform : "other";
  let username: string | null = null;
  try {
    username = readUser()?.trim() || null;
  } catch {
    username = null;
  }
  return {
    hostname: hostName.trim() || "unknown-host",
    platform: normalizedPlatform,
    arch: arch.trim(),
    username,
  };
}

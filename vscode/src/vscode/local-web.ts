import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as vscode from "vscode";
import {
  DEFAULT_LOCAL_PORT,
  startLocalDashboardServer,
  type LocalDashboardServerHandle,
  type LocalDashboardSnapshot,
} from "../../../cli/src/local-server";

export class LocalWebDashboardManager implements vscode.Disposable {
  private handle: LocalDashboardServerHandle | null = null;
  private startPromise: Promise<string> | null = null;
  private readonly version: string;

  constructor(
    private readonly extensionPath: string,
    private readonly getSnapshot: () => Promise<LocalDashboardSnapshot>,
    version = "0.2.0",
  ) {
    this.version = version;
  }

  currentUrl(): string | null {
    return this.handle?.url ?? null;
  }

  private resolveWebAssets(): { webDir: string; fallbackIconPath?: string } {
    const packagedWeb = join(this.extensionPath, "dist", "web");
    if (existsSync(join(packagedWeb, "index.html"))) {
      return { webDir: packagedWeb };
    }
    return {
      webDir: resolve(this.extensionPath, "..", "site", "analyzer"),
      fallbackIconPath: resolve(this.extensionPath, "..", "site", "images", "icon.png"),
    };
  }

  async ensureStarted(preferredPort = DEFAULT_LOCAL_PORT): Promise<string> {
    if (this.handle) return this.handle.url;
    if (this.startPromise) return this.startPromise;

    const port = Number.isInteger(preferredPort) && preferredPort >= 1024 && preferredPort <= 65535 ? preferredPort : DEFAULT_LOCAL_PORT;
    const assets = this.resolveWebAssets();

    this.startPromise = startLocalDashboardServer({
      origin: "vscode",
      version: this.version,
      webDir: assets.webDir,
      fallbackIconPath: assets.fallbackIconPath,
      port,
      allowFallbackPort: true,
      getSnapshot: this.getSnapshot,
    })
      .then((srv) => {
        this.handle = srv;
        return srv.url;
      })
      .finally(() => {
        this.startPromise = null;
      });

    return this.startPromise;
  }

  dispose(): void {
    if (this.handle) {
      const target = this.handle;
      this.handle = null;
      void target.close().catch(() => undefined);
    }
  }
}

import { Platform } from "react-native";

/**
 * Browser-only download helper isolated in `client/web.ts` per Paseo's cross-platform rules.
 * Returns true if the browser download was triggered; false on native mobile platforms where the
 * caller falls back to clipboard copy and daemon file export.
 */
export function triggerWebDownload(filename: string, mimeType: string, content: string): boolean {
  if (Platform.OS !== "web") return false;
  const g = globalThis as unknown as {
    document?: {
      createElement(tag: string): { href: string; download: string; click(): void; remove(): void };
      body?: { appendChild(el: unknown): void };
    };
    URL?: { createObjectURL(blob: unknown): string; revokeObjectURL(url: string): void };
    Blob?: new (parts: string[], options?: { type?: string }) => unknown;
  };
  if (!g.document || !g.URL || !g.Blob) return false;
  try {
    const blob = new g.Blob([content], { type: mimeType });
    const url = g.URL.createObjectURL(blob);
    const link = g.document.createElement("a");
    link.href = url;
    link.download = filename;
    g.document.body?.appendChild(link);
    link.click();
    link.remove();
    g.URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

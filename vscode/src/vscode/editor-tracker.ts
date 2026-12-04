import { dirname } from "node:path";
import * as vscode from "vscode";
import type { EditorActivityRecord } from "../../../shared/time-model";
import { EditorActivityLedger, EditorActivitySessionizer, normalizeEditorAppName } from "../core/editor-activity";
import { resolveProject } from "../core/project-normalizer";

const HEARTBEAT_DEBOUNCE_MS = 2_000;
const ALLOWED_SCHEMES = new Set(["file", "untitled", "vscode-remote"]);

export class EditorActivityTracker implements vscode.Disposable {
  private readonly sessionizer: EditorActivitySessionizer;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly lastHeartbeatByBucket = new Map<string, number>();
  private flushTimer: ReturnType<typeof setInterval>;

  constructor(
    private readonly ledger: EditorActivityLedger,
    private readonly onRecorded: () => void,
  ) {
    this.sessionizer = new EditorActivitySessionizer({
      idleTimeoutMs: this.readIdleTimeoutMs(),
    });

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("pulse.editorIdleTimeoutSeconds")) {
          this.sessionizer.setIdleTimeoutMs(this.readIdleTimeoutMs());
        }
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length === 0) return;
        this.handleDocumentEvent(e.document);
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        this.handleDocumentEvent(doc);
      }),
      vscode.window.onDidChangeTextEditorSelection((e) => {
        if (
          e.kind !== vscode.TextEditorSelectionChangeKind.Keyboard &&
          e.kind !== vscode.TextEditorSelectionChangeKind.Mouse
        ) {
          return;
        }
        this.handleDocumentEvent(e.textEditor.document);
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor) this.handleDocumentEvent(editor.document);
      }),
      vscode.window.onDidChangeWindowState((state) => {
        if (!state.focused) void this.flushIdle();
      }),
    );

    this.flushTimer = setInterval(() => {
      void this.flushIdle();
    }, 30_000);
    this.flushTimer.unref?.();
  }

  private isEnabled(): boolean {
    return vscode.workspace.getConfiguration("pulse").get<boolean>("trackEditorActivity", true);
  }

  private readIdleTimeoutMs(): number {
    const sec = vscode.workspace.getConfiguration("pulse").get<number>("editorIdleTimeoutSeconds", 120);
    return Math.max(30, Math.min(600, Number.isFinite(sec) ? sec : 120)) * 1_000;
  }

  private handleDocumentEvent(doc: vscode.TextDocument): void {
    if (!this.isEnabled()) return;
    if (!ALLOWED_SCHEMES.has(doc.uri.scheme)) return;

    const folder = vscode.workspace.getWorkspaceFolder(doc.uri) ?? vscode.workspace.workspaceFolders?.[0];
    const candidatePath =
      folder?.uri.fsPath ??
      (doc.uri.scheme === "file" ? dirname(doc.uri.fsPath) : null);
    const language = doc.languageId || "plaintext";
    const debounceKey = `${candidatePath ?? "untitled"}:${language}`;

    const nowMs = Date.now();
    const last = this.lastHeartbeatByBucket.get(debounceKey) ?? 0;
    if (nowMs - last < HEARTBEAT_DEBOUNCE_MS) return;
    this.lastHeartbeatByBucket.set(debounceKey, nowMs);

    void this.recordAsync(candidatePath, language, nowMs);
  }

  private async recordAsync(candidatePath: string | null, language: string, nowMs: number): Promise<void> {
    const proj = await resolveProject(candidatePath);
    const flushed = this.sessionizer.recordEvent({
      projectId: proj.projectId,
      projectName: proj.projectName,
      projectRoot: proj.projectRoot,
      editor: normalizeEditorAppName(vscode.env.appName),
      language,
      nowMs,
    });
    if (flushed.length > 0) {
      for (const rec of flushed) {
        await this.ledger.append(rec).catch(() => undefined);
      }
      this.onRecorded();
    }
  }

  async flushIdle(): Promise<void> {
    const flushed = this.sessionizer.flushIfIdle(Date.now());
    if (flushed.length === 0) return;
    for (const rec of flushed) {
      await this.ledger.append(rec).catch(() => undefined);
    }
    this.onRecorded();
  }

  peekInFlight(): EditorActivityRecord | null {
    return this.sessionizer.peekInFlight(Date.now());
  }

  dispose(): void {
    clearInterval(this.flushTimer);
    for (const d of this.disposables) d.dispose();
    const remaining = this.sessionizer.flushAll();
    for (const rec of remaining) {
      void this.ledger.append(rec).catch(() => undefined);
    }
  }
}

# Changelog

All notable changes to **Pulse AI** (`paseo-pulse` & `pulse-vscode`) will be documented in this file.

## [0.1.0] - 2026-12-02

### Added
- **Unified Monorepo (`moft82/pulse`)**: Houses both the Paseo plugin (`/` root) and the standalone VS Code / Cursor / Windsurf / Antigravity IDE extension (`vscode/`) sharing a single `shared/` core.
- **Overview Dashboard & Standup Digests**: Today's deduplicated project time, active AI turns, 4-provider readiness, 7-day model efficiency snapshot, and one-click Daily / 7-Day Standup Digest copy.
- **Per-Project Time Ledger & Model Efficiency**: Git worktree unification, parallel-deduplicated wall-clock vs active AI turn time, multi-repo Client/Task groups, per-model average turn & success rate analytics, and Markdown / UTF-8 BOM CSV / JSON exports.
- **Policy-Safe Multi-Account Routing**: Claude & Codex multi-account routing/switching, Antigravity single-login manual-only quota checks, and Grok folder-pinned context isolation.
- **Standalone VS Code Extension (`pulse-vscode-0.1.0.vsix`)**: Automatic Claude Code & Codex CLI JSONL session parsing, terminal shell execution tracking, Status Bar + QuickPick account switcher (`environmentVariableCollection`), and Sidebar Webview Dashboard.
- **Bilingual UI**: Full English & Korean (`en` / `ko`) translations.

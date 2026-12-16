<p align="center">
  <img src="./images/icon.png" alt="Pulse AI Logo" width="96" height="96" />
</p>

# Pulse AI for VS Code

**Standalone AI developer telemetry, per-project time tracking, model efficiency analytics, and policy-safe multi-account terminal switching for VS Code, Cursor, Windsurf, and Antigravity IDE.**

Works **100% standalone** (no external daemon required) across **Claude Code**, **Codex CLI**, **Antigravity (`agy`)**, and **Grok CLI**.

---

## Features

- **Status Bar Telemetry**:
  - Live today's project AI time (`$(pulse) 1h 42m`) — click to open the Pulse Dashboard.
  - Active AI account & peak quota (`$(account) Claude: rnd · 34%`) — click to switch accounts via QuickPick.
- **Automatic Per-Project Time Tracking (Zero Setup)**:
  - Parses local **Claude Code** (`~/.claude/projects/**/*.jsonl`) and **Codex CLI** (`~/.codex/sessions/**/*.jsonl`) session transcripts automatically with mtime+size caching.
  - Captures **Antigravity (`agy`)** and **Grok** terminal sessions via VS Code's Terminal Shell Execution API.
  - Tracks **Keyboard & Editor Coding Activity** via official editor events (`pulse.trackEditorActivity`, configurable `pulse.editorIdleTimeoutSeconds`) stored locally in `~/.pulse-vscode/editor-activity/*.jsonl` — logs only workspace, language ID, duration, and event count (zero keystrokes, code snippets, or filenames).
  - Unifies Git worktrees under one project root and deduplicates overlapping parallel intervals (`Wall-Clock`, `Active AI`, `Editor Coding`, and `Combined Total Work`).
- **Model Efficiency & Standup Digests**:
  - Compares per-model average turn time, turn count, and success rate (`%`).
  - One-click **Daily / 7-Day Standup Digest** copy for Slack or Notion, plus **Markdown, UTF-8 BOM CSV, and JSON** exports.
- **Policy-Safe Multi-Account Terminal Switching**:
  - Injects `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and `GROK_HOME` into integrated terminals via VS Code's `environmentVariableCollection`.
  - Pin specific workspace folders to dedicated work/personal accounts.
  - Strictly enforces vendor terms: **Claude**, **Codex**, and **Grok** use isolated homes (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`) with priority tiers and folder pinning; **Antigravity** enforces a single official login with manual checks (60s cooldown) and optional opt-in 30-minute refresh.
  - Automatically detects existing isolated accounts from `~/.paseo/paseo-pulse` or `~/.paseo/paseo-accounts` with zero re-login.
- **Full-Width Local Web Dashboard**:
  - Click **Full Web ↗** in the Pulse sidebar (or run `Pulse: Open Full Web Dashboard`) to open a local `127.0.0.1:4290` browser dashboard with full-screen charts, OpenCodex token/cache telemetry, PNG share cards, and CSV/Markdown exports — strictly loopback-only with zero uploads.
- **Multilingual UI**: Automatic English, Korean, Japanese, and Simplified Chinese (`en` / `ko` / `ja` / `zh`) support matching your VS Code locale.

---

## Commands

- `Pulse: Open Dashboard`
- `Pulse: Switch AI Account`
- `Pulse: Copy Daily Standup Digest`
- `Pulse: Copy 7-Day Standup Digest`
- `Pulse: Refresh Quotas`
- `Pulse: Export Project Time Report`
- `Pulse: Open Terminal with Active Account`
- `Pulse: Test OpenCodex Gateway & List Models`
- `Pulse: Open Full Web Dashboard`

---

## Development & Packaging

```bash
git clone https://github.com/moft82/pulse.git
cd pulse/vscode
npm install
npm run typecheck
npm test
npm run package   # produces pulse-vscode-0.4.1.vsix
```

Install the local `.vsix` in VS Code / Cursor / Antigravity IDE:
```bash
code --install-extension pulse-vscode-0.4.1.vsix
```

---

## Security & License

All state, caches, and exports stay strictly local under `~/.pulse-vscode/` (`0700`/`0600`). OAuth tokens and API keys are never written to time ledgers or exported reports.

Pulse AI Source-Available License © 2026 [moft82](https://github.com/moft82) (`dmg04023@gmail.com`). Free for personal and internal use; commercial resale or paid redistribution requires prior written permission. See [LICENSE](./LICENSE).

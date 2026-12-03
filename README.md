<div align="center">
  <img src="./images/icon.png" alt="Pulse AI Logo" width="96" height="96" />
  <h1>Pulse AI</h1>
  <p>
    <strong>All-in-one AI developer telemetry, per-project time tracking, model efficiency analytics, and policy-safe multi-account routing</strong><br />
    for <a href="https://paseo.sh/plugins/moft82/pulse">Paseo</a>, VS Code, Cursor, Windsurf, and Antigravity IDE.
  </p>

  <p>
    <a href="https://paseo.sh/plugins/moft82/pulse"><img src="https://img.shields.io/badge/Paseo_Marketplace-Published-20744A?style=flat-square" alt="Paseo Marketplace" /></a>
    <a href="https://github.com/moft82/pulse/releases"><img src="https://img.shields.io/github/v/release/moft82/pulse?style=flat-square&color=0ea5e9&label=Release" alt="Latest Release" /></a>
    <a href="https://github.com/moft82/pulse/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/moft82/pulse/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" /></a>
    <img src="https://img.shields.io/badge/Providers-Claude_%7C_Codex_%7C_Antigravity_%7C_Grok-1f2937?style=flat-square" alt="Supported Providers" />
    <a href="./SECURITY.md"><img src="https://img.shields.io/badge/Privacy-100%25_Local--First-10b981?style=flat-square" alt="100% Local-First Privacy" /></a>
  </p>

  <p>
    <a href="#1-paseo-0180">Install on Paseo</a> ·
    <a href="#2-vs-code--cursor--windsurf--antigravity-ide-standalone">VS Code / Cursor / Windsurf</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="./SECURITY.md">Security</a>
  </p>
</div>

<p align="center">
  <img src="./images/screenshot-overview.png" alt="Paseo Pulse Overview dashboard showing deduplicated wall-clock time, active AI turn time, 4-provider availability, today's projects, and 7-day model efficiency" width="100%" />
</p>

Built by [moft82](https://github.com/moft82) for developers working daily across **Claude**, **ChatGPT (Codex)**, **Antigravity (`agy`)**, and **Grok**.

---

## Why Pulse?

- **Stop guessing where your AI time went**: Running parallel agents or multiple Git worktrees inflates naive timers. Pulse unifies worktrees into one project and reports both **parallel-deduplicated `Wall-Clock`** time and cumulative **`Active AI`** turn time, with 1-click **Daily / 7-Day Standup Digest** copy for Slack or Notion.
- **Keep shipping through 5-hour & weekly limits**: Policy-safe multi-account routing for Claude & Codex with isolated homes (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`), priority tiers, balancing, and automatic failover — while strictly respecting Antigravity (single official login, manual quota check) and Grok (folder-pinned isolation only) vendor policies.
- **100% local-first privacy**: Zero prompt, code, or usage telemetry leaves your machine. Credential homes and ledgers are stored locally with `0700`/`0600` permissions, and OAuth tokens/API keys are never exposed via RPC, logs, or exports.
- **Multilingual out of the box**: Native English, Korean, Japanese, and Simplified Chinese (`en` / `ko` / `ja` / `zh`) UI across Paseo and VS Code.

---

## Two Targets, One Shared Core

| Target | Path | Install | Highlights |
|---|---|---|---|
| **Paseo Plugin (`paseo-pulse`)** | `/` (repo root) | [Paseo Marketplace](https://paseo.sh/plugins/moft82/pulse) or `paseo plugin install https://github.com/moft82/pulse` | Full daemon lifecycle hooks, automatic in-place failover, Codex continuation tab reuse, `/account` · `/time` · `/fork`, draft account picker, sidebar workspace time badges |
| **VS Code / Cursor / Windsurf / Antigravity IDE Extension (`pulse-vscode`)** | [`vscode/`](./vscode) | Download `.vsix` from [Releases](https://github.com/moft82/pulse/releases) | 100% standalone (no Paseo required), automatic Claude/Codex JSONL session tracking, terminal shell execution tracking, `environmentVariableCollection` account switching, Status Bar + Sidebar Webview |

Both targets share the exact same [`shared/`](./shared) schemas, vendor policy guardrails, time-tracking metrics, and Standup Digest formatter.

---

## Screenshots

### Accounts & Policy-Safe Quotas
<img src="./images/screenshot-accounts.png" alt="Paseo Pulse Accounts tab showing Claude and ChatGPT multi-account quotas, priority tiers, limited state, and Antigravity/Grok policy badges" width="100%" />

### Per-Project Time Ledger & Model Efficiency
<img src="./images/screenshot-time.png" alt="Paseo Pulse Time & Usage tab showing client/task groups, model efficiency comparison, daily usage bars, and MD/CSV/JSON exports" width="100%" />

---

## Key Capabilities

- **Overview Control Center**: Today's deduplicated project hours (`Wall-Clock`), `Active AI` turn time, 4-provider quota readiness, 7-day model reliability, and 1-click **Daily / 7-Day Standup Digest** copy.
- **Per-Project Time Ledger**:
  - Unifies multiple Git worktrees under a single project root (`git rev-parse --git-common-dir`).
  - Parallel-deduplicated `Wall-Clock` + cumulative `Active AI` turn time + midnight day splitting + multi-repo **Client / Task Groups**.
  - Exports **Markdown**, **UTF-8 BOM CSV** (Excel-safe), and **JSON**.
- **Model Efficiency Analytics**: Compares average turn duration, turn count, failed/wasted time, and success rate (`%`) across models and providers.
- **Policy-Safe Multi-Account Routing**:
  - **Claude & Codex**: Isolated homes (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`), priority tiers (*Use first / Normal / Only when others are out*), balancing, and failover.
  - **Antigravity (`agy`)**: Single official CLI login only + manual-only quota checks (60s cooldown) per Google ToS.
  - **Grok (`grok`)**: Folder-pinned context isolation (`GROK_HOME`) only per xAI AUP.
- **Multilingual UI**: Native English, Korean, Japanese, and Simplified Chinese (`en` / `ko` / `ja` / `zh`) support.

---

## Installation

### 1. Paseo (`>=0.18.0`)
Install directly from the **[Paseo Plugin Marketplace](https://paseo.sh/plugins/moft82/pulse)** or via CLI:
```bash
paseo plugin install https://github.com/moft82/pulse
```

### 2. VS Code / Cursor / Windsurf / Antigravity IDE (Standalone)
Download `pulse-vscode-0.1.0.vsix` from [GitHub Releases](https://github.com/moft82/pulse/releases) and install:
```bash
code --install-extension pulse-vscode-0.1.0.vsix
```

---

## Local Development

### Paseo Plugin (root)
```bash
npm install
npm run typecheck
npm test
npm run audit:mobile
paseo plugin install .
```

### VS Code Extension (`vscode/`)
```bash
cd vscode
npm install
npm run typecheck
npm test
npm run package   # builds pulse-vscode-0.1.0.vsix
```

---

## Security & License

See [SECURITY.md](./SECURITY.md) for credential isolation (`0700`/`0600`) and zero-token-exposure guarantees.

Licensed under the [Pulse AI Source-Available License](./LICENSE) © 2026 [moft82](https://github.com/moft82) (`dmg04023@gmail.com`). Free for personal and internal organizational use; commercial resale, paid redistribution, or hosted commercial offerings require prior written permission.
Portions of the Claude/Codex multi-account routing and home overlay architecture are derived from [`jgreys/paseo-accounts`](https://github.com/jgreys/paseo-accounts) (MIT License, © Greys / Kapybara).

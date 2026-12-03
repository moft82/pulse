<p align="center">
  <img src="./images/icon.png" alt="Pulse AI Logo" width="96" height="96" />
</p>

# Pulse AI (`moft82/pulse`)

**All-in-one AI developer telemetry, per-project time tracking, model efficiency analytics, and policy-safe multi-account routing — for [Paseo](https://paseo.sh), VS Code, Cursor, Windsurf, and Antigravity IDE.**

Built by [moft82](https://github.com/moft82) for developers working daily across **Claude**, **ChatGPT (Codex)**, **Antigravity (`agy`)**, and **Grok**.

---

## Two Targets, One Shared Core

| Target | Path | Install | Highlights |
|---|---|---|---|
| **Paseo Plugin (`paseo-pulse`)** | `/` (repo root) | `paseo plugin install https://github.com/moft82/pulse` | Full daemon lifecycle hooks, automatic in-place failover, Codex continuation tab reuse, `/account` · `/time` · `/fork`, draft account picker, sidebar workspace time badges |
| **VS Code / Cursor / Windsurf / Antigravity IDE Extension (`pulse-vscode`)** | [`vscode/`](./vscode) | Download `.vsix` from [Releases](https://github.com/moft82/pulse/releases) | 100% standalone (no Paseo required), automatic Claude/Codex JSONL session tracking, terminal shell execution tracking, `environmentVariableCollection` account switching, Status Bar + Sidebar Webview |

Both targets share the exact same [`shared/`](./shared) schemas, vendor policy guardrails, time-tracking metrics, and Standup Digest formatter.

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

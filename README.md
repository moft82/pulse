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
    <a href="https://moft82.github.io/pulse/analyzer/">Web Analyzer (No Install)</a> ·
    <a href="#3-pc-local-web-dashboard-cli-http1270014290">Local Web Dashboard (127.0.0.1:4290)</a> ·
    <a href="#1-paseo-0180">Install on Paseo</a> ·
    <a href="#2-vs-code--cursor--windsurf--antigravity-ide-standalone">VS Code / Cursor / Windsurf</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#faq">FAQ</a> ·
    <a href="./SECURITY.md">Security</a> ·
    <a href="./llms.txt">llms.txt</a>
  </p>
</div>

<p align="center">
  <img src="./images/screenshot-analyzer.png" alt="Pulse AI Web & Local Dashboard showing deduplicated Wall-Clock time, Active AI time, Editor Keyboard Coding by language, API-equivalent USD cost, and prompt cache savings" width="100%" />
</p>

> **Try immediately or run locally on `127.0.0.1:4290`:** Open the zero-upload **[Browser Web Analyzer](https://moft82.github.io/pulse/analyzer/)**, or launch the **[PC Local Web Dashboard](./cli/README.md)** (click **Full Web ↗** in VS Code, or install the release tarball `npm i -g https://github.com/moft82/pulse/releases/download/v0.4.1/moft82-pulse-local-0.4.1.tgz && pulse-local`) to auto-scan `~/.claude`, `~/.codex`, `~/.opencodex`, Paseo, and VS Code ledgers in real time.

**Pulse AI** (`moft82/pulse`) — available as the **[Paseo Pulse](https://paseo.sh/plugins/moft82/pulse)** plugin (`paseo-pulse`) and the standalone **Pulse AI for VS Code** extension (`pulse-vscode`) — is built by [moft82](https://github.com/moft82) for developers working daily across **Claude**, **ChatGPT (Codex)**, **Antigravity (`agy`)**, and **Grok**.

---

## Why Pulse?

- **Stop guessing where your AI time went**: Running parallel agents or multiple Git worktrees inflates naive timers. Pulse unifies worktrees into one project and reports both **parallel-deduplicated `Wall-Clock`** time and cumulative **`Active AI`** turn time, with 1-click **Daily / 7-Day Standup Digest** copy for Slack or Notion.
- **Keep shipping through 5-hour & weekly limits**: Policy-safe multi-account routing for Claude, Codex, & Grok with isolated homes (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `GROK_HOME`), priority tiers, balancing, and automatic failover — while respecting Antigravity (`agy`) single official login with manual checks and optional opt-in 30-minute auto-refresh.
- **100% local-first privacy**: Zero prompt, code, or usage telemetry leaves your machine. Credential homes and ledgers are stored locally with `0700`/`0600` permissions, and OAuth tokens/API keys are never exposed via RPC, logs, or exports.
- **Multilingual out of the box**: Native English, Korean, Japanese, and Simplified Chinese (`en` / `ko` / `ja` / `zh`) UI across Paseo and VS Code.

---

## Three Targets, One Shared Core

| Target | Path | Install | Highlights |
|---|---|---|---|
| **Paseo Plugin (`paseo-pulse`)** | `/` (repo root) | [Paseo Marketplace](https://paseo.sh/plugins/moft82/pulse) or `paseo plugin install https://github.com/moft82/pulse` | Full daemon lifecycle hooks, automatic in-place failover, Codex continuation tab reuse, `/account` · `/time` · `/fork`, draft account picker, sidebar workspace time badges, CLI Doctor & confirmed updater, Quick Settings modal, OpenCodex `local` / `gateway` integration |
| **VS Code / Cursor / Windsurf / Antigravity IDE Extension (`pulse-vscode`)** | [`vscode/`](./vscode) | Download `.vsix` from [Releases](https://github.com/moft82/pulse/releases) | 100% standalone (no Paseo required), automatic Claude/Codex/OpenCodex JSONL tracking, terminal shell execution tracking, `environmentVariableCollection` account switching, built-in **Full Web ↗** localhost dashboard |
| **PC Local Web Dashboard (`@moft82/pulse-local`)** | [`cli/`](./cli) | Release tarball or `npx @moft82/pulse-local` (once on npm) | Loopback HTTP dashboard (`http://127.0.0.1:4290`) with 0 runtime npm deps; auto-scans Claude, Codex, OpenCodex (`usage.jsonl` + `/v1/models`), Paseo & VS Code ledgers with worktree unification |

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
  - Parallel-deduplicated `Wall-Clock` + cumulative `Active AI` turn time + **Privacy-Safe Keyboard & Editor Coding** (`pulse.trackEditorActivity`, WakaTime-style idle sessionizer recording only language/duration — zero keystrokes, code, or filenames) + combined deduplicated `totalWorkMs` + midnight day splitting + multi-repo **Client / Task Groups**.
  - Exports **Markdown**, **UTF-8 BOM CSV** (Excel-safe), and **JSON**.
- **Model Efficiency Analytics**: Compares average turn duration, turn count, failed/wasted time, and success rate (`%`) across models and providers.
- **Policy-Safe Multi-Account Routing**:
  - **Claude, Codex, & Grok**: Isolated homes (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `GROK_HOME`), priority tiers (*Use first / Normal / Only when others are out*), folder pinning, balancing, and automatic failover.
  - **Antigravity (`agy`)**: Single official CLI login + manual quota checks (60s cooldown) with optional opt-in 30-minute auto-refresh (`agyAutoRefresh`, off by default) per Google ToS.
- **Multilingual UI**: Native English, Korean, Japanese, and Simplified Chinese (`en` / `ko` / `ja` / `zh`) support.
- **CLI Doctor, Outside-PATH Linking & 1-Click Installer/Updater**: Scans host `PATH` and Homebrew/nvm/npm directories (`claude`, `codex`, `agy`, `grok`, `ocx`), shows numeric CLI versions and official provider marks, links outside-PATH binaries cleanly, checks latest versions (`registry.npmjs.org`, `formulae.brew.sh/api/cask/*.json`, and `grok update --check --json`), shows manual copy-and-run commands for npm packages and official `curl`/`irm` scripts, and runs static allowlisted macOS Homebrew Cask installs/upgrades (`claude-code`, `codex`, `antigravity-cli`, `grok-build`) or built-in CLI self-updaters strictly on explicit user clicks.
- **OpenCodex (`ocx`) Local & Remote Gateway Modes**: Explicitly choose **Device program (`local`)** for live host `ocx` proxy/provider/account quotas (`~/.opencodex/usage.jsonl` + read-only `ocx` JSON) or **API registration (`gateway`)** to connect without local `ocx` via URL + API key (`/healthz`, `/v1/models`, `/v1/usage`, `/v1/hub-state`, `/v1/usage/windows`).
- **Quick Settings & Host Machine Identity Badge**: Top-right **Settings** trigger on the Paseo Pulse dashboard for fast mode toggling and threshold tuning alongside a host OS + machine badge when connected across multiple Paseo hosts.
- **Personal Hourly/Weekly Usage & Per-Machine Quota Share**: Separates non-cached **Actual Tokens** from **Cached Tokens** across today/calendar-week/hourly views via a lossless streaming local session scanner, and attributes this machine's exact share inside shared 5h/7d quota limits across multiple devices or teammates.
- **Turn Telemetry Logs, Prometheus `/metrics` & OpenTelemetry (OTLP/HTTP) Export**: Built-in turn log inspector, local Prometheus `/metrics` endpoint, opt-in OTLP/HTTP GenAI trace export (with redirect blocking & origin-bound headers), and opt-in **Pulse Sync v1** multi-device synchronization with privacy-safe `accountKey` matching.

---

## How Pulse Compares

| Feature | Pulse AI (`moft82/pulse`) | Naive IDE Timers | Cloud AI Telemetry | Single-Provider Scripts |
|---|---|---|---|---|
| **Git worktree unification** | Yes (`--git-common-dir`) | Usually split per folder | Varies | Rarely |
| **Parallel agent Wall-Clock dedup** | Yes (`Wall-Clock` vs `Active AI`) | No (double-counts) | Partial | No |
| **4-provider coverage (Claude, Codex, agy, Grok)** | Yes | Editor-only | Partial | Single CLI only |
| **CLI Doctor & OpenCodex (`ocx`) modes** | Yes (Doctor, 1-click Brew Cask/updater, local & remote `ocx`) | No | No | Partial |
| **Policy-safe multi-account routing** | Yes (Claude/Codex/Grok failover; agy ToS-safe) | No | No | Risky / ad-hoc |
| **100% local-first (zero prompt/code upload)** | Yes (`0700`/`0600`, local JSONL) | Usually | No (cloud upload) | Usually |
| **Standup Digest & MD / CSV / JSON export** | 1-click Markdown + BOM CSV + JSON | Basic CSV | Dashboard-locked | Raw JSON |

---

## Installation

### 1. Paseo (`>=0.18.0`)
Install directly from the **[Paseo Plugin Marketplace](https://paseo.sh/plugins/moft82/pulse)** or via CLI:
```bash
paseo plugin install https://github.com/moft82/pulse
```

### 2. VS Code / Cursor / Windsurf / Antigravity IDE (Standalone)
Download `pulse-vscode-0.4.1.vsix` from [GitHub Releases](https://github.com/moft82/pulse/releases) and install:
```bash
code --install-extension pulse-vscode-0.4.1.vsix
```

Run **`Pulse: Open Full Web Dashboard`** (or click **Full Web ↗** in the sidebar) to launch the full-width local browser dashboard at `http://127.0.0.1:4290`.

### 3. PC Local Web Dashboard CLI (`http://127.0.0.1:4290`)
```bash
# Direct install from GitHub Release v0.4.1:
npm i -g https://github.com/moft82/pulse/releases/download/v0.4.1/moft82-pulse-local-0.4.1.tgz
pulse-local

# Or from this repo:
cd cli && npm install && npm run build && node dist/cli.js
```

---

## FAQ

### How does Pulse AI track Claude Code and Codex time across multiple Git worktrees?
Pulse resolves each workspace's shared repository root via `git rev-parse --git-common-dir`, merging activity across feature worktrees into a single project ledger while keeping optional Client / Task groups across multiple repositories.

### What is the difference between Wall-Clock time and Active AI Turn time?
**Wall-Clock** merges overlapping turn intervals so running two or three agents in parallel only counts real elapsed calendar time once. **Active AI** sums the individual turn durations across every agent so you can see both human calendar hours and total AI compute time side by side.

### Can I use Pulse AI in VS Code, Cursor, Windsurf, or Antigravity IDE without Paseo?
Yes. `pulse-vscode` (located in [`vscode/`](./vscode)) is 100% standalone with no daemon required. It parses local Claude Code (`~/.claude/projects/**/*.jsonl`) and Codex CLI (`~/.codex/sessions/**/*.jsonl`) logs automatically and captures Antigravity and Grok runs via VS Code Terminal Shell Execution.

### How does Pulse AI handle multi-account switching safely under each provider's terms?
Pulse enforces each vendor's policy in code: **Claude**, **Codex**, and **Grok** use isolated credential homes (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `GROK_HOME`) with priority tiers, folder pinning, and automatic failover; **Antigravity (`agy`)** enforces a single official CLI login with manual quota checks (60s cooldown) and optional opt-in 30-minute auto-refresh.

### Does Pulse AI upload prompts, source code, or OAuth tokens to any server?
No. All state, credential homes, ledgers, and exports stay local under `$PASEO_HOME/paseo-pulse/` (Paseo) or `~/.pulse-vscode/` (VS Code) with `0700`/`0600` permissions. Prompts, diffs, and tokens are never uploaded, logged, returned via RPC, or included in exports.

### How do I generate daily standup reports or client billing exports?
Open the Overview or Time & Usage tab to copy a formatted **Daily** or **7-Day Standup Digest** in Markdown in one click, or export **Markdown**, Excel-safe **UTF-8 BOM CSV**, or **JSON** reports filtered by project, client group, provider, or date range.

### How does Pulse AI work with OpenCodex (`ocx`) on machines with or without `ocx` installed?
In OpenCodex mode, Pulse provides two explicit connection modes: **Device program (`local`)** inspects this machine's `ocx` CLI (live proxy status, provider quotas, and pooled accounts) plus `~/.opencodex/usage.jsonl` without injecting remote env vars; **API registration (`gateway`)** works with zero local `ocx` installation by injecting your gateway URL and API key into Claude/Codex/Grok sessions and querying `/healthz`, `/v1/models`, `/v1/usage`, `/v1/hub-state`, and `/v1/usage/windows`.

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
npm run package   # builds pulse-vscode-0.4.1.vsix
```

### PC Local Web Dashboard CLI (`cli/`)
```bash
cd cli
npm install
npm run typecheck
npm test
npm run build     # bundles dist/cli.js + copies site/analyzer to dist/web
```

---

## Security & License

See [SECURITY.md](./SECURITY.md) for credential isolation (`0700`/`0600`) and zero-token-exposure guarantees.

Licensed under the [Pulse AI Source-Available License](./LICENSE) © 2026 [moft82](https://github.com/moft82) (`dmg04023@gmail.com`). Free for personal and internal organizational use; commercial resale, paid redistribution, or hosted commercial offerings require prior written permission.
Portions of the Claude/Codex multi-account routing and home overlay architecture are derived from [`jgreys/paseo-accounts`](https://github.com/jgreys/paseo-accounts) (MIT License, © Greys / Kapybara).

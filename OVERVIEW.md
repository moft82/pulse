# Paseo Pulse

All-in-one AI developer telemetry, per-project time tracking, model efficiency analytics, and policy-safe multi-account routing across **Claude**, **ChatGPT (Codex)**, **Antigravity (`agy`)**, and **Grok**.

## Key capabilities

- **Overview & Standup Digests**: Track today's deduplicated project time, provider readiness, and 7-day model reliability at a glance. Copy a clean Markdown standup digest for Slack or Notion in one click.
- **Per-Project Time Ledger**: Automatically records agent turns in a local monthly JSONL ledger, merges Git worktrees under one project, groups multi-repo clients/tasks, and exports Markdown, UTF-8 BOM CSV, or JSON reports.
- **Model Efficiency Comparison**: Compare average turn duration, success rate, and wasted failure time across models and providers.
- **Policy-Safe Multi-Account Routing**:
  - **Claude & Codex**: Isolated credential homes share conversation history, skills, and MCP configuration with automatic failover, priority tiers, and early turn-end switching.
  - **Antigravity (`agy`)**: Single official CLI login with manual-only quota checks following Google Antigravity's terms.
  - **Grok (`grok`)**: Folder-pinned context isolation (`GROK_HOME`) for separating personal and client work without automated cycling.
- **In-Chat Controls & Multilingual UI**: Draft account selector, active chat switcher, `/account`, `/time`, and `/fork` commands, with native English, Korean, Japanese, and Simplified Chinese (`en` / `ko` / `ja` / `zh`) UI support.

## Requirements

- Requires **Paseo 0.18.0 or later**.
- Uses official provider CLIs installed on the daemon host (`claude`, `codex`, `agy`, `grok`). The plugin never installs external binaries automatically.

## Data access and privacy

- All state, isolated credential homes, time ledgers, and exports remain local under `$PASEO_HOME/paseo-pulse/` (`0700` directories, `0600` files).
- OAuth tokens and API keys are never returned via RPC, logged, or written into time ledgers or exported reports.
- Optional webhook delivery is disabled unless you explicitly configure a webhook URL in preferences.

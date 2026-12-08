# Paseo Pulse

All-in-one AI developer telemetry, per-project time tracking, token/cache API cost analytics, OpenCodex gateway/runtime visibility, CLI Doctor & confirmed updater, and policy-safe multi-account routing across **Claude**, **ChatGPT (Codex)**, **Antigravity (`agy`)**, **Grok**, and **OpenCodex (`ocx`)**.

## Key capabilities

- **Overview, Token Cost & Standup Digests**: Track today's deduplicated project time, active turns, provider readiness, API-equivalent USD cost & prompt cache savings, and 7-day model reliability at a glance. Copy a Markdown standup digest for Slack or Notion in one click, or adjust frequent toggles and modes from the **Quick Settings** modal.
- **Per-Project Time Ledger**: Automatically records agent turns in a local monthly JSONL ledger, merges Git worktrees under one project, groups multi-repo clients/tasks, and exports Markdown, UTF-8 BOM CSV, or JSON reports.
- **Opt-In Multi-Device Sync (Pulse Sync v1)**: Optionally sync allowlisted turn duration, token cost, and normalized Git `repoKey` metadata across devices with a SaaS or self-hosted `pulse-cloud` endpoint (disabled by default; `standard` or local HMAC `strict` project privacy; enforces `redirect: "error"` and origin-bound `Bearer` tokens).
- **Model Efficiency Comparison**: Compare average turn duration, token usage, success rate, and wasted failure time across models and providers.
- **Policy-Safe Multi-Account Routing**:
  - **Claude & Codex**: Isolated credential homes share conversation history, skills, and MCP configuration with automatic failover, priority tiers, and early turn-end switching.
  - **Antigravity (`agy`)**: Single official CLI login with manual-only quota checks following Google Antigravity's terms.
  - **Grok (`grok`)**: Folder-pinned context isolation (`GROK_HOME`) for separating personal and client work without automated cycling.
- **CLI Doctor, Outside-PATH Linking & Confirmed Updater**: Scans host `PATH` and standard local/nvm/Homebrew directories for `claude`, `codex`, `agy`, `grok`, and `ocx`, links binaries found outside the daemon `PATH`, and checks read-only version metadata (`https://registry.npmjs.org/<package>/latest` for npm CLIs and `grok update --check --json`). Global npm package commands (`@anthropic-ai/claude-code`, `@openai/codex`, `@bitkyc08/opencodex`) are presented strictly as **manual copy-and-run instructions** and are never executed by the daemon. After explicit user confirmation in the dialog, the daemon can execute only static macOS Homebrew Cask commands (`brew install|upgrade --cask claude-code|codex`) and built-in CLI self-updaters (`claude`/`codex`/`agy`/`grok update`). (`agy`, `grok`, and `ocx` installation remain manual/guided.)
- **OpenCodex (`ocx`) Mode (`Device program` vs. `API registration`)**:
  - **Device program (local `ocx`)**: Inspects this host's running `ocx` CLI via read-only `--json` commands (`ocx status`, `ocx provider list`, `ocx provider quota`, `ocx account list --quota`) and `~/.opencodex/usage.jsonl` without injecting remote env vars.
  - **API registration (remote gateway)**: Connects directly to your configured OpenCodex gateway URL & API key without requiring `ocx` locally, injects gateway env vars for Claude/Codex/Grok sessions, and probes `/healthz`, `/v1/models`, `/v1/usage`, `/v1/hub-state`, and `/v1/usage/windows` with HTTP redirects rejected (`redirect: "error"`) so gateway API keys are never forwarded across origins.
- **In-Chat Controls & Multilingual UI**: Draft account selector, active chat switcher, `/account`, `/time`, and `/fork` commands, with native English, Korean, Japanese, and Simplified Chinese (`en` / `ko` / `ja` / `zh`) UI support.

## Requirements

- Requires **Paseo 0.18.0 or later**.
- Official provider CLIs (`claude`, `codex`, `agy`, `grok`, `ocx`) on the daemon host (optional when using OpenCodex **API registration** mode with a remote gateway). The plugin never downloads or installs software without your explicit confirmation.

## Data access and privacy

- All state, isolated credential homes, saved gateway profiles, time ledgers, and exports remain local under `$PASEO_HOME/paseo-pulse/` (`0700` directories, `0600` files).
- OAuth tokens and API keys are never returned via RPC, logged, or written into time ledgers or exported reports.
- Saved OpenCodex API keys (in both preferences and gateway profiles) stay strictly bound to the gateway origin they were configured for, and OpenCodex HTTP requests reject redirects rather than forwarding credentials to another host.
- When opt-in **Multi-Device Sync** is enabled, Pulse Sync requests send only allowlisted turn timing/token/repoKey metadata over HTTPS (or local/intranet HTTP), reject HTTP redirects (`redirect: "error"`), keep the `syncApiToken` strictly bound to its configured server origin, and never transmit local file paths, credentials, or prompts. When disabled (default), zero sync requests are sent.
- Optional alert webhooks, `registry.npmjs.org` latest-version lookups, and user-configured OpenCodex gateway HTTP requests are the only outbound network connections beyond provider usage endpoints.

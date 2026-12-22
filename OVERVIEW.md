# Paseo Pulse

**Never hit a rate limit mid-turn — and know exactly where your AI time and tokens went.**

Paseo Pulse is the local-first control center for Paseo (`>=0.18.0`): automatic multi-account failover across **Claude**, **ChatGPT (Codex)**, and **Grok**, **Antigravity (`agy`)** quota tracking, 1-click macOS CLI Doctor/install/update, deduplicated per-project time & actual-token analytics, and OpenCodex (`ocx`) runtime visibility — all inside a clean 3-tab interface (**Accounts**, **Time**, **Projects**) with zero prompt or credential uploads.

Install in one command: `paseo plugin install moft82/pulse`

## Key capabilities

- **Multi-Account Failover & Policy Safeguards**:
  - **Claude, Codex, & Grok**: Isolated credential homes (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`) share non-secret settings and history with folder pinning, priority tiers, balancing, and automatic failover; main CLI logins are auto-detected only when actively signed in.
  - **Antigravity (`agy`)**: Single official CLI login with manual quota checks and optional opt-in 30-minute auto-refresh (`agyAutoRefresh`, off by default) following Google Antigravity's terms.
- **Per-Machine Quota Share & Host Identity Badge**: Highlights how much of each 5-hour or 7-day quota window was consumed by this machine versus synced devices or team members sharing the account, and shows an OS + hostname badge when switching across remote Paseo hosts.
- **CLI Doctor, Outside-PATH Linking & User-Triggered Installer/Updater**: Scans host `PATH` and standard local/nvm/Homebrew directories for `claude`, `codex`, `agy`, `grok`, and `ocx`, displays numeric CLI versions and official provider marks, links binaries found outside the daemon `PATH`, and checks read-only version metadata (`https://registry.npmjs.org/<package>/latest` for npm CLIs, `grok update --check --json`, and read-only `https://formulae.brew.sh/api/cask/antigravity-cli.json` / `grok-build.json` Homebrew Cask metadata lookups). Global npm package commands (`@anthropic-ai/claude-code`, `@openai/codex`, `@bitkyc08/opencodex`) are presented strictly as **manual copy-and-run instructions** and are rejected by `server/cli-manager.ts` (never executed by the daemon). Static allowlisted macOS Homebrew Cask installs and upgrades cover all 4 core CLIs (`brew install|upgrade --cask claude-code|codex|antigravity-cli|grok-build`) alongside built-in CLI self-updaters (`claude`/`codex`/`agy`/`grok update`), triggered strictly on explicit **Install** or **Update** user clicks — zero background or automatic installs/updates occur. (`ocx` and non-macOS CLI installs remain manual/guided.)
- **Deduplicated Project Time, Actual Tokens & Standup Digests**: Track today's and this week's deduplicated Wall-Clock vs. Active AI turn time, hourly activity breakdown, non-cached **Actual Tokens** vs. **Cached Tokens**, API-equivalent USD cost & prompt cache savings, and 7-day model reliability. Merges Git worktrees under one project, links workspaces via checkboxes, supports independent parent/child collection toggles, and copies Markdown standup digests in one click.
- **Turn Telemetry Logs & Opt-In OpenTelemetry Export**: Filterable per-turn telemetry log table and optional OTLP/HTTP GenAI trace exporter (disabled by default, enforces `redirect: "error"` and origin-bound HTTP headers).
- **Opt-In Multi-Device Sync (Pulse Sync v1)**: Optionally sync allowlisted turn duration, token cost, normalized Git `repoKey`, and deterministic privacy-safe `accountKey` (`acct:<16-hex>`) fingerprints with a SaaS or self-hosted `pulse-cloud` endpoint (disabled by default; `standard` or local HMAC `strict` project privacy; enforces `redirect: "error"` and origin-bound `Bearer` tokens; anonymized `/v1/sync/peer-usage` never exposes peer projects or identities in Time reports).
- **OpenCodex (`ocx`) Mode (`Device program` vs. `API registration`)**:
  - **Device program (local `ocx`)**: Inspects this host's running `ocx` CLI via read-only `--json` commands (`ocx status`, `ocx provider list`, `ocx provider quota`, `ocx account list --quota`) and `~/.opencodex/usage.jsonl` without injecting remote env vars.
  - **API registration (remote gateway)**: Connects directly to your configured OpenCodex gateway URL & API key without requiring `ocx` locally, injects gateway env vars for Claude/Codex/Grok sessions, and probes `/healthz`, `/v1/models`, `/v1/usage`, `/v1/hub-state`, and `/v1/usage/windows` with HTTP redirects rejected (`redirect: "error"`) so gateway API keys are never forwarded across origins.
- **In-Chat Controls & Multilingual UI**: Draft account selector, active chat switcher, `/account`, `/time`, and `/fork` commands, with native English, Korean, Japanese, and Simplified Chinese (`en` / `ko` / `ja` / `zh`) UI support.

## Requirements

- Requires **Paseo 0.18.0 or later**.
- Official provider CLIs (`claude`, `codex`, `agy`, `grok`, `ocx`) on the daemon host (optional when using OpenCodex **API registration** mode with a remote gateway). The plugin never installs or updates software automatically or in the background; supported installs and updates run only when you explicitly click **Install** or **Update**.

## Data access and privacy

- All state, isolated credential homes, saved gateway profiles, time ledgers, and exports remain local under `$PASEO_HOME/paseo-pulse/` (`0700` directories, `0600` files).
- `server/local-session-scanner.ts` performs read-only local parsing of `~/.claude/projects`, `~/.codex/sessions`, and `~/.opencodex/usage.jsonl` to extract token counts and turn durations locally; prompts and message bodies are never stored or transmitted.
- OAuth tokens and API keys are never returned via RPC, logged, or written into time ledgers or exported reports.
- Saved OpenCodex API keys (in both preferences and gateway profiles) stay strictly bound to the gateway origin they were configured for, and OpenCodex HTTP requests reject redirects rather than forwarding credentials to another host.
- When opt-in **Multi-Device Sync** is enabled, Pulse Sync requests send only allowlisted turn timing/token/`repoKey`/opaque `accountKey` (`acct:<16-hex>`) metadata over HTTPS (or local/intranet HTTP), reject HTTP redirects (`redirect: "error"`), keep the `syncApiToken` strictly bound to its configured server origin, and never transmit local file paths, raw emails/account labels, credentials, or prompts; anonymized shared-account peer metrics (`/v1/sync/peer-usage`) exclude project/user identifiers and never enter personal Time reports. When opt-in **OpenTelemetry (OTLP/HTTP)** export is enabled, headers stay bound to the configured collector origin and HTTP redirects are rejected. When disabled (default), zero sync or OTel requests are sent.
- Optional alert webhooks, `registry.npmjs.org` and `formulae.brew.sh/api/cask/*.json` read-only latest-version lookups, opt-in OTel collector / Pulse Sync requests, and user-configured OpenCodex gateway HTTP requests are the only outbound network connections beyond provider usage endpoints.

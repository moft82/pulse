# Changelog

All notable changes to **Pulse AI** (`paseo-pulse`, `pulse-vscode`, and `@moft82/pulse-local`) will be documented in this file.

## [0.4.1] - 2026-12-17

### Added
- **One-Click macOS CLI Installs & All-Provider Self-Updates**: Added static allowlisted Homebrew Cask installs and upgrades for all four core CLIs (`claude-code`, `codex`, `antigravity-cli`, `grok-build`) alongside built-in CLI self-updaters (`claude`/`codex`/`agy`/`grok update`), triggered strictly by explicit user clicks — with official `curl`/`irm` and `npm` recipes kept strictly as manual copy-only instructions.
- **Antigravity (`agy`) & Grok Homebrew Cask Version Checks**: Added read-only Homebrew Cask JSON API latest-version checks (`formulae.brew.sh/api/cask/antigravity-cli.json` for `agy` and `grok-build.json` fallback when `grok update --check --json` is unavailable).
- **Official Provider Brand Icons & Modal Badges**: Added crisp provider SVG marks (`Claude`, `ChatGPT / Codex`, `Antigravity`, `Grok`, `OpenCodex`) across the Accounts header, CLI Doctor cards, and Rename / Confirm / Add Account modals.
- **Complete 4-Locale UI Localization**: Localized all remaining account modals, confirmation dialogs, usage refresh toasts, empty states, and CLI setup badges across `en`, `ko`, `ja`, and `zh`.

### Changed
- **Numeric CLI Version Badges**: Normalized CLI Doctor & account version pills to display clean numeric versions (e.g. `2.1.347` instead of raw binary banners).
- **Unified Grok Multi-Account Routing & Main CLI Discovery**: Aligned **Grok (`grok`)** with Claude and Codex isolated-home routing (`GROK_HOME`, priority tiers, balancing, and automatic failover), expanded sign-in discovery for signed-out main CLIs, and removed redundant header/footer policy clutter from the Accounts view.

## [0.4.0] - 2026-12-16

### Added
- **Multi-Host Machine Identity Badge**: Displays an OS + hostname badge across Paseo Pulse tabs and sidebar cards when connected to multiple or remote Paseo hosts.
- **Turn Telemetry Logs, Prometheus `/metrics`, & OpenTelemetry OTLP/HTTP Export**: Added a filterable turn-level telemetry log viewer, sanitized Prometheus `/metrics` & `/api/logs` endpoints on the local web server, and an opt-in OTLP/HTTP exporter using OpenTelemetry GenAI semantic conventions with redirect rejection and origin-bound headers.
- **Personal Hourly & Weekly Usage + Streaming Local Session Scanner**: Added calendar-week (`week`) and hourly (`byHour` / `recentHours`) breakdowns separating non-cached **Actual Tokens** from **Cached Tokens**, backed by a lossless streaming scanner for `~/.claude/projects`, `~/.codex/sessions`, and `~/.opencodex/usage.jsonl` with `mtime+size` and `realpath` deduplication.
- **Per-Machine Quota Share Attribution**: Shows this machine's contribution inside 5-hour and weekly quota limits via dual-segment progress bars and 5 attribution tiers (`none`, `gateway_share`, `synced_devices`, `tracked_delta`, `local_only`).
- **Workspace Project Assignment & Collection Policies**: Added per-workspace project linking (including checkbox assignment modal) and independent parent/child workspace collection toggles showing real workspace display names.
- **OpenCodex Per-Provider Quotas & Antigravity Scheduling**: Added OpenCodex per-provider quota breakdown cards and opt-in 30-minute Antigravity (`agy`) auto-refresh alongside manual Refresh.
- **Multi-Account Sync Fingerprinting & Shared-Account Peer Usage**: Added deterministic privacy-safe `accountKey` (`acct:<16-hex>`) matching across devices, one-time token/`accountKey` backfill on push, and anonymized team peer quota share lookup (`/v1/sync/peer-usage`) kept strictly out of personal Time reports.

### Changed
- **Unified 3-Tab Paseo UI**: Consolidated the Paseo Pulse interface into 3 streamlined tabs (**Accounts**, **Projects**, **Time**) and modularized workspace & service internals.

## [0.3.0] - 2026-12-07

### Added
- **CLI Doctor, Outside-PATH Linking & Smart Updater**: Moved the interactive CLI Doctor card to the top of the Paseo Pulse Accounts tab with outside-PATH binary discovery & one-click linking, whitelisted official CLI install/update (`realpath`-aware Homebrew vs. npm detection), automatic latest-version checks (hiding Update controls when already up to date), and a dedicated **Check Providers** trigger.
- **Quick Settings Modal**: Added a top-right **Settings** button in Paseo Pulse that opens a quick settings modal for mode switching and common toggles alongside an **Advanced settings →** shortcut.
- **OpenCodex Runtime & Quota Integration (`ocx`)**: Integrated read-only `ocx` CLI commands (`ocx status --json`, `ocx provider list --json`, `ocx provider quota [--refresh] --json`, `ocx account list --quota [--refresh] --json`) to display live proxy health, configured providers, quota windows, and pooled account status in OpenCodex mode.
- **Explicit OpenCodex Connection Modes (`local` vs `gateway`)**: Added an explicit choice in Settings and Quick Settings between **Device program (local `ocx`)** and **API registration (remote gateway URL & key)** so remote-gateway clients work seamlessly without `ocx` installed locally, including public HTTP data-plane probing (`/healthz`, `/v1/models`, `/v1/usage`, `/v1/hub-state`, `/v1/usage/windows`).

## [0.2.0] - 2026-12-06

### Added
- **Zero-Upload Browser Web Analyzer (`site/analyzer/`)**: Live serverless analyzer at `https://moft82.github.io/pulse/analyzer/` for local Claude Code, Codex CLI, OpenCodex (`ocx`), and Pulse AI JSONL logs with 30-day sample mode, interactive filters, Standup Digest copy, PNG Share Card download, and UTF-8 BOM CSV / Markdown / JSON exports.
- **PC Local Web Dashboard (`@moft82/pulse-local` & VS Code `Full Web ↗`)**: ActivityWatch-style loopback web UI on `http://127.0.0.1:4290` auto-scanning `~/.claude`, `~/.codex`, `~/.opencodex`, Paseo, and VS Code ledgers in real time (zero external uploads, strict `Host`/`Origin` DNS-rebinding guards).
- **Token Usage, Prompt Cache Savings & API-Equivalent Cost**: Deduplicated Anthropic cache (`1h`/`5m` creation & read) and Codex token deltas with local pay-as-you-go API USD estimation and cache savings analytics.
- **Privacy-Safe Keyboard & Editor Coding Activity**: WakaTime-style idle sessionizer (`pulse.trackEditorActivity`, `pulse.editorIdleTimeoutSeconds`, `~/.pulse-vscode/editor-activity/*.jsonl`) tracking language and duration with zero keystrokes, code snippets, or filenames logged, merged with AI turns for deduplicated `totalWorkMs` and `byLanguage`.
- **OpenCodex (`ocx`) Telemetry Integration**: Gateway connectivity check, `/v1/models` discovery, cache hit rate, TTFT, and token reporting across Paseo, VS Code, and CLI/Web dashboards.
- **Multilingual Support**: Expanded full localization to **English (`en`)**, **Korean (`ko`)**, **Japanese (`ja`)**, and **Simplified Chinese (`zh`)**.

## [0.1.0] - 2026-12-02

### Added
- **Unified Monorepo (`moft82/pulse`)**: Houses both the Paseo plugin (`/` root) and the standalone VS Code / Cursor / Windsurf / Antigravity IDE extension (`vscode/`) sharing a single `shared/` core.
- **Overview Dashboard & Standup Digests**: Today's deduplicated project time, active AI turns, 4-provider readiness, 7-day model efficiency snapshot, and one-click Daily / 7-Day Standup Digest copy.
- **Per-Project Time Ledger & Model Efficiency**: Git worktree unification, parallel-deduplicated wall-clock vs active AI turn time, multi-repo Client/Task groups, per-model average turn & success rate analytics, and Markdown / UTF-8 BOM CSV / JSON exports.
- **Policy-Safe Multi-Account Routing**: Claude & Codex multi-account routing/switching, Antigravity single-login manual-only quota checks, and Grok folder-pinned context isolation.
- **Standalone VS Code Extension (`pulse-vscode-0.1.0.vsix`)**: Automatic Claude Code & Codex CLI JSONL session parsing, terminal shell execution tracking, Status Bar + QuickPick account switcher (`environmentVariableCollection`), and Sidebar Webview Dashboard.
- **Bilingual UI**: Full English & Korean (`en` / `ko`) translations.

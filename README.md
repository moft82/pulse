<div align="center">
  <img src="./images/icon.png" alt="Paseo Pulse Logo" width="96" height="96" />
  <h1>Paseo Pulse</h1>
  <p>
    <strong>All-in-one multi-account failover, CLI Doctor, per-project time ledger, and token telemetry</strong><br />
    purpose-built for the <a href="https://paseo.sh/plugins/moft82/pulse">Paseo Plugin Marketplace</a>.
  </p>

  <p>
    <a href="https://paseo.sh/plugins/moft82/pulse"><img src="https://img.shields.io/badge/Paseo_Marketplace-v0.4.1-20744A?style=flat-square" alt="Paseo Marketplace" /></a>
    <a href="https://github.com/moft82/pulse/releases"><img src="https://img.shields.io/github/v/release/moft82/pulse?style=flat-square&color=0ea5e9&label=Release" alt="Latest Release" /></a>
    <a href="https://github.com/moft82/pulse/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/moft82/pulse/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" /></a>
    <img src="https://img.shields.io/badge/Providers-Claude_%7C_Codex_%7C_Antigravity_%7C_Grok-1f2937?style=flat-square" alt="Supported Providers" />
    <a href="./SECURITY.md"><img src="https://img.shields.io/badge/Privacy-100%25_Local--First-10b981?style=flat-square" alt="100% Local-First Privacy" /></a>
  </p>

  <p>
    <a href="#installation">Install on Paseo</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#key-capabilities">Capabilities</a> ·
    <a href="#companion--experimental-tools-github-releases-only">Companion Tools</a> ·
    <a href="#faq">FAQ</a> ·
    <a href="./SECURITY.md">Security</a> ·
    <a href="./llms.txt">llms.txt</a>
  </p>
</div>

<p align="center">
  <img src="./images/screenshot-accounts.png" alt="Paseo Pulse v0.4.1 Accounts tab showing host identity pill, My Usage strip, CLI Doctor with official brand icons and numeric versions, per-machine quota share bars, and multi-account failover tiers across Claude, Codex, Antigravity, and Grok" width="100%" />
</p>

> **Install on Paseo (`>=0.18.0`):** `paseo plugin install moft82/pulse` — [Paseo Plugin Marketplace](https://paseo.sh/plugins/moft82/pulse) is the **sole primary distribution channel** for Paseo Pulse.

**Paseo Pulse** (`paseo-pulse`, [`moft82/pulse`](https://github.com/moft82/pulse)) is built by [moft82](https://github.com/moft82) for developers orchestrating **Claude**, **ChatGPT (Codex)**, **Antigravity (`agy`)**, **Grok**, and **OpenCodex (`ocx`)** inside Paseo.

---

## Why Paseo Pulse?

- **Keep shipping through 5-hour & weekly limits**: Isolated credential homes (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `GROK_HOME`) with priority tiers, balancing, folder pinning, and automatic in-place failover inside Paseo — while keeping Antigravity (`agy`) on a single official login with manual checks and optional opt-in 30-minute auto-refresh.
- **Know what *this* machine used**: Dual-segment **Per-Machine Quota Share** bars break down each 5h/7d limit across synced devices, paired with a **Host Identity Badge** (`os · hostname`) so remote Paseo sessions are never mixed up.
- **Stop guessing where your AI time went**: Unifies Git worktrees (`--git-common-dir`), separates parallel-deduplicated **Wall-Clock** time from cumulative **Active AI** turn time, and tracks non-cached **Actual Tokens** vs. **Cached Tokens** with 1-click **Daily / 7-Day Standup Digest** copy.
- **Zero-friction CLI management**: Scans host `PATH` and Homebrew/nvm directories for `claude`, `codex`, `agy`, `grok`, and `ocx`, renders official brand icons and clean numeric versions, links outside-PATH binaries, and runs static allowlisted macOS Homebrew Cask installs/upgrades strictly on explicit user clicks.
- **100% local-first privacy**: Zero prompt, code, or usage telemetry leaves your machine. Credential homes and ledgers live under `$PASEO_HOME/paseo-pulse/` (`0700`/`0600`), with zero runtime npm dependencies.

---

## Installation

### Paseo Plugin Marketplace (Primary Channel · Paseo `>=0.18.0`)

Install directly from the **[Paseo Plugin Marketplace](https://paseo.sh/plugins/moft82/pulse)** or via CLI:

```bash
paseo plugin install moft82/pulse
```

Update an existing installation later:

```bash
paseo plugin update paseo-pulse --yes
```

*(macOS tip: if `paseo` isn't on `PATH`, run `/Applications/Paseo.app/Contents/Resources/bin/paseo`.)*

---

## Screenshots

### Accounts — Brand Icons, CLI Doctor & Per-Machine Quota Share
<img src="./images/screenshot-accounts.png" alt="Paseo Pulse Accounts tab with host badge, My Usage summary, CLI Doctor with numeric versions, 1-click update button, and dual-segment per-machine quota bars" width="100%" />

### Time & Usage — Hourly Breakdown, Actual vs. Cached Tokens & Model Efficiency
<img src="./images/screenshot-time.png" alt="Paseo Pulse Time & Usage tab showing period/provider filters, deduplicated Wall-Clock time, Actual vs Cached tokens, API-equivalent cost, hourly bars, model efficiency, and MD/CSV/JSON exports" width="100%" />

### Projects — Workspace Checkbox Linking & Independent Collection Toggles
<img src="./images/screenshot-projects.png" alt="Paseo Pulse Projects tab showing project groups, checkbox workspace linking, independent parent/child collection toggles, and folder-pinned account rules" width="100%" />

---

## Key Capabilities

- **Unified 3-Tab Paseo UI (`Accounts`, `Time`, `Projects`)**: Streamlined native Paseo interface with top-right **Quick Settings** modal (`Direct` / `OpenCodex` switching and threshold tuning) and **Host Identity Badge** for multi-host setups.
- **Policy-Safe Multi-Account Routing**:
  - **Claude, Codex, & Grok**: Isolated homes (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `GROK_HOME`), priority tiers (*Use first / Normal / Only when others are out*), folder pinning, balancing, Codex continuation tab reuse, and automatic failover.
  - **Antigravity (`agy`)**: Single official CLI login + manual quota checks (60s cooldown) with optional opt-in 30-minute auto-refresh (`agyAutoRefresh`, off by default) per Google ToS.
- **CLI Doctor, Outside-PATH Linking & 1-Click macOS Installer/Updater**: Checks read-only npm (`registry.npmjs.org`) and Homebrew Cask (`formulae.brew.sh/api/cask/*.json`) metadata plus `grok update --check --json`; keeps npm and official `curl`/`irm` scripts strictly manual copy-only; executes static allowlisted macOS Homebrew Casks (`claude-code`, `codex`, `antigravity-cli`, `grok-build`) or built-in CLI self-updaters strictly on explicit user clicks.
- **Per-Project Time & Workspace Collection Rules**: Unifies Git worktrees (`--git-common-dir`), links workspaces to projects via checkboxes, supports independent parent/child collection toggles showing real workspace display names, and exports **Markdown**, **UTF-8 BOM CSV**, and **JSON**.
- **Personal Hourly/Weekly Usage & Per-Machine Quota Share**: Lossless streaming local session scanner (`~/.claude/projects`, `~/.codex/sessions`, `~/.opencodex/usage.jsonl`) separates non-cached **Actual Tokens** from **Cached Tokens** and attributes this machine's exact share inside shared 5h/7d windows.
- **Turn Telemetry Logs, Opt-In OTel & Pulse Sync v1**: Filterable per-turn log table, optional OpenTelemetry OTLP/HTTP GenAI exporter, and optional multi-device Pulse Sync v1 with privacy-safe `accountKey` (`acct:<16-hex>`) fingerprinting (both disabled by default; enforce `redirect: "error"` and origin-bound credentials).
- **OpenCodex (`ocx`) Local & Remote Gateway Modes**: Switch cleanly between **Device program (`local`)** and **API registration (`gateway`)** without requiring `ocx` locally.
- **In-Chat Controls & Multilingual UI**: Draft account selector, active chat switcher, `/account`, `/time`, and `/fork` slash commands, with native **English (`en`)**, **Korean (`ko`)**, **Japanese (`ja`)**, and **Simplified Chinese (`zh`)** support.

---

## Companion & Experimental Tools (GitHub Releases Only)

> **Distribution focus:** Paseo Pulse is maintained primarily for the **Paseo Plugin Marketplace**. The standalone companions below are **not** published to npm or the VS Code Marketplace and remain available as-is via GitHub Releases / GitHub Pages.

| Tool | Location | Access |
|---|---|---|
| **Browser Web Analyzer (Zero Upload)** | [`site/analyzer/`](./site/analyzer) | [moft82.github.io/pulse/analyzer/](https://moft82.github.io/pulse/analyzer/) — drag-and-drop `~/.claude` / `~/.codex` / `~/.opencodex` JSONL locally in browser |
| **PC Local Web Dashboard CLI (`pulse-local`)** | [`cli/`](./cli) | [GitHub Releases](https://github.com/moft82/pulse/releases) (`moft82-pulse-local-0.4.1.tgz`) — loopback `127.0.0.1:4290` dashboard & Prometheus `/metrics` |
| **VS Code Companion Extension (`pulse-vscode`)** | [`vscode/`](./vscode) | [GitHub Releases](https://github.com/moft82/pulse/releases) (`pulse-vscode-0.4.1.vsix`) — standalone IDE log viewer & terminal env injector |

---

## FAQ

### How does Paseo Pulse handle multi-account switching safely under each provider's terms?
**Claude**, **Codex**, and **Grok** use isolated credential homes (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `GROK_HOME`) with priority tiers, folder pinning, and automatic failover. **Antigravity (`agy`)** enforces a single official CLI login with manual quota checks (60s cooldown) and optional opt-in 30-minute auto-refresh.

### Does Paseo Pulse upload prompts, source code, or OAuth tokens?
No. All state, credential homes, ledgers, and exports remain local under `$PASEO_HOME/paseo-pulse/` with `0700`/`0600` permissions. Prompts, diffs, and credentials are never uploaded, logged, returned via RPC, or included in exports. Optional Pulse Sync and OTLP/HTTP export are off by default.

### What is the difference between Wall-Clock time and Active AI Turn time?
**Wall-Clock** merges overlapping turn intervals so running two or three agents in parallel only counts real elapsed calendar time once. **Active AI** sums individual turn durations across every agent side by side.

### How does CLI Doctor install or update CLIs safely?
Only static allowlisted macOS Homebrew Casks (`claude-code`, `codex`, `antigravity-cli`, `grok-build`) and built-in CLI self-updaters run when you explicitly click **Install** or **Update**. Global `npm` and official `curl`/`irm` commands stay strictly manual copy-only instructions.

### How do I update Paseo Pulse on another machine?
If installed from the marketplace or Git URL: `paseo plugin update paseo-pulse --yes`. If installed from a local clone: `git pull origin main && paseo plugin reload paseo-pulse`. Your data in `~/.paseo/paseo-pulse/` is preserved across updates.

---

## Local Development

```bash
npm install
npm run typecheck
npm test
npm run audit:mobile
paseo plugin install .
```

See [OVERVIEW.md](./OVERVIEW.md) for the Paseo Marketplace listing & network disclosures, and [CHANGELOG.md](./CHANGELOG.md) for release notes.

---

## Security & License

See [SECURITY.md](./SECURITY.md) for credential isolation (`0700`/`0600`) and zero-token-exposure guarantees.

Licensed under the [Pulse AI Source-Available License](./LICENSE) © 2026 [moft82](https://github.com/moft82) (`dmg04023@gmail.com`). Free for personal and internal organizational use; commercial resale, paid redistribution, or hosted commercial offerings require prior written permission.
Portions of the Claude/Codex multi-account routing and home overlay architecture are derived from [`jgreys/paseo-accounts`](https://github.com/jgreys/paseo-accounts) (MIT License, © Greys / Kapybara).

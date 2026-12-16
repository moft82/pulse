# Security Policy

## Credential Isolation & Data Handling

Paseo Pulse is designed to keep all authentication data strictly local and isolated:

- **Local-only storage**: Plugin state, isolated credential homes, monthly time ledgers, and exported reports live exclusively under `$PASEO_HOME/paseo-pulse/` with restrictive POSIX permissions (`0700` for directories, `0600` for files).
- **Zero token exposure**: OAuth access tokens, refresh tokens, session cookies, and API keys are never returned by plugin RPCs, never written to `time-ledger/*.jsonl`, never included in CSV/JSON/Markdown exports, and never sent to webhooks.
- **Official CLIs only**: Account authentication is delegated to each provider's official CLI (`claude`, `codex`, `agy`, `grok`). Paseo Pulse never extracts or re-implements private OAuth token exchange flows for providers whose terms disallow it.
- **Vendor policy guardrails**:
  - **Claude, Codex, & Grok**: Isolated credential homes (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`) with priority tiers, balancing, and failover.
  - **Antigravity (`agy`)**: Enforces single official CLI login and manual quota queries with a 60-second cooldown (plus optional opt-in 30-minute refresh, off by default).
- **Non-destructive migration**: When migrating existing managed accounts from `paseo-accounts`, Paseo Pulse references existing credential directories without modifying or deleting files outside `$PASEO_HOME/paseo-pulse/homes/`.

## Reporting a Vulnerability

If you discover a security issue in Paseo Pulse, please report it privately via GitHub Security Advisories:

- https://github.com/moft82/pulse/security/advisories/new

Please do not open public issues for security vulnerabilities.

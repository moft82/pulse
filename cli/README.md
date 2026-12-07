# Pulse AI Local Web Dashboard (`@moft82/pulse-local`)

Standalone localhost web dashboard (`http://127.0.0.1:4290`) that automatically scans your local **Claude Code**, **Codex CLI**, **OpenCodex (`ocx`)**, **Paseo**, and **VS Code** session telemetry with **zero bytes uploaded**.

## Quick Start

Install directly from GitHub Release `v0.3.0`:
```bash
npm i -g https://github.com/moft82/pulse/releases/download/v0.3.0/moft82-pulse-local-0.3.0.tgz
pulse-local
```

Or run from the repository:
```bash
cd cli
npm install
npm run build
node dist/cli.js
```

Once published to npm, you can also run `npx @moft82/pulse-local`.

## CLI Options

```text
-p, --port <port>         Local HTTP port (default: 4290, use 0 for ephemeral)
    --no-open             Do not open the browser automatically
    --lookback <days>     Days of local history to scan (default: 35)
    --opencodex-url <url> OpenCodex gateway URL (default: http://127.0.0.1:10100)
    --opencodex-key <key> OpenCodex gateway API key
    --no-gateway          Skip probing the local OpenCodex gateway
-v, --version             Show version number
-h, --help                Show help
```

## What It Scans Automatically

- Claude Code logs: `~/.claude/projects/**/*.jsonl` (plus isolated Paseo/VS Code homes in `state.json`, never reading credentials)
- Codex CLI rollouts: `~/.codex/sessions/**/*.jsonl` (plus isolated Paseo/VS Code homes)
- Pulse monthly ledgers: `~/.paseo/paseo-pulse/time-ledger/*.jsonl` & `~/.pulse-vscode/time-ledger/*.jsonl`
- Pulse privacy-safe editor coding heartbeats: `~/.pulse-vscode/editor-activity/*.jsonl` (language + duration only; zero keystrokes, buffer text, or filenames)
- OpenCodex (`ocx`) local log: `~/.opencodex/usage.jsonl` + best-effort local gateway `http://127.0.0.1:10100/v1/models` & `/v1/usage` (server-side loopback lookup with zero browser CORS limits)

## Security & Privacy

- Binds strictly to **`127.0.0.1`** (never `0.0.0.0`).
- Rejects non-loopback `Host` headers (`403`) to prevent DNS rebinding.
- Rejects cross-origin `Origin` / `Sec-Fetch-Site: cross-site` requests (`403`) and sets no permissive CORS headers.
- Read-only (`GET` / `HEAD` only); never exposes prompts, diffs, OAuth tokens, or API keys.

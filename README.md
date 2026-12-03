<p align="center">
  <img src="assets/logo.png" alt="ContextHUD logo" width="128" />
</p>

<h1 align="center">ContextHUD</h1>

<p align="center">
  <strong>Live context occupancy, prompt cache warmth, and subagent telemetry inside T3 Code.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-22.5%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22.5+" />
  <img src="https://img.shields.io/badge/Electron-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite" />
  <img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  <img src="assets/hud-bar.gif" alt="ContextHUD live composer bar" width="560" />
</p>

## What it is

When you run long threads and parallel subagents in T3 Code, it is hard to tell how close you are to auto-compaction, whether your prompt cache is still warm, or how much context background subagents are burning without cluttering chat with `/context`. ContextHUD is an unofficial, non-destructive HUD overlay and CLI that reads local T3 Code SQLite state and provider transcripts to give you live, accurate context and token visibility right above the composer.

## Quick start

Requires **Node.js 22.5+**, **pnpm**, and **T3 Code Desktop** (Windows, macOS, or Linux).

### Install with an AI agent (recommended)

Paste this prompt into T3 Code or any coding agent:

```text
Install ContextHUD from https://github.com/Fireyize/ContextHUD into my
T3 Code Desktop app: clone the repo (or pull if already cloned), verify
Node.js 22.5+ and pnpm, run `pnpm install`, `pnpm build`, and
`node dist/cli/index.js install`. Then tell me to restart T3 Code (on
Windows, closing T3 Code lets the deferred helper finish installing and
reopen it automatically).
```

### Manual install

```bash
git clone https://github.com/Fireyize/ContextHUD.git
cd ContextHUD
pnpm install
pnpm build
node dist/cli/index.js install
```

Restart T3 Code to load the overlay.

<details>
<summary>CLI commands (inspect, status, updates, rollback)</summary>

```bash
node dist/cli/index.js inspect --subagents  # Read-only telemetry inspector (no install required)
node dist/cli/index.js status               # Check install state, T3 version, and shim health
node dist/cli/index.js doctor               # Run environment and telemetry diagnostics
node dist/cli/index.js check-update         # Check GitHub Releases without modifying files
node dist/cli/index.js update --remote      # Download, verify SHA-256, and stage latest release
node dist/cli/index.js update               # Re-stage local runtime files after rebuilding
node dist/cli/index.js disable              # Safe-mode pause without touching app.asar
node dist/cli/index.js enable               # Re-enable after safe-mode pause
node dist/cli/index.js rollback             # Restore stock app.asar immediately
node dist/cli/index.js uninstall            # Restore stock app.asar and remove ContextHUD runtime
```

</details>

## Features

- **Auto-compact aware context bar.** Detects your real compaction limit from Claude settings/environment variables and Codex config so 100% on the bar reflects when compaction actually triggers, with optional manual caps (`200k`, `400k`, `500k`, `1M`, or any custom cap like `180k` or `1.5M`).
- **Smart Cache warmth and timer.** Reads exact 5-minute and 1-hour ephemeral cache TTLs from Claude transcripts and learns empirical cache windows for Codex and Antigravity from consecutive turns, displayed as a warm, warming, cooling, or cold pill or bar.
- **Live subagents side dock.** Tracks running and completed subagents across Claude, Codex, Antigravity, and OpenCode—even across mid-thread provider handoffs—with expandable uncached, cached, cache-create, and output token breakdowns.
- **Customizable composer or corner placement.** Docks cleanly above the T3 Code composer or floats in any screen corner with configurable bar height, toggles, and a one-click `/compact` shortcut, isolated in a Shadow DOM without mutating T3 Code's React tree.
- **Resets cleanly on `/clear` and compaction.** Detects conversation resets and clears stale occupancy immediately while preserving cumulative thread token totals across the session.
- **Non-destructive install and live hot-reload updates.** Uses a fail-open Electron bootstrap shim that keeps T3 Code's stock `app.asar` intact as `_app.asar`, finishes Windows installs cleanly on close, and includes a SHA-256 verified one-click Update button in HUD Settings that hot-reloads compatible updates in place without restarting T3 Code (never auto-updates in the background).
- **Read-only CLI inspector.** Query recent threads, active subagents, or JSON telemetry snapshots straight from your terminal with `contexthud inspect` without installing the overlay.

## Status

Active early release, verified live on T3 Code Desktop with multi-provider telemetry (Claude, Codex, Antigravity, and OpenCode), Smart Cache tracking, auto-compact detection, customizable composer-anchored HUD, side subagents dock, and one-click hot-reload updates. See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/Fireyize/ContextHUD/releases) for release history. ContextHUD is an independent, unofficial add-on and is not affiliated with or endorsed by Ping Labs / T3 Tools.

See [NOTICE](NOTICE) for third-party acknowledgements and [LICENSE](LICENSE) for MIT license terms.

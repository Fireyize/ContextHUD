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

Requires **Node.js 22.5+** and **T3 Code Desktop** (Windows x64/ARM64, macOS, or Linux). No `git`, `pnpm`, or local build required.

### One-command prebuilt install (recommended)

**Windows (PowerShell):**

```powershell
irm https://github.com/Fireyize/ContextHUD/releases/latest/download/contexthud.mjs -OutFile "$env:TEMP\contexthud.mjs"; node "$env:TEMP\contexthud.mjs" install
```

**macOS / Linux:**

```bash
curl -fsSL https://github.com/Fireyize/ContextHUD/releases/latest/download/contexthud.mjs -o /tmp/contexthud.mjs && node /tmp/contexthud.mjs install
```

`contexthud.mjs` is a single unminified, zero-dependency file (checksums in each release's `SHA256SUMS.txt`). Running `install` downloads and SHA-256-verifies the matching release runtime, installs ContextHUD into one self-contained folder (`~/.t3/contexthud`), removes the temporary download file, and saves `contexthud.mjs` there for later `status`, `update`, `rollback`, and `uninstall` commands. Running `uninstall` restores stock T3 Code and deletes `~/.t3/contexthud` completely with zero residue.

> **Note for Windows & AI agents:** Run `install`, `rollback`, or `uninstall` directly while T3 Code is open (do not pass `--no-defer`). On Windows, ContextHUD automatically detects the `app.asar` lock, leaves T3 Code untouched until exit, and spawns a temporary one-shot exit waiter (not a persistent service or server) that swaps `app.asar`, reopens T3 Code, removes its own temp files, and exits immediately once you close T3 Code (or times out after 10 minutes). Never write custom `.cmd`/batch/PowerShell scripts or open interactive terminal windows.

### Install with an AI agent

Paste this prompt into T3 Code or any coding agent:

```text
Install ContextHUD from https://github.com/Fireyize/ContextHUD into my
T3 Code Desktop app using the prebuilt release CLI (`contexthud.mjs` from
the latest GitHub Release — no git clone, pnpm, or local build needed).
Verify Node.js 22.5+, run `node <path>/contexthud.mjs install` directly
while T3 Code is open without `--no-defer` (do not write custom
.cmd/batch/PowerShell scripts or open terminal menus), then tell me to
close T3 Code so the built-in one-shot exit waiter can finish the swap
and reopen T3 Code automatically.
```

<details>
<summary>CLI commands and building from source</summary>

After installing, run any command from `~/.t3/contexthud/contexthud.mjs` (on Windows: `%USERPROFILE%\.t3\contexthud\contexthud.mjs`):

```bash
node ~/.t3/contexthud/contexthud.mjs inspect --subagents  # Read-only telemetry inspector
node ~/.t3/contexthud/contexthud.mjs status               # Check install state, pending swaps, and shim health
node ~/.t3/contexthud/contexthud.mjs doctor               # Run environment and telemetry diagnostics
node ~/.t3/contexthud/contexthud.mjs check-update         # Check GitHub Releases without modifying files
node ~/.t3/contexthud/contexthud.mjs update --remote      # Download, verify SHA-256, and stage latest release
node ~/.t3/contexthud/contexthud.mjs disable              # Safe-mode pause without touching app.asar
node ~/.t3/contexthud/contexthud.mjs enable               # Re-enable after safe-mode pause
node ~/.t3/contexthud/contexthud.mjs rollback             # Restore stock app.asar (finishes on exit on Windows if T3 is open)
node ~/.t3/contexthud/contexthud.mjs uninstall            # Restore stock app.asar and completely remove ~/.t3/contexthud
```

To audit or build from source (requires **pnpm**):

```bash
git clone https://github.com/Fireyize/ContextHUD.git
cd ContextHUD
pnpm install
pnpm build
node dist/cli/index.js install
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

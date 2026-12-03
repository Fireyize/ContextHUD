<p align="center">
  <img src="assets/logo.png" alt="ContextHUD logo" width="128" />
</p>

<h1 align="center">ContextHUD</h1>

<p align="center">
  <strong>See which T3 Code subagents are using tokens and how close your thread is to compaction.</strong>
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

ContextHUD is an unofficial overlay and command-line inspector for T3 Code Desktop. Open the side dock in a parent thread to see running and completed subagents. Expand a row to see cached input, uncached input, and output tokens. The composer bar shows how much context the current thread occupies. After compaction, occupancy drops while cumulative usage stays visible.

For a single thread, T3 Code already shows reported usage under **Settings → Appearance → Thread details → Context window**. ContextHUD adds a live per-subagent breakdown, a configurable compaction threshold, and a prompt-cache timer. [T3 Code context settings](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md#commands-and-skills)

## Quick start

Requires **Node.js 22.5+** and **T3 Code Desktop**. Prebuilt releases support Windows x64/ARM64, macOS, and Linux.

### Try the read-only inspector

Download `contexthud.mjs` and `SHA256SUMS.txt` from the [v0.2.4 release](https://github.com/Fireyize/ContextHUD/releases/tag/v0.2.4) into the same folder. Run `Get-FileHash ./contexthud.mjs -Algorithm SHA256` in PowerShell or `shasum -a 256 ./contexthud.mjs` on macOS/Linux. Compare the result with the CLI entry in the checksum file. Once they match, run:

```sh
node ./contexthud.mjs inspect --subagents
```

This lists recent local threads with subagents without patching T3 Code. If there are no matches, run `node ./contexthud.mjs inspect` to see recent threads.

### Install the desktop overlay

From the same download folder, run `node ./contexthud.mjs install`. The installer verifies the matching runtime, preserves the original app archive as `_app.asar`, and puts a small loader at `app.asar`. To restore stock T3 Code and remove ContextHUD, run `node "$HOME/.t3/contexthud/contexthud.mjs" uninstall` in PowerShell or a macOS/Linux shell.

<details>
<summary>One-command install from the latest release</summary>

**Windows (PowerShell):**

```powershell
irm https://github.com/Fireyize/ContextHUD/releases/latest/download/contexthud.mjs -OutFile "$env:TEMP\contexthud.mjs"; node "$env:TEMP\contexthud.mjs" install
```

**macOS / Linux:**

```bash
curl -fsSL https://github.com/Fireyize/ContextHUD/releases/latest/download/contexthud.mjs -o /tmp/contexthud.mjs && node /tmp/contexthud.mjs install
```

</details>

<details>
<summary>Windows installation and installing with an AI agent</summary>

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

</details>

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

## Data sources and accuracy

Local telemetry reads T3 Code’s SQLite state and provider transcripts. On linked threads the HUD observes T3 Code’s existing connection and local thread cache. Some remote readings use estimates. ContextHUD never polls provider quota endpoints. Installation and update checks contact GitHub Releases.

The bar uses the detected or manually configured compaction limit. Claude transcripts report cache lifetimes. Codex and Antigravity cache timers estimate warmth from previous turns.

## Status

Active early release, verified live on T3 Code Desktop with multi-provider telemetry (Claude, Codex, Antigravity, and OpenCode), Smart Cache tracking, auto-compact detection, customizable composer-anchored HUD, side subagents dock, and one-click hot-reload updates. See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/Fireyize/ContextHUD/releases) for release history. ContextHUD is an independent, unofficial add-on and is not affiliated with or endorsed by Ping Labs / T3 Tools.

See [NOTICE](NOTICE) for third-party acknowledgements and [LICENSE](LICENSE) for MIT license terms.
